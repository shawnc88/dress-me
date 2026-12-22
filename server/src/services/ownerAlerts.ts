import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { createNotification } from './notifications';
import { sendOwnerEmail } from './email';
import type { LiveAlertData } from './liveAlerts';

// The people who run the platform hear about every sign-up and every room, so
// a newcomer is never alone in it. Each ADMIN account gets the bell, a phone
// push and an email. Unlike fan pushes these are never merged or muted: two
// creators going live a minute apart are two alerts.

export interface OwnerAlert {
  type: 'owner_signup' | 'owner_creator' | 'owner_live' | 'owner_show_soon' | 'owner_show_missed';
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
  /** The room and creator, for the live card. One owner_live per room. */
  live?: LiveAlertData;
}

// A burst of fake sign-ups must not bury the inbox or use up the email quota.
const SIGNUP_ALERTS_PER_HOUR = 30;
let signupWindow = { startedAt: 0, count: 0 };

function signupAllowed(now = Date.now()): boolean {
  if (now - signupWindow.startedAt > 60 * 60 * 1000) signupWindow = { startedAt: now, count: 0 };
  signupWindow.count += 1;
  return signupWindow.count <= SIGNUP_ALERTS_PER_HOUR;
}

/** Never throws: an alert must not break the sign-up or the live it reports. */
export async function alertOwners(alert: OwnerAlert): Promise<void> {
  try {
    if (alert.type === 'owner_signup' && !signupAllowed()) {
      logger.warn(`[owner-alert] hourly sign-up limit reached, not sent: ${alert.title}`);
      return;
    }
    let owners = await prisma.user.findMany({
      where: { role: 'ADMIN', ...(alert.aboutUserId ? { id: { not: alert.aboutUserId } } : {}) },
      select: { id: true, email: true },
    });
    if (alert.live) {
      // The same broadcast dropping and coming back is not a second live.
      const told = await prisma.notification.findMany({
        where: {
          userId: { in: owners.map((o) => o.id) },
          type: alert.type,
          data: { path: ['streamId'], equals: alert.live.streamId },
        },
        select: { userId: true },
      });
      const toldIds = new Set(told.map((n) => n.userId));
      owners = owners.filter((o) => !toldIds.has(o.id));
    }
    const link = `${env.CLIENT_URL || 'https://bewithme.live'}${alert.path}`;
    const emails = [...new Set(owners.map((o) => o.email.toLowerCase()))];
    const results = await Promise.allSettled([
      ...owners.map((o) =>
        createNotification({
          userId: o.id,
          type: alert.type,
          title: alert.title,
          body: alert.body,
          data: { url: alert.path, ...alert.live },
          url: alert.path,
        }),
      ),
      ...emails.map((to) =>
        sendOwnerEmail(to, alert.title, [alert.body, ...(alert.details ?? [])], { href: link, label: alert.action }),
      ),
    ]);
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) logger.error(`[owner-alert] ${failed}/${results.length} failed: ${alert.type}`);
  } catch (err: any) {
    logger.error(`[owner-alert] ${alert.type} failed: ${err?.message || err}`);
  }
}
