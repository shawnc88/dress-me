import { Agent } from 'https';
import webPush from 'web-push';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { env } from '../config/env';
import { sendApnsToUser } from './apns';
import { closedUserIds, isClosed } from './closedAccounts';

const VAPID_PUBLIC_KEY = env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE_KEY = env.VAPID_PRIVATE_KEY || '';
const VAPID_SUBJECT = env.VAPID_SUBJECT || 'mailto:admin@bewithme.live';

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webPush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  logger.info('VAPID keys configured — push notifications enabled');
} else if (process.env.NODE_ENV === 'production') {
  logger.error('CRITICAL: VAPID keys not set in production — push notifications will not work');
} else {
  logger.warn('VAPID keys not set — push notifications disabled (dev mode)');
}

interface PushPayload { title: string; body: string; icon?: string; url?: string }

/** People a push can reach now: an iPhone with the app, or a browser that said yes to alerts. */
export async function peopleWithPush(userIds?: string[]): Promise<Set<string>> {
  const who = userIds ? { userId: { in: userIds } } : {};
  const [phones, browsers] = await Promise.all([
    prisma.pushDevice.findMany({ where: { ...who, isActive: true, platform: 'ios' }, select: { userId: true }, distinct: ['userId'] }),
    prisma.pushSubscription.findMany({ where: who, select: { userId: true }, distinct: ['userId'] }),
  ]);
  const closed = await closedUserIds();
  return new Set([...phones, ...browsers].map((d) => d.userId).filter((id) => !closed.has(id)));
}

/** Longest one browser's push service may take. Anyone can register an address that never answers. */
export const WEB_PUSH_LIMIT_MS = 8_000;
/** Longest one person may take, all devices together. */
export const RING_LIMIT_MS = 15_000;

const within = (ms: number, took: Promise<boolean>): Promise<boolean> => {
  let timer: NodeJS.Timeout;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  return Promise.race([took.catch(() => false), late]).finally(() => clearTimeout(timer));
};

/**
 * Like sendPushToUser, but waits for the devices and says whether at least one
 * took it. A device that does not answer in time did not.
 */
export async function ringUser(userId: string, payload: PushPayload): Promise<boolean> {
  if (await isClosed(userId)) return false;
  const results = await Promise.all([
    within(RING_LIMIT_MS, sendApnsToUser(userId, { title: payload.title, body: payload.body, url: payload.url })),
    within(RING_LIMIT_MS, sendWebPushToUser(userId, payload)),
  ]);
  return results.some(Boolean);
}

export async function sendPushToUser(userId: string, payload: PushPayload) {
  // Their devices stay on record, so alerts come back if the account opens again.
  if (await isClosed(userId)) return;
  // Native iOS lock-screen push rides along with every web push — one entry
  // point means every existing caller (bell, smartPush, DMs, go-live) reaches
  // phones automatically once APNs env is configured. Fire-and-forget.
  sendApnsToUser(userId, { title: payload.title, body: payload.body, url: payload.url }).catch(() => {});
  await sendWebPushToUser(userId, payload);
}

async function sendWebPushToUser(userId: string, payload: PushPayload): Promise<boolean> {
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return false;

  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId },
  });

  const message = JSON.stringify(payload);

  const results = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      // Its own agent, so that time running out really closes the connection:
      // a push given up on must not arrive later.
      const agent = new Agent();
      const limit = setTimeout(() => agent.destroy(), WEB_PUSH_LIMIT_MS);
      try {
        await webPush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          message,
          { agent },
        );
      } catch (err: any) {
        // Remove expired/invalid subscriptions
        if (err.statusCode === 410 || err.statusCode === 404) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        }
        throw err;
      } finally {
        clearTimeout(limit);
      }
    })
  );

  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed > 0) {
    logger.debug(`Push: ${results.length - failed}/${results.length} delivered for user ${userId}`);
  }
  return failed < results.length;
}
