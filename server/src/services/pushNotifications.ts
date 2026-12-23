import webPush from 'web-push';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { env } from '../config/env';
import { sendApnsToUser } from './apns';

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
  return new Set([...phones, ...browsers].map((d) => d.userId));
}

/** Like sendPushToUser, but waits for every device and says whether at least one took it. */
export async function ringUser(userId: string, payload: PushPayload): Promise<boolean> {
  const results = await Promise.all([
    sendApnsToUser(userId, { title: payload.title, body: payload.body, url: payload.url }).catch(() => false),
    sendWebPushToUser(userId, payload).catch(() => false),
  ]);
  return results.some(Boolean);
}

export async function sendPushToUser(userId: string, payload: PushPayload) {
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
      try {
        await webPush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          message
        );
      } catch (err: any) {
        // Remove expired/invalid subscriptions
        if (err.statusCode === 410 || err.statusCode === 404) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        }
        throw err;
      }
    })
  );

  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed > 0) {
    logger.debug(`Push: ${results.length - failed}/${results.length} delivered for user ${userId}`);
  }
  return failed < results.length;
}
