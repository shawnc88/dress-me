import type { Request, Response } from 'express';
import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { env, stripeWebhookSecrets } from '../config/env';
import { logger } from '../utils/logger';
import { AppError } from '../middleware/error';
import { creditCoinPurchase, reverseCoinPurchase } from './coinPurchases';
import { activateMembership, memberLock, settleEntitlements } from './entitlements';
import { handleIdCheckEvent } from './payoutIdCheck';
import { lockKey, type PaymentReversalInput } from './paymentLedger';
import { handlePlusStripeEvent, invalidatePlus } from './plus';
import { handleGiftStripeEvent } from './plusGifts';
import {
  invoicePaymentKey,
  invoicePeriod,
  invoiceSubscriptionId,
  invoiceSubscriptionMetadata,
  sessionIsPaid,
  sessionPaymentKey,
  stripeId,
  subscriptionPeriodEnd,
} from './stripeShapes';

// ─── The one Stripe webhook ───────────────────────────────────────────────
//
// Both configured URLs (/api/threads/webhook and
// /api/fan-subscriptions/webhook/stripe) run this, so either one alone covers
// coins, Plus, gifts and memberships. The event log only skips finished work;
// what makes a repeat harmless is that every handler is keyed on the payment.
// So a failure answers 5xx, stays out of the log, and Stripe sends it again.

const stripeClient = env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any })
  : null;

type Outcome = 'processed' | 'ignored';

/** Shared by both Stripe webhook URLs. Expects the raw request body. */
export async function handleStripeWebhook(req: Request, res: Response): Promise<void> {
  if (!stripeClient) {
    res.status(503).json({ error: 'Stripe not configured' });
    return;
  }

  const production = env.NODE_ENV === 'production';
  const secrets = stripeWebhookSecrets();
  let event: Stripe.Event | undefined;
  if (secrets.length > 0) {
    const signature = req.headers['stripe-signature'] as string;
    let reason = '';
    for (const secret of secrets) {
      try {
        event = stripeClient.webhooks.constructEvent(req.body, signature, secret);
        break;
      } catch (err: any) {
        reason = err.message;
      }
    }
    if (!event) {
      logger.error(`Stripe webhook signature failed: ${reason}`);
      res.status(400).json({ error: 'Webhook signature failed' });
      return;
    }
  } else if (production) {
    logger.error('STRIPE_WEBHOOK_SECRET not configured in production — rejecting webhook');
    res.status(500).json({ error: 'Webhook secret not configured' });
    return;
  } else {
    try {
      event = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8')) : req.body;
    } catch {}
    if (!event?.id || !event.type) {
      res.status(400).json({ error: 'Invalid event' });
      return;
    }
  }

  if (production && event!.livemode !== true) {
    logger.error(`Stripe webhook: refused test-mode event ${event!.id}`);
    res.status(400).json({ error: 'Test-mode events are not accepted' });
    return;
  }

  try {
    const result = await recordStripeEvent(event!, stripeClient);
    res.json({ received: true, ...(result === 'duplicate' ? { duplicate: true } : {}) });
  } catch (err: any) {
    logger.error(`Stripe webhook ${event!.type} ${event!.id} failed, will be retried: ${err?.message || err}`);
    res.status(500).json({ error: 'Webhook handling failed' });
  }
}

/** Process a verified event unless it is already done, then log it. */
export async function recordStripeEvent(
  event: Stripe.Event,
  stripe: Stripe | null,
): Promise<Outcome | 'duplicate'> {
  if (await prisma.webhookEventLog.findUnique({ where: { id: event.id } })) {
    logger.info(`Stripe event ${event.id} already processed, skipping`);
    return 'duplicate';
  }

  let outcome: Outcome;
  try {
    outcome = await dispatch(await withCurrentState(event, stripe), stripe);
  } catch (err) {
    // Our own refusals come out the same every time; the rest may pass on a retry.
    if (!(err instanceof AppError) || err.statusCode >= 500) throw err;
    logger.error(`Stripe event ${event.id} (${event.type}) not applied: ${err.message}`);
    outcome = 'ignored';
  }

  await prisma.webhookEventLog.createMany({
    data: [{ id: event.id, provider: 'stripe', eventType: event.type, outcome }],
    skipDuplicates: true,
  });
  return outcome;
}

/**
 * Events can arrive late and out of order, so subscription changes act on the
 * subscription as it is now. Basil invoices leave out their payment, which
 * refunds are matched on, so it is fetched too.
 */
async function withCurrentState(event: Stripe.Event, stripe: Stripe | null): Promise<Stripe.Event> {
  if (!stripe) return event;
  let object: any;
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
      object = await stripe.subscriptions.retrieve(event.data.object.id);
      break;
    case 'invoice.paid':
    case 'invoice.payment_failed': {
      const invoice = event.data.object;
      if (!invoiceSubscriptionId(invoice) || invoicePaymentKey(invoice) || invoice.amount_due === 0) return event;
      const { payments } = (await stripe.invoices.retrieve(invoice.id, { expand: ['payments'] })) as any;
      object = { ...invoice, payments };
      break;
    }
    default:
      return event;
  }
  return { ...event, data: { ...event.data, object } } as Stripe.Event;
}

