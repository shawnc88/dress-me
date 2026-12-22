import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { lockKey } from './paymentLedger';
import { plusIsLive } from './plus';

// ─── One Plus subscription per person ─────────────────────────────────────
//
// Our row follows Stripe by webhook, so it can be seconds (or a missed event)
// behind. Before opening a checkout we ask Stripe itself what this person has.

const LIVE_STRIPE_STATUSES = ['active', 'trialing', 'past_due', 'unpaid', 'paused'];

/** Refuse when the person already pays for Plus somewhere. */
function assertNoLivePlus(sub: Stripe.Subscription) {
  if (sub.metadata?.kind !== 'plus' || !LIVE_STRIPE_STATUSES.includes(sub.status)) return;
  if (sub.status === 'past_due' || sub.status === 'unpaid' || sub.status === 'paused') {
    throw new AppError(409, 'Your last Plus payment didn’t go through. Update your card in Plus settings instead of joining again.')
      .withCode('PLUS_PAYMENT_DUE');
  }
  if (sub.cancel_at_period_end) {
    throw new AppError(409, 'Your Plus is still running. Turn renewal back on in Plus settings instead of joining again.')
      .withCode('PLUS_ENDING');
  }
  throw new AppError(400, 'You already have Plus.').withCode('ALREADY_PLUS');
}

/** Ask Stripe about the subscription on file, if there is one. */
export async function assertNotPayingOnStripe(
  client: Stripe,
  row: { provider: string | null; providerSubscriptionId: string | null } | null,
) {
  if (row?.provider !== 'STRIPE' || !row.providerSubscriptionId) return;
  const current = await client.subscriptions.retrieve(row.providerSubscriptionId).catch((err: any) => {
    if (err?.statusCode === 404) return null;
    throw err;
  });
  if (current) assertNoLivePlus(current);
}

/** The person's Stripe customer: the one on file, else ours by email, else new. */
async function findOrCreateCustomer(client: Stripe, userId: string, email: string, onFile?: string | null) {
  if (onFile) {
    const customer = await client.customers.retrieve(onFile).catch((err: any) => {
      if (err?.statusCode === 404) return null;
      throw err;
    });
    if (customer && !customer.deleted) return customer.id;
  }
  const { data } = await client.customers.list({ email, limit: 100 });
  const mine = data.find((c) => c.metadata?.userId === userId);
  return mine?.id ?? (await client.customers.create({ email, metadata: { userId } })).id;
}

/**
 * Open a Plus checkout, making sure it can only end in one subscription: a
 * live one is refused, and any checkout still open in another tab is closed.
 */
export async function createPlusCheckout(
  client: Stripe,
  userId: string,
  params: Omit<Stripe.Checkout.SessionCreateParams, 'customer' | 'customer_email'>,
): Promise<Stripe.Checkout.Session> {
  return prisma.$transaction(
    async (tx) => {
      // Two taps at once take turns, so the second sees the first's session.
      await lockKey(tx, `checkout:plus:${userId}`);
      const [user, row] = await Promise.all([
        tx.user.findUnique({ where: { id: userId }, select: { email: true } }),
        tx.subscription.findUnique({ where: { userId } }),
      ]);
      if (!user) throw new AppError(404, 'User not found');

      // Also when a gift is stacked on top: the App Store may still be renewing
      // underneath, and only the person can see that.
      if (row?.provider === 'APPLE_IAP' && plusIsLive(row)) {
        throw new AppError(400, 'You already have Plus through the App Store.').withCode('ALREADY_PLUS');
      }
      await assertNotPayingOnStripe(client, row);

      const customer = await findOrCreateCustomer(client, userId, user.email, row?.stripeCustomerId);

      // Close open checkouts first, then look for subscriptions: one paid in
      // between shows up in the second list.
      const open = await client.checkout.sessions.list({ customer, status: 'open', limit: 100 });
      for (const session of open.data) {
        if (session.metadata?.kind !== 'plus') continue;
        await client.checkout.sessions.expire(session.id).catch((err: any) => {
          // Already paid or expired is fine; anything else is not.
          if (err?.type !== 'StripeInvalidRequestError') throw err;
        });
      }
      const subs = await client.subscriptions.list({ customer, status: 'all', limit: 100 });
      subs.data.forEach(assertNoLivePlus);

      return client.checkout.sessions.create({ ...params, customer });
    },
    { maxWait: 10_000, timeout: 40_000 },
  );
}
