import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import type { Tx } from './paymentLedger';
import { invalidatePlus } from './plus';
import { createNotification } from './notifications';

// ─── Money side of removing an account ────────────────────────────────────
//
// Shared by the three ways an account is anonymized: self-service deletion,
// the legacy endpoint older app builds call, and admin removal.

/** Stop card billing in both directions: what they pay for, and what fans pay them. */
export async function cancelStripeBilling(userId: string, creatorId?: string): Promise<void> {
  if (!env.STRIPE_SECRET_KEY) return;
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any });
  const [fanSubs, plus] = await Promise.all([
    prisma.fanSubscription.findMany({
      where: {
        OR: [{ userId }, ...(creatorId ? [{ creatorId }] : [])],
        provider: 'STRIPE',
        status: { in: ['ACTIVE', 'PAST_DUE'] },
      },
      select: { providerSubscriptionId: true },
    }),
    prisma.subscription.findUnique({ where: { userId }, select: { provider: true, providerSubscriptionId: true } }),
  ]);
  const ids = fanSubs.map((s) => s.providerSubscriptionId);
  if (plus?.provider === 'STRIPE') ids.push(plus.providerSubscriptionId);
  for (const id of ids) {
    if (!id) continue;
    try {
      await stripe.subscriptions.cancel(id);
    } catch (err: any) {
      if (err?.code !== 'resource_missing') logger.error(`Stripe cancel failed for ${id}: ${err.message}`);
    }
  }
}

export interface Renewals {
  /** Card payments that will not be taken again. */
  stopped: number;
  /** Card payments Stripe would not stop. Tried again by the hourly check. */
  failed: number;
}

/**
 * Nobody is charged again for a closed account: not the person for what they
 * pay for, and not their fans. Unlike a deleted account's, a membership runs to
 * the end of what is paid for, so nothing is taken back and nothing stands in
 * the way if the account opens again. Finds only what still renews, so it can be
 * asked again and again. Apple's renewals can't be stopped from here: only the
 * person who pays can do that, on their phone.
 */
export async function stopRenewals(userId: string, creatorId?: string): Promise<Renewals> {
  const done: Renewals = { stopped: 0, failed: 0 };
  const [fanSubs, plus] = await Promise.all([
    prisma.fanSubscription.findMany({
      where: {
        OR: [{ userId }, ...(creatorId ? [{ creatorId }] : [])],
        provider: 'STRIPE',
        AND: { OR: [{ status: 'ACTIVE', cancelAtPeriodEnd: false }, { status: 'PAST_DUE' }] },
      },
      select: { id: true, userId: true, status: true, providerSubscriptionId: true },
    }),
    prisma.subscription.findFirst({
      where: {
        userId, provider: 'STRIPE', status: { not: 'CANCELED' },
        // A gifted month on top marks the row as ending while the card is still charged.
        OR: [{ cancelAtPeriodEnd: false }, { status: { in: ['PAST_DUE', 'INCOMPLETE'] } }, { source: 'GIFT' }],
      },
      select: { id: true, status: true, providerSubscriptionId: true },
    }),
  ]);
  if (!fanSubs.length && !plus) return done;
  const stripe = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any }) : null;

  /** 'gone' = over at Stripe, 'ending' = runs to the end of what is paid, null = it still renews. */
  const stop = async (id: string | null, status: string): Promise<'gone' | 'ending' | null> => {
    if (!id) return 'ending'; // never had a card behind it
    if (!stripe) return null;
    try {
      // Unpaid: Stripe would keep trying the card, so it ends now.
      if (status !== 'ACTIVE' && status !== 'TRIALING') { await stripe.subscriptions.cancel(id); return 'gone'; }
      await stripe.subscriptions.update(id, { cancel_at_period_end: true });
      return 'ending';
    } catch (err: any) {
      if (err?.code === 'resource_missing') return 'gone';
      logger.error(`Renewal not stopped for ${id}: ${err?.message || err}`);
      return null;
    }
  };

  for (const sub of fanSubs) {
    const how = await stop(sub.providerSubscriptionId, sub.status);
    if (!how) { done.failed++; continue; }
    done.stopped++;
    await prisma.fanSubscription.update({
      where: { id: sub.id },
      data: { cancelAtPeriodEnd: true, ...(how === 'gone' ? { status: 'CANCELED' as const, endsAt: new Date() } : {}) },
    });
    // The fan is told their own money news, and nothing about whose account it was.
    if (sub.userId !== userId) {
      await createNotification({
        userId: sub.userId, type: 'membership_ending', title: 'One of your memberships is ending',
        body: "It won't renew, and your card won't be charged for it again.",
      }).catch(() => {});
    }
  }
  if (plus) {
    const how = await stop(plus.providerSubscriptionId, plus.status);
    if (how) {
      done.stopped++;
      await prisma.subscription.update({ where: { id: plus.id }, data: { cancelAtPeriodEnd: true, ...(how === 'gone' ? { status: 'CANCELED' as const } : {}) } });
      invalidatePlus(userId);
    } else done.failed++;
  }
  return done;
}

/**
 * End every entitlement the account holds or sells. Apple keeps billing until
 * the person cancels there, so the Apple claim is left in place: it lets them
 * restore the same purchase on a new account (see accountIsGone).
 */
export async function endEntitlements(tx: Tx, userId: string, creatorId?: string): Promise<void> {
  await tx.fanSubscription.updateMany({
    where: {
      OR: [{ userId }, ...(creatorId ? [{ creatorId }] : [])],
      status: { in: ['ACTIVE', 'PAST_DUE', 'INCOMPLETE'] },
    },
    data: { status: 'CANCELED', endsAt: new Date() },
  });
  await tx.subscription.updateMany({
    where: { userId, status: { not: 'CANCELED' } },
    data: { status: 'CANCELED', cancelAtPeriodEnd: true },
  });
  invalidatePlus(userId);
}
