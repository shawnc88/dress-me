import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { invalidatePlus } from './plus';

const EXPIRY_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const DAY_MS = 24 * 60 * 60 * 1000;
// Renewals are announced by webhook. Allow this long for a late one before
// treating the period end as final. Same length as the Plus grace in plus.ts.
const RENEWAL_GRACE_MS = 3 * DAY_MS;
const PAST_DUE_GRACE_MS = 7 * DAY_MS;

/**
 * End memberships and Plus whose paid period is over, even when the provider's
 * notification never arrived. Every entitlement check reads `status`, so this
 * is what keeps them all in agreement. A renewal that lands later sets the row
 * back to ACTIVE.
 */
export async function expireSubscriptions(now = new Date()) {
  const renewalCutoff = new Date(now.getTime() - RENEWAL_GRACE_MS);
  // Told not to renew: nothing to wait for. Otherwise wait out the grace.
  const ended = [
    { status: 'ACTIVE' as const, cancelAtPeriodEnd: true, currentPeriodEnd: { lt: now } },
    { status: 'ACTIVE' as const, currentPeriodEnd: { lt: renewalCutoff } },
  ];

  try {
    const { count } = await prisma.fanSubscription.updateMany({
      where: {
        OR: [
          ...ended,
          { status: 'PAST_DUE', currentPeriodEnd: { lt: new Date(now.getTime() - PAST_DUE_GRACE_MS) } },
          // No end date on record: count from when the payment failed.
          { status: 'PAST_DUE', currentPeriodEnd: null, updatedAt: { lt: new Date(now.getTime() - PAST_DUE_GRACE_MS) } },
        ],
      },
      data: { status: 'CANCELED', endsAt: now },
    });
    if (count > 0) logger.info(`Subscription expiry: ${count} memberships ended`);
  } catch (err) {
    logger.error('Membership expiry failed:', err);
  }

  try {
    const where = {
      tier: 'PLUS' as const,
      OR: [
        ...ended,
        { status: { in: ['TRIALING' as const, 'PAST_DUE' as const] }, currentPeriodEnd: { lt: renewalCutoff } },
      ],
    };
    const lapsed = await prisma.subscription.findMany({ where, select: { id: true, userId: true } });
    if (lapsed.length > 0) {
      // Conditions repeated, so a renewal landing in between is not undone.
      const { count } = await prisma.subscription.updateMany({
        where: { ...where, id: { in: lapsed.map((s) => s.id) } },
        data: { status: 'CANCELED' },
      });
      lapsed.forEach((s) => invalidatePlus(s.userId));
      logger.info(`Subscription expiry: ${count} Plus memberships ended`);
    }
  } catch (err) {
    logger.error('Plus expiry failed:', err);
  }
}

/**
 * Start the subscription expiry checker.
 * Runs immediately on startup, then every hour.
 */
export function startSubscriptionExpiryJob() {
  logger.info('Subscription expiry job started (interval: 1h)');
  expireSubscriptions(); // run immediately
  setInterval(() => expireSubscriptions(), EXPIRY_INTERVAL_MS);
}