async function dispatch(event: Stripe.Event, stripe: Stripe | null): Promise<Outcome> {
  if (event.type.startsWith('identity.verification_session.')) return handleIdCheckEvent(event);
  // Plus and gifts are tagged metadata.kind, memberships metadata.type; coins
  // carry neither.
  if (await handlePlusStripeEvent(event)) return 'processed';
  if (await handleGiftStripeEvent(event, stripe)) return 'processed';

  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      return creditCoins(event.data.object);

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'invoice.payment_failed':
    case 'invoice.paid':
      return handleMembershipEvent(event);

    case 'charge.refunded': {
      const charge = event.data.object;
      const paymentKey = stripeId(charge.payment_intent);
      if (!paymentKey) return 'ignored';
      return applyReversal(
        {
          reversalId: `refund_${charge.id}`,
          paymentKey,
          provider: 'STRIPE',
          kind: 'REFUND',
          status: 'FINAL',
          amountCents: charge.amount_refunded,
          occurredAt: new Date(event.created * 1000),
        },
        charge.amount,
      );
    }

    // An inquiry can turn into a dispute later, which only the middle two report.
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.closed': {
      const dispute = event.data.object;
      // warning_* is an inquiry: no money has moved.
      if (dispute.status.startsWith('warning_')) return 'ignored';
      const chargeId = stripeId(dispute.charge);
      const charge = stripe && chargeId ? await stripe.charges.retrieve(chargeId) : null;
      const paymentKey = stripeId(dispute.payment_intent) ?? stripeId(charge?.payment_intent);
      if (!paymentKey) return 'ignored';
      const closed = event.type === 'charge.dispute.closed';
      return applyReversal(
        {
          reversalId: dispute.id,
          paymentKey,
          provider: 'STRIPE',
          kind: 'DISPUTE',
          status: dispute.status === 'won' ? 'CLEARED' : closed || dispute.status === 'lost' ? 'FINAL' : 'OPEN',
          amountCents: dispute.amount,
          occurredAt: new Date(event.created * 1000),
        },
        charge?.amount ?? 0,
      );
    }

    default:
      return 'ignored';
  }
}

async function creditCoins(session: Stripe.Checkout.Session): Promise<Outcome> {
  const { userId, threads: rawThreads, packageId } = session.metadata ?? {};
  const threads = Number(rawThreads);
  if (session.mode === 'subscription' || !userId || !Number.isInteger(threads) || threads <= 0) return 'ignored';
  // Delayed payment methods complete first and pay later.
  if (!sessionIsPaid(session)) return 'processed';

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) {
    logger.error(`Coin payment ${session.id}: account ${userId} no longer exists`);
    return 'ignored';
  }
  const result = await creditCoinPurchase({
    userId,
    threads,
    amountCents: session.amount_total ?? 0,
    provider: 'STRIPE',
    paymentKey: sessionPaymentKey(session),
    productId: packageId,
  });
  logger.info(`Stripe coins: user=${userId}, threads=${threads}, package=${packageId}, duplicate=${result.duplicate}`);
  return 'processed';
}

/** A refund or dispute names only the payment, so offer it to coins first, then everything else. */
async function applyReversal(input: PaymentReversalInput, chargeCents: number): Promise<Outcome> {
  const coins = await reverseCoinPurchase(input);
  if (coins.found) return 'processed';
  const { found, plusUserIds } = await prisma.$transaction((tx) =>
    settleEntitlements(tx, input.paymentKey, chargeCents),
  );
  plusUserIds.forEach(invalidatePlus);
  // Kept either way: a payment processed after this picks it up.
  logger.info(`Stripe ${input.kind} ${input.status} on ${input.paymentKey}: found=${found}`);
  return 'processed';
}

// ─── Memberships ──────────────────────────────────────────────────────────
//
// Access follows the subscription events; creator earnings follow invoice.paid
// alone, first payment and renewals alike, once per invoice.

/** The tier Stripe is actually billing for, falling back to what we tagged. */
async function billedTier(sub: Stripe.Subscription) {
  const { creatorId, tierId } = sub.metadata;
  const priceId = sub.items?.data?.[0]?.price?.id;
  const byPrice = priceId
    ? await prisma.creatorTier.findFirst({
        where: { creatorId, OR: [{ stripePriceId: priceId }, { stripeYearlyPriceId: priceId }] },
      })
    : null;
  return byPrice ?? (tierId ? prisma.creatorTier.findFirst({ where: { id: tierId, creatorId } }) : null);
}

