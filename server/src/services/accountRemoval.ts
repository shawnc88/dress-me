import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import type { Tx } from './paymentLedger';
import { invalidatePlus } from './plus';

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
