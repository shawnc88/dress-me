import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { deliverNotification } from './notifications';
import { sendOwnerEmail } from './email';
import { claimLiveAlert, type LiveAlertData } from './liveAlerts';

// The people who run the platform hear about every sign-up and every room, so
// a newcomer is never alone in it. Each ADMIN account gets the bell, a phone
// push and an email. Unlike fan pushes these are never merged or muted: two
// creators going live a minute apart are two alerts.

export interface OwnerAlert {
  type: 'owner_signup' | 'owner_creator' | 'owner_live' | 'owner_show_soon' | 'owner_show_missed' | 'owner_closed' | 'owner_gift_held' | 'owner_age';
  title: string;
  body: string;
  /** App path a tap opens, e.g. /stream/abc. */
  path: string;
  /** Button text in the email. */
  action: string;
  /** Extra lines for the email only. */
  details?: string[];
  /** The person this is about. They are not alerted about themselves. */
  aboutUserId?: string;
  /** The room and creator, for the live card. One alert per live. */
  live?: LiveAlertData;
  /** Skip owners who had this same alert, for the same path, this recently. */
  onceWithinMs?: number;
}

// A burst of fake sign-ups must not bury the inbox or use up the email quota.
const SIGNUP_ALERTS_PER_HOUR = 30;
let signupWindow = { startedAt: 0, count: 0 };

function signupAllowed(now = Date.now()): boolean {
  if (now - signupWindow.startedAt > 60 * 60 * 1000) signupWindow = { startedAt: now, count: 0 };
  signupWindow.count += 1;
  return signupWindow.count <= SIGNUP_ALERTS_PER_HOUR;
}

/** Never throws: an alert must not break the sign-up or the live it reports. False = not saved, so nobody was told. */
export async function alertOwners(alert: OwnerAlert): Promise<boolean> {
  try {
    if (alert.type === 'owner_signup' && !signupAllowed()) {
      logger.warn(`[owner-alert] hourly sign-up limit reached, not sent: ${alert.title}`);
      return false;
    }
    const owners = await prisma.user.findMany({
      where: { role: 'ADMIN', ...(alert.aboutUserId ? { id: { not: alert.aboutUserId } } : {}) },
      select: { id: true, email: true },
    });

    // Save a row for each owner not told yet, then send. Only they get an email.
    const save = async (db: Pick<typeof prisma, 'notification'>, since?: Date) => {
      const told = since
        ? await db.notification.findMany({
            where: {
              userId: { in: owners.map((o) => o.id) },
              type: alert.type,
              data: { path: ['url'], equals: alert.path },
              createdAt: { gt: since },
            },
            select: { userId: true },
          })
        : [];
      const toldIds = new Set(told.map((n) => n.userId));
      return db.notification.createManyAndReturn({
        data: owners
          .filter((o) => !toldIds.has(o.id))
          .map((o) => ({
            userId: o.id,
            type: alert.type,
            title: alert.title,
            body: alert.body,
            data: { url: alert.path, ...alert.live },
          })),
      });
    };
    const rows = alert.live
      ? await claimLiveAlert('owners', alert.live.streamId, save)
      : await save(prisma, alert.onceWithinMs ? new Date(Date.now() - alert.onceWithinMs) : undefined);
    rows.forEach((row) => deliverNotification(row, alert.path));

    const link = `${env.CLIENT_URL || 'https://bewithme.live'}${alert.path}`;
    const newlyTold = new Set(rows.map((r) => r.userId));
    const emails = [...new Set(owners.filter((o) => newlyTold.has(o.id)).map((o) => o.email.toLowerCase()))];
    const results = await Promise.allSettled(
      emails.map((to) =>
        sendOwnerEmail(to, alert.title, [alert.body, ...(alert.details ?? [])], { href: link, label: alert.action }),
      ),
    );
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) logger.error(`[owner-alert] ${failed}/${results.length} emails failed: ${alert.type}`);
    return true;
  } catch (err: any) {
    logger.error(`[owner-alert] ${alert.type} failed: ${err?.message || err}`);
    return false;
  }
}