async function handleMembershipEvent(event: Stripe.Event): Promise<Outcome> {
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = event.data.object;
      const { type, userId, creatorId } = sub.metadata ?? {};
      if (type !== 'fan_subscription') return 'ignored';
      const [tier, user] = await Promise.all([
        billedTier(sub),
        prisma.user.findUnique({ where: { id: userId }, select: { id: true } }),
      ]);
      if (!tier || !user) {
        logger.error(`Membership ${sub.id}: tier or account no longer exists`);
        return 'ignored';
      }

      const status = mapStripeStatus(sub.status);
      await prisma.$transaction(async (tx) => {
        await lockKey(tx, memberLock(userId));
        const where = { userId_creatorId: { userId, creatorId } };
        const row = await tx.fanSubscription.findUnique({ where });
        const sameSub = row?.providerSubscriptionId === sub.id;
        // An abandoned or finished subscription must not end the one in use.
        if (row && !sameSub && row.providerSubscriptionId && row.status === 'ACTIVE' && status !== 'ACTIVE') return;
        const data = {
          tierId: tier.id,
          // Ended by a refund: only a new payment brings it back.
          status: sameSub && row.revokedAt ? row.status : status,
          provider: 'STRIPE' as const,
          providerSubscriptionId: sub.id,
          stripeCustomerId: stripeId(sub.customer),
          currentPeriodEnd: subscriptionPeriodEnd(sub),
          cancelAtPeriodEnd: sub.cancel_at_period_end,
          ...(sameSub ? {} : { lastPaymentKey: null, revokedAt: null }),
          ...(status === 'ACTIVE' && !(sameSub && row.revokedAt) ? { endsAt: null } : {}),
        };
        await tx.fanSubscription.upsert({ where, update: data, create: { userId, creatorId, ...data } });
      });
      logger.info(`Membership ${event.type}: user=${userId}, creator=${creatorId}, status=${status}`);
      return 'processed';
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object;
      if (sub.metadata?.type !== 'fan_subscription') return 'ignored';
      await prisma.fanSubscription.updateMany({
        where: { providerSubscriptionId: sub.id },
        data: { status: 'CANCELED', endsAt: new Date(), revokedAt: null },
      });
      logger.info(`Membership canceled: sub=${sub.id}`);
      return 'processed';
    }

    case 'invoice.payment_failed': {
      const subId = invoiceSubscriptionId(event.data.object);
      if (!subId) return 'ignored';
      // Stripe retries the same payment: a late failure must not undo its success.
      const paymentKey = invoicePaymentKey(event.data.object);
      await prisma.fanSubscription.updateMany({
        where: {
          providerSubscriptionId: subId,
          status: 'ACTIVE',
          ...(paymentKey ? { OR: [{ lastPaymentKey: null }, { lastPaymentKey: { not: paymentKey } }] } : {}),
        },
        data: { status: 'PAST_DUE' },
      });
      return 'processed';
    }

    case 'invoice.paid': {
      const invoice = event.data.object;
      const subId = invoiceSubscriptionId(invoice);
      if (!subId) return 'ignored';
      // This can beat customer.subscription.created, so the metadata comes first.
      const meta = invoiceSubscriptionMetadata(invoice);
      const row = await prisma.fanSubscription.findFirst({ where: { providerSubscriptionId: subId } });
      const payer = meta.type === 'fan_subscription' ? meta : row;
      if (!payer) return 'ignored';
      const { userId, creatorId } = payer;
      // The row knows the tier Stripe last confirmed; the metadata is as old as the invoice.
      const tierId = row?.creatorId === creatorId && row.userId === userId ? row.tierId : payer.tierId;
      const [tier, user] = await Promise.all([
        prisma.creatorTier.findFirst({ where: { id: tierId ?? '', creatorId } }),
        prisma.user.findUnique({ where: { id: userId ?? '' }, select: { id: true } }),
      ]);
      const { end } = invoicePeriod(invoice);
      if (!tier || !user || !end) {
        logger.error(`Membership invoice ${invoice.id}: tier or account no longer exists`);
        return 'ignored';
      }

      await prisma.$transaction((tx) =>
        activateMembership(tx, {
          userId: user.id,
          creatorId: tier.creatorId,
          tierId: tier.id,
          provider: 'STRIPE',
          providerSubscriptionId: subId,
          periodEnd: new Date(end * 1000),
          paymentKey: invoicePaymentKey(invoice),
          stripeCustomerId: stripeId(invoice.customer),
          // What was really paid, so credits and prorations are shared fairly.
          earning: { sourceKey: `stripe_invoice_${invoice.id}`, grossCents: invoice.amount_paid ?? tier.priceCents },
        }),
      );
      logger.info(`Membership invoice paid: user=${userId}, creator=${creatorId}, invoice=${invoice.id}`);
      return 'processed';
    }

    default:
      return 'ignored';
  }
}

function mapStripeStatus(stripeStatus: string): 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'INCOMPLETE' {
  switch (stripeStatus) {
    case 'active':
    case 'trialing':
      return 'ACTIVE';
    case 'past_due':
    case 'unpaid':
      // Stripe 'unpaid' means retry window exhausted but NOT truly canceled —
      // there's still a grace period for the user to update payment. Treat as
      // past-due so access stays gated but the sub isn't killed prematurely.
      return 'PAST_DUE';
    case 'canceled':
      return 'CANCELED';
    default:
      return 'INCOMPLETE';
  }
}
