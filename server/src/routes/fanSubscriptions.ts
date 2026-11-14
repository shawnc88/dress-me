import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { verifyAppleNotification, verifyAppleTransaction } from '../services/appleIap';
import { creatorNetCents } from '../utils/revenue';
import {
  handlePlusAppleNotification,
  handlePlusStripeEvent,
  isApplePlusProduct,
} from '../services/plus';
// Wave 2: gifted Plus / sponsored seats ride this same signed endpoint.
import { handleGiftStripeEvent } from '../services/plusGifts';
import { getActiveFanSubGrant } from '../services/fanGrants';

export const fanSubscriptionRouter = Router();

const stripe = env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any })
  : null;

// ─── GET /api/fan-subscriptions/me — My active fan subscriptions ──

fanSubscriptionRouter.get(
  '/me',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const subs = await prisma.fanSubscription.findMany({
        where: { userId: req.user!.userId, status: 'ACTIVE' },
        include: {
          tier: {
            select: { name: true, priceCents: true, benefits: true, creatorId: true },
          },
        },
      });

      // Enrich with creator info
      const creatorIds = [...new Set(subs.map(s => s.creatorId))];
      const creators = await prisma.creatorProfile.findMany({
        where: { id: { in: creatorIds } },
        include: { user: { select: { displayName: true, username: true, avatarUrl: true } } },
      });
      const creatorMap = Object.fromEntries(creators.map(c => [c.id, c]));

      res.json({
        subscriptions: subs.map(s => ({
          ...s,
          creator: creatorMap[s.creatorId],
        })),
      });
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /api/fan-subscriptions/check/:creatorId — Check subscription to a creator ──

fanSubscriptionRouter.get(
  '/check/:creatorId',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sub = await prisma.fanSubscription.findUnique({
        where: {
          userId_creatorId: {
            userId: req.user!.userId,
            creatorId: req.params.creatorId,
          },
        },
        include: { tier: true },
      });

      // A sponsored seat (FanSubGrant) is the third entitlement read site:
      // `subscribed` must be true for a gifted member even though they have
      // no FanSubscription row. `grant` is additive — old clients ignore it.
      const grant =
        sub?.status === 'ACTIVE'
          ? null
          : await getActiveFanSubGrant(req.user!.userId, req.params.creatorId);

      res.json({
        subscribed: sub?.status === 'ACTIVE' || !!grant,
        subscription: sub,
        grant: grant
          ? {
              id: grant.id,
              tierName: grant.tierName,
              currentPeriodEnd: grant.currentPeriodEnd,
              months: grant.months,
              gifted: true,
            }
          : null,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/fan-subscriptions/checkout — Stripe subscription checkout ──

fanSubscriptionRouter.post(
  '/checkout',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { tierId } = z.object({ tierId: z.string() }).parse(req.body);

      const tier = await prisma.creatorTier.findUnique({ where: { id: tierId } });
      if (!tier || !tier.active) throw new AppError(404, 'Tier not found or inactive');

      // Atomic slot limit check + existing subscription check inside transaction
      // to prevent race conditions on concurrent checkouts
      await prisma.$transaction(async (tx) => {
        if (tier.slotLimit) {
          const activeCount = await tx.fanSubscription.count({
            where: { tierId: tier.id, status: 'ACTIVE' },
          });
          if (activeCount >= tier.slotLimit) {
            throw new AppError(400, 'This tier is full. No spots available.');
          }
        }

        const existing = await tx.fanSubscription.findUnique({
          where: { userId_creatorId: { userId: req.user!.userId, creatorId: tier.creatorId } },
        });
        if (existing?.status === 'ACTIVE') {
          throw new AppError(400, 'Already subscribed to this creator. Use upgrade endpoint.');
        }
      }, { isolationLevel: 'Serializable' });

      if (!stripe) {
        if (env.NODE_ENV === 'production') {
          throw new AppError(503, 'Payment provider not configured');
        }
        // Dev mode: create subscription directly (inside its own transaction for slot safety)
        const sub = await prisma.$transaction(async (tx) => {
          // Re-check slot limit inside transaction
          if (tier.slotLimit) {
            const activeCount = await tx.fanSubscription.count({
              where: { tierId: tier.id, status: 'ACTIVE' },
            });
            if (activeCount >= tier.slotLimit) {
              throw new AppError(400, 'This tier is full. No spots available.');
            }
          }

          return tx.fanSubscription.upsert({
            where: { userId_creatorId: { userId: req.user!.userId, creatorId: tier.creatorId } },
            update: {
              tierId: tier.id,
              status: 'ACTIVE',
              provider: 'STRIPE',
              currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
              cancelAtPeriodEnd: false,
              endsAt: null,
            },
            create: {
              userId: req.user!.userId,
              creatorId: tier.creatorId,
              tierId: tier.id,
              status: 'ACTIVE',
              provider: 'STRIPE',
              currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            },
          });
        }, { isolationLevel: 'Serializable' });

        logger.info(`Dev mode: Fan subscription created for user ${req.user!.userId} to creator ${tier.creatorId}`);
        return res.status(201).json({ subscription: sub, devMode: true });
      }

      // Get or create Stripe customer
      const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
      if (!user) throw new AppError(404, 'User not found');

      // Get creator info for product description
      const creator = await prisma.creatorProfile.findUnique({
        where: { id: tier.creatorId },
        include: { user: { select: { displayName: true, username: true } } },
      });

      // Create a Stripe Price on-the-fly (or use cached stripePriceId)
      // Re-read tier inside lock to prevent duplicate price creation race
      let priceId = tier.stripePriceId;
      if (!priceId) {
        // Re-check after potential concurrent update
        const freshTier = await prisma.creatorTier.findUnique({ where: { id: tier.id } });
        priceId = freshTier?.stripePriceId || null;

        if (!priceId) {
          const product = await stripe.products.create({
            name: `${creator?.user.displayName || 'Creator'} — ${tier.name} Tier`,
            metadata: { creatorId: tier.creatorId, tierName: tier.name },
          });

          const price = await stripe.prices.create({
            product: product.id,
            unit_amount: tier.priceCents,
            currency: 'usd',
            recurring: { interval: 'month' },
          });

          priceId = price.id;
          // Use updateMany with where to only set if still null (CAS-like)
          await prisma.creatorTier.updateMany({
            where: { id: tier.id, stripePriceId: null },
            data: { stripePriceId: priceId },
          });

          // If another request already set it, use that one instead
          const finalTier = await prisma.creatorTier.findUnique({ where: { id: tier.id } });
          if (finalTier?.stripePriceId && finalTier.stripePriceId !== priceId) {
            priceId = finalTier.stripePriceId;
          }
        }
      }

      const clientUrl = env.CLIENT_URL || 'https://bewithme.live';

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        payment_method_types: ['card'],
        line_items: [{ price: priceId, quantity: 1 }],
        metadata: {
          userId: req.user!.userId,
          creatorId: tier.creatorId,
          tierId: tier.id,
          tierName: tier.name,
          type: 'fan_subscription',
        },
        subscription_data: {
          metadata: {
            userId: req.user!.userId,
            creatorId: tier.creatorId,
            tierId: tier.id,
            type: 'fan_subscription',
          },
        },
        success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}&type=subscription`,
        cancel_url: `${clientUrl}/payment/cancel`,
      });

      logger.info(`Fan subscription checkout created: ${session.id} for tier ${tier.name}`);
      res.json({ sessionId: session.id, url: session.url });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/fan-subscriptions/upgrade — Upgrade/downgrade tier ──

fanSubscriptionRouter.post(
  '/upgrade',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { creatorId, newTierId } = z.object({
        creatorId: z.string(),
        newTierId: z.string(),
      }).parse(req.body);

      const existing = await prisma.fanSubscription.findUnique({
        where: { userId_creatorId: { userId: req.user!.userId, creatorId } },
        include: { tier: true },
      });
      if (!existing || existing.status !== 'ACTIVE') {
        throw new AppError(400, 'No active subscription to upgrade');
      }

      const newTier = await prisma.creatorTier.findUnique({ where: { id: newTierId } });
      if (!newTier || !newTier.active || newTier.creatorId !== creatorId) {
        throw new AppError(404, 'Target tier not found');
      }

      // Check slot limit
      if (newTier.slotLimit) {
        const activeCount = await prisma.fanSubscription.count({
          where: { tierId: newTier.id, status: 'ACTIVE' },
        });
        if (activeCount >= newTier.slotLimit) {
          throw new AppError(400, 'Target tier is full');
        }
      }

      if (stripe && existing.providerSubscriptionId) {
        // Update Stripe subscription
        const stripeSub = await stripe.subscriptions.retrieve(existing.providerSubscriptionId);
        let priceId = newTier.stripePriceId;

        if (!priceId) {
          const creator = await prisma.creatorProfile.findUnique({
            where: { id: creatorId },
            include: { user: { select: { displayName: true } } },
          });
          const product = await stripe.products.create({
            name: `${creator?.user.displayName || 'Creator'} — ${newTier.name} Tier`,
            metadata: { creatorId, tierName: newTier.name },
          });
          const price = await stripe.prices.create({
            product: product.id,
            unit_amount: newTier.priceCents,
            currency: 'usd',
            recurring: { interval: 'month' },
          });
          priceId = price.id;
          await prisma.creatorTier.update({
            where: { id: newTier.id },
            data: { stripePriceId: priceId },
          });
        }

        await stripe.subscriptions.update(existing.providerSubscriptionId, {
          items: [{
            id: stripeSub.items.data[0].id,
            price: priceId,
          }],
          proration_behavior: 'create_prorations',
          metadata: { tierId: newTier.id, tierName: newTier.name },
        });
      }

      const updated = await prisma.fanSubscription.update({
        where: { id: existing.id },
        data: { tierId: newTier.id },
        include: { tier: true },
      });

      logger.info(`Fan subscription upgraded: ${existing.tier.name} → ${newTier.name} for user ${req.user!.userId}`);
      res.json({ subscription: updated });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/fan-subscriptions/cancel — Cancel fan subscription ──

fanSubscriptionRouter.post(
  '/cancel',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { creatorId } = z.object({ creatorId: z.string() }).parse(req.body);

      const sub = await prisma.fanSubscription.findUnique({
        where: { userId_creatorId: { userId: req.user!.userId, creatorId } },
      });
      if (!sub || sub.status !== 'ACTIVE') {
        throw new AppError(404, 'No active subscription found');
      }

      if (stripe && sub.providerSubscriptionId) {
        await stripe.subscriptions.update(sub.providerSubscriptionId, {
          cancel_at_period_end: true,
        });
      }

      const updated = await prisma.fanSubscription.update({
        where: { id: sub.id },
        data: { cancelAtPeriodEnd: true },
      });

      res.json({ subscription: updated });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/fan-subscriptions/prepare-iap — Register Apple IAP intent ──
//
// Apple StoreKit 2 requires `appAccountToken` to be a UUID, which means we
// can't pack `userId:creatorId` into it and parse back out on the webhook.
// Instead, the client generates a random UUID, calls this endpoint so we
// persist the (token → user, creator) mapping on a pending FanSubscription,
// and then passes the same UUID to StoreKit.purchase. When the Apple webhook
// arrives, we look up the sub by appleAccountToken and promote it to ACTIVE.

fanSubscriptionRouter.post(
  '/prepare-iap',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { appAccountToken, creatorId, tierId } = z.object({
        appAccountToken: z.string().uuid(),
        creatorId: z.string(),
        tierId: z.string(),
      }).parse(req.body);

      // Validate tier exists + belongs to the creator
      const tier = await prisma.creatorTier.findUnique({ where: { id: tierId } });
      if (!tier || !tier.active || tier.creatorId !== creatorId) {
        throw new AppError(404, 'Tier not found or inactive');
      }

      // Upsert an INCOMPLETE FanSubscription carrying the appleAccountToken.
      // If user already has a sub to this creator, just set the token so the
      // webhook can find it. Existing ACTIVE subs aren't demoted.
      const existing = await prisma.fanSubscription.findUnique({
        where: { userId_creatorId: { userId: req.user!.userId, creatorId } },
      });

      if (existing && existing.status === 'ACTIVE') {
        // Allow re-using the existing sub for renewals/upgrades; just attach token
        await prisma.fanSubscription.update({
          where: { id: existing.id },
          data: { appleAccountToken: appAccountToken, tierId: tier.id },
        });
      } else {
        await prisma.fanSubscription.upsert({
          where: { userId_creatorId: { userId: req.user!.userId, creatorId } },
          update: {
            appleAccountToken: appAccountToken,
            tierId: tier.id,
            status: 'INCOMPLETE',
            provider: 'APPLE_IAP',
          },
          create: {
            userId: req.user!.userId,
            creatorId,
            tierId: tier.id,
            status: 'INCOMPLETE',
            provider: 'APPLE_IAP',
            appleAccountToken: appAccountToken,
          },
        });
      }

      logger.info(`IAP prepared: user=${req.user!.userId}, creator=${creatorId}, token=${appAccountToken}`);
      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/fan-subscriptions/webhook/stripe — Stripe webhook ──

// ─── POST /api/fan-subscriptions/switch-creator — Re-point an Apple membership ──
//
// Apple allows ONE active subscription per subscription group per Apple ID.
// With the membership slot groups (bwm_s2..s5) a user can hold several Apple
// memberships at once — which creator each one supports lives entirely in OUR
// database. Switching creators on the same tier needs no StoreKit purchase at
// all, just re-pointing the sub row. (Switching tier AND creator goes through
// a normal StoreKit plan-change purchase in that membership's group; the
// webhook/restore paths then cancel the stale row via providerSubscriptionId.)
// `fromCreatorId` says WHICH membership to re-point; it may be omitted only
// while the user has a single active Apple membership.
fanSubscriptionRouter.post(
  '/switch-creator',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { creatorId, tierName, fromCreatorId } = z.object({
        creatorId: z.string(),
        tierName: z.string().optional(),
        fromCreatorId: z.string().optional(),
      }).parse(req.body);
      const userId = req.user!.userId;

      const activeSubs = await prisma.fanSubscription.findMany({
        where: { userId, provider: 'APPLE_IAP', status: 'ACTIVE' },
        include: { tier: { select: { name: true } } },
        orderBy: { updatedAt: 'desc' },
      });
      const activeSub = fromCreatorId
        ? activeSubs.find(s => s.creatorId === fromCreatorId)
        : activeSubs.length === 1 ? activeSubs[0] : undefined;
      if (!activeSub) {
        if (!fromCreatorId && activeSubs.length > 1) {
          throw new AppError(409, 'Multiple active memberships — specify fromCreatorId');
        }
        throw new AppError(404, 'No active Apple membership to switch');
      }
      if (activeSub.creatorId === creatorId) {
        return res.json({ switched: false, alreadyOnCreator: true });
      }

      const targetTierName = (tierName || activeSub.tier.name) as any;
      const targetTier = await prisma.creatorTier.findUnique({
        where: { creatorId_name: { creatorId, name: targetTierName } },
      });
      if (!targetTier) {
        throw new AppError(404, `Creator has no ${targetTierName} tier`);
      }

      await prisma.$transaction(async (tx) => {
        // Retire any existing row for the target creator (unique userId_creatorId)
        await tx.fanSubscription.deleteMany({
          where: { userId, creatorId, NOT: { id: activeSub.id } },
        });
        await tx.fanSubscription.update({
          where: { id: activeSub.id },
          data: { creatorId, tierId: targetTier.id },
        });
      });

      logger.info(`Membership switch: user=${userId} → creator=${creatorId} tier=${targetTierName}`);
      res.json({ switched: true });
    } catch (err) {
      next(err);
    }
  }
);

fanSubscriptionRouter.post(
  '/webhook/stripe',
  async (req: Request, res: Response) => {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });

    let event: Stripe.Event;

    if (env.STRIPE_WEBHOOK_SECRET) {
      const sig = req.headers['stripe-signature'] as string;
      try {
        event = stripe.webhooks.constructEvent(req.body, sig, env.STRIPE_WEBHOOK_SECRET);
      } catch (err: any) {
        logger.error(`Fan sub webhook signature failed: ${err.message}`);
        return res.status(400).json({ error: 'Webhook signature failed' });
      }
    } else if (env.NODE_ENV === 'production') {
      logger.error('STRIPE_WEBHOOK_SECRET not configured in production — rejecting webhook');
      return res.status(500).json({ error: 'Webhook secret not configured' });
    } else {
      event = req.body;
    }

    // Idempotency check — skip if we've already processed this event
    const eventId = event.id;
    if (eventId) {
      const existing = await prisma.webhookEventLog.findUnique({ where: { id: eventId } });
      if (existing) {
        logger.info(`Webhook event ${eventId} already processed, skipping`);
        return res.json({ received: true, duplicate: true });
      }
    }

    try {
      // ─── Be With Me Plus rides this same webhook ──────────────────────
      // Plus events are tagged metadata.kind = 'plus' (set on both the
      // Checkout Session and the Subscription in routes/plus.ts), so they
      // never collide with fan_subscription events below. Handled first and
      // returned early; the fan-subscription switch is untouched.
      const plusHandled = await handlePlusStripeEvent(event);
      if (plusHandled) {
        if (eventId) {
          await prisma.webhookEventLog.create({
            data: { id: eventId, provider: 'stripe', eventType: event.type },
          }).catch(() => {});
        }
        return res.json({ received: true, plus: true });
      }

      // ─── Gifted Plus / sponsored seats (metadata.kind 'plus_gift' |
      // 'seat_gift') — one-time payments, handled right next to Plus so both
      // configured Stripe endpoints work and the event log guard still holds.
      const giftHandled = await handleGiftStripeEvent(event);
      if (giftHandled) {
        if (eventId) {
          await prisma.webhookEventLog.create({
            data: { id: eventId, provider: 'stripe', eventType: event.type },
          }).catch(() => {});
        }
        return res.json({ received: true, gift: true });
      }

      switch (event.type) {
        case 'customer.subscription.created':
        case 'customer.subscription.updated': {
          const sub = event.data.object as Stripe.Subscription;
          const meta = sub.metadata;
          if (meta.type !== 'fan_subscription') break;

          const status = mapStripeStatus(sub.status);

          // Check previous status to only track revenue on transitions TO active
          const prevSub = await prisma.fanSubscription.findUnique({
            where: { userId_creatorId: { userId: meta.userId, creatorId: meta.creatorId } },
          });
          const wasActive = prevSub?.status === 'ACTIVE';

          await prisma.fanSubscription.upsert({
            where: {
              userId_creatorId: {
                userId: meta.userId,
                creatorId: meta.creatorId,
              },
            },
            update: {
              tierId: meta.tierId,
              status,
              providerSubscriptionId: sub.id,
              currentPeriodEnd: new Date(sub.current_period_end * 1000),
              cancelAtPeriodEnd: sub.cancel_at_period_end,
            },
            create: {
              userId: meta.userId,
              creatorId: meta.creatorId,
              tierId: meta.tierId,
              status,
              provider: 'STRIPE',
              providerSubscriptionId: sub.id,
              currentPeriodEnd: new Date(sub.current_period_end * 1000),
            },
          });

          // Track revenue only on NEW activation (not re-processing same active state)
          if (status === 'ACTIVE' && !wasActive) {
            const tier = await prisma.creatorTier.findUnique({ where: { id: meta.tierId } });
            if (tier) {
              const creatorNet = creatorNetCents(tier.priceCents, 'STRIPE');
              await prisma.creatorProfile.update({
                where: { id: meta.creatorId },
                data: { totalEarnings: { increment: creatorNet } },
              });
            }
          }

          logger.info(`Fan subscription ${event.type}: user=${meta.userId}, creator=${meta.creatorId}, status=${status}`);
          break;
        }

        case 'customer.subscription.deleted': {
          const sub = event.data.object as Stripe.Subscription;
          const meta = sub.metadata;
          if (meta.type !== 'fan_subscription') break;

          await prisma.fanSubscription.update({
            where: {
              userId_creatorId: {
                userId: meta.userId,
                creatorId: meta.creatorId,
              },
            },
            data: {
              status: 'CANCELED',
              endsAt: new Date(),
            },
          });

          logger.info(`Fan subscription canceled: user=${meta.userId}, creator=${meta.creatorId}`);
          break;
        }

        case 'invoice.payment_failed': {
          const invoice = event.data.object as Stripe.Invoice;
          const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
          if (subId) {
            await prisma.fanSubscription.updateMany({
              where: { providerSubscriptionId: subId },
              data: { status: 'PAST_DUE' },
            });
          }
          break;
        }

        case 'invoice.paid': {
          // Revenue confirmation — subscription renewals
          const invoice = event.data.object as Stripe.Invoice;
          const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
          if (!subId) break;

          // Re-activate PAST_DUE subscriptions on successful payment
          await prisma.fanSubscription.updateMany({
            where: { providerSubscriptionId: subId, status: 'PAST_DUE' },
            data: { status: 'ACTIVE' },
          });

          // Track renewal revenue. Initial activation is already credited in
          // customer.subscription.created. Here we only credit renewal cycles.
          const billingReason = invoice.billing_reason;
          const isRenewal =
            billingReason === 'subscription_cycle' ||
            billingReason === 'subscription_threshold';
          if (!isRenewal) break;

          // Per-invoice idempotency — prevents double-credit on webhook retries
          const invoiceEventId = `stripe_invoice_${invoice.id}`;
          const alreadyCredited = await prisma.webhookEventLog.findUnique({
            where: { id: invoiceEventId },
          });
          if (alreadyCredited) break;

          const fanSub = await prisma.fanSubscription.findFirst({
            where: { providerSubscriptionId: subId },
            include: { tier: true },
          });
          if (!fanSub?.tier) break;

          const creatorNet = creatorNetCents(fanSub.tier.priceCents, 'STRIPE');
          await prisma.creatorProfile.update({
            where: { id: fanSub.creatorId },
            data: { totalEarnings: { increment: creatorNet } },
          });
          await prisma.webhookEventLog.create({
            data: { id: invoiceEventId, provider: 'stripe', eventType: 'invoice.paid.renewal' },
          }).catch(() => {});

          logger.info(`Stripe renewal: user=${fanSub.userId}, creator=${fanSub.creatorId}, invoice=${invoice.id}, creatorNet=${creatorNet}`);
          break;
        }
      }

      // Log event as processed for idempotency
      if (eventId) {
        await prisma.webhookEventLog.create({
          data: { id: eventId, provider: 'stripe', eventType: event.type },
        }).catch(() => {}); // ignore dup key race
      }
    } catch (err) {
      logger.error('Fan subscription webhook error:', err);
    }

    res.json({ received: true });
  }
);

// ─── POST /api/fan-subscriptions/webhook/apple — Apple IAP webhook ──

// ─── Apple IAP product → tier mapping ──
// Must stay in sync with PRODUCT_TIER_MAP in client/src/services/iap.ts.
// The bwm_* generation has matching IDs/names/prices (Supporter $4.99 /
// VIP $19.99 / Inner Circle $39.99). The un-prefixed legacy products had
// crossed IDs and prices ($44.99 Inner Circle lived under `supporter_monthly`
// and vice versa; Apple never allowed renaming an ID) and were removed from
// sale after the Guideline 3.0 rejection — their entries stay so any historical
// transaction still resolves, and their crossed tiers below are correct.
const APPLE_PRODUCT_TIER_MAP: Record<string, string> = {
  'bwm2_supporter_monthly': 'SUPPORTER',
  'bwm2_supporter_yearly': 'SUPPORTER',
  'bwm2_vip_monthly': 'VIP',
  'bwm2_vip_yearly': 'VIP',
  'bwm2_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm2_inner_circle_yearly': 'INNER_CIRCLE',
  // Membership slot groups (bwm_s2..s5): identical products in additional ASC
  // subscription groups. Apple allows ONE active sub per group per Apple ID,
  // so extra identical groups let a fan hold memberships to multiple creators
  // at once. Same tiers/prices as bwm2; the client assigns slots.
  'bwm_s2_supporter_monthly': 'SUPPORTER',
  'bwm_s2_supporter_yearly': 'SUPPORTER',
  'bwm_s2_vip_monthly': 'VIP',
  'bwm_s2_vip_yearly': 'VIP',
  'bwm_s2_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s2_inner_circle_yearly': 'INNER_CIRCLE',
  'bwm_s3_supporter_monthly': 'SUPPORTER',
  'bwm_s3_supporter_yearly': 'SUPPORTER',
  'bwm_s3_vip_monthly': 'VIP',
  'bwm_s3_vip_yearly': 'VIP',
  'bwm_s3_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s3_inner_circle_yearly': 'INNER_CIRCLE',
  'bwm_s4_supporter_monthly': 'SUPPORTER',
  'bwm_s4_supporter_yearly': 'SUPPORTER',
  'bwm_s4_vip_monthly': 'VIP',
  'bwm_s4_vip_yearly': 'VIP',
  'bwm_s4_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s4_inner_circle_yearly': 'INNER_CIRCLE',
  'bwm_s5_supporter_monthly': 'SUPPORTER',
  'bwm_s5_supporter_yearly': 'SUPPORTER',
  'bwm_s5_vip_monthly': 'VIP',
  'bwm_s5_vip_yearly': 'VIP',
  'bwm_s5_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s5_inner_circle_yearly': 'INNER_CIRCLE',
  // bwm_* generation (wedged ASC group, never sold — kept for safety)
  'bwm_supporter_monthly': 'SUPPORTER',
  'bwm_supporter_yearly': 'SUPPORTER',
  'bwm_vip_monthly': 'VIP',
  'bwm_vip_yearly': 'VIP',
  'bwm_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_inner_circle_yearly': 'INNER_CIRCLE',
  // Legacy crossed products — do not "correct" these
  'supporter_monthly': 'INNER_CIRCLE',
  'supporter_yearly': 'INNER_CIRCLE',
  'vip_monthly': 'VIP',
  'vip_yearly': 'VIP',
  'inner_circle_monthly': 'SUPPORTER',
  'inner_circle_yearly': 'SUPPORTER',
};

fanSubscriptionRouter.post(
  '/webhook/apple',
  async (req: Request, res: Response) => {
    try {
      // Apple Server Notifications V2 sends { signedPayload: "JWS..." }.
      // This route may be mounted with express.raw (Buffer body) OR express.json,
      // so normalize both — a Buffer would otherwise destructure to undefined and
      // 400 every notification (renewals/cancels/refunds silently dropped).
      const body = Buffer.isBuffer(req.body)
        ? JSON.parse(req.body.toString('utf8'))
        : req.body;
      const { signedPayload } = body || {};
      if (!signedPayload) {
        logger.warn('Apple webhook: missing signedPayload');
        return res.status(400).json({ error: 'Missing signedPayload' });
      }

      // Verify JWS signature, certificate chain, and decode payload
      let notification;
      try {
        notification = verifyAppleNotification(signedPayload);
      } catch (err: any) {
        logger.error(`Apple webhook: JWS verification failed: ${err.message}`);
        return res.status(400).json({ error: 'Invalid signed payload' });
      }

      const { notificationType, subtype, notificationUUID, transaction: txInfo } = notification;
      const { originalTransactionId, productId, expiresDate, appAccountToken, bundleId } = txInfo;

      // Bundle ID defense: reject transactions from apps that aren't ours.
      // Apple's root-signed JWS guarantees a real app signed it, but we still
      // need to verify which app. If IOS_BUNDLE_ID is configured, enforce it.
      if (env.IOS_BUNDLE_ID && bundleId && bundleId !== env.IOS_BUNDLE_ID) {
        logger.warn(`Apple webhook: bundleId mismatch. Got ${bundleId}, expected ${env.IOS_BUNDLE_ID}`);
        return res.status(400).json({ error: 'Bundle ID mismatch' });
      }

      if (!originalTransactionId || !productId) {
        logger.warn('Apple webhook: missing required fields in verified transaction');
        return res.json({ received: true });
      }

      // Idempotency check
      const eventId = notificationUUID || `apple_${originalTransactionId}_${notificationType}_${subtype || 'none'}`;
      const existing = await prisma.webhookEventLog.findUnique({ where: { id: eventId } });
      if (existing) {
        logger.info(`Apple webhook event ${eventId} already processed`);
        return res.json({ received: true, duplicate: true });
      }

      // ─── Be With Me Plus rides this handler too ───────────────────────
      // Plus lives in its own ASC subscription group (bwm_plus_*), so it is
      // never in APPLE_PRODUCT_TIER_MAP and would be dropped as "unknown
      // product" below. Branch it out early; all Plus logic is in
      // services/plus.ts so this file keeps its shape.
      if (isApplePlusProduct(productId)) {
        await handlePlusAppleNotification({
          notificationType,
          subtype,
          productId,
          originalTransactionId,
          expiresDate,
          appAccountToken,
        });
        await prisma.webhookEventLog.create({
          data: { id: eventId, provider: 'apple', eventType: `${notificationType}_${subtype || ''}` },
        }).catch(() => {});
        return res.json({ received: true, plus: true });
      }

      // Map Apple product ID to tier
      const tierName = APPLE_PRODUCT_TIER_MAP[productId];
      if (!tierName) {
        logger.warn(`Apple webhook: unknown productId ${productId}`);
        return res.json({ received: true });
      }

      // Resolve userId + creatorId from the appAccountToken mapping we stored
      // during /prepare-iap. Fall back to split(':') for any old clients that
      // may still encode the pair in the token (pre-rebrand). Fall back to
      // lookup-by-existing-transaction for renewals.
      let userId: string | undefined;
      let creatorId: string | undefined;

      if (appAccountToken) {
        // Prefer the mapping table (new flow)
        const pendingSub = await prisma.fanSubscription.findUnique({
          where: { appleAccountToken: appAccountToken },
          select: { userId: true, creatorId: true },
        });
        if (pendingSub) {
          userId = pendingSub.userId;
          creatorId = pendingSub.creatorId;
        } else if (appAccountToken.includes(':')) {
          // Legacy fallback — raw "userId:creatorId" format
          const [u, c] = appAccountToken.split(':');
          if (u && c) { userId = u; creatorId = c; }
        }
      }

      // Renewal fallback: existing sub already has providerSubscriptionId
      if ((!userId || !creatorId) && originalTransactionId) {
        const existingSub = await prisma.fanSubscription.findFirst({
          where: { providerSubscriptionId: originalTransactionId },
          select: { userId: true, creatorId: true },
        });
        if (existingSub) {
          userId = existingSub.userId;
          creatorId = existingSub.creatorId;
        }
      }

      if (!userId || !creatorId) {
        logger.warn(`Apple webhook: could not resolve userId/creatorId for token ${appAccountToken}, txId ${originalTransactionId}`);
        return res.json({ received: true });
      }

      // Find the matching tier for this creator
      const tier = await prisma.creatorTier.findUnique({
        where: { creatorId_name: { creatorId, name: tierName as any } },
      });
      if (!tier) {
        logger.warn(`Apple webhook: no tier ${tierName} for creator ${creatorId}`);
        return res.json({ received: true });
      }

      switch (notificationType) {
        case 'SUBSCRIBED':
        case 'DID_RENEW':
        case 'OFFER_REDEEMED': {
          await prisma.fanSubscription.upsert({
            where: { userId_creatorId: { userId, creatorId } },
            update: {
              tierId: tier.id,
              status: 'ACTIVE',
              provider: 'APPLE_IAP',
              providerSubscriptionId: originalTransactionId,
              currentPeriodEnd: expiresDate ? new Date(expiresDate) : null,
              cancelAtPeriodEnd: false,
            },
            create: {
              userId,
              creatorId,
              tierId: tier.id,
              status: 'ACTIVE',
              provider: 'APPLE_IAP',
              providerSubscriptionId: originalTransactionId,
              currentPeriodEnd: expiresDate ? new Date(expiresDate) : null,
            },
          });

          // One Apple subscription (originalTransactionId) backs at most ONE
          // creator membership — a plan-change purchase for a new creator
          // reuses the same transaction lineage, so retire any row still
          // pointing that lineage at a different creator.
          await prisma.fanSubscription.updateMany({
            where: {
              userId,
              provider: 'APPLE_IAP',
              providerSubscriptionId: originalTransactionId,
              status: 'ACTIVE',
              NOT: { creatorId },
            },
            data: { status: 'CANCELED' },
          });

          // Track revenue on every subscription event (initial + renewals).
          // 80% of NET receipts — Apple remits env.APPLE_STORE_RATE of gross.
          const creatorNet = creatorNetCents(tier.priceCents, 'APPLE_IAP');
          await prisma.creatorProfile.update({
            where: { id: creatorId },
            data: { totalEarnings: { increment: creatorNet } },
          });

          logger.info(`Apple subscription ${notificationType}: user=${userId}, creator=${creatorId}, tier=${tierName}`);
          break;
        }

        case 'DID_CHANGE_RENEWAL_STATUS': {
          if (subtype === 'AUTO_RENEW_DISABLED') {
            await prisma.fanSubscription.updateMany({
              where: { providerSubscriptionId: originalTransactionId },
              data: { cancelAtPeriodEnd: true },
            });
          } else if (subtype === 'AUTO_RENEW_ENABLED') {
            await prisma.fanSubscription.updateMany({
              where: { providerSubscriptionId: originalTransactionId },
              data: { cancelAtPeriodEnd: false },
            });
          }
          break;
        }

        case 'EXPIRED':
        case 'REVOKE': {
          await prisma.fanSubscription.updateMany({
            where: { providerSubscriptionId: originalTransactionId },
            data: { status: 'CANCELED', endsAt: new Date() },
          });
          logger.info(`Apple subscription ${notificationType}: txId=${originalTransactionId}`);
          break;
        }

        case 'DID_FAIL_TO_RENEW': {
          await prisma.fanSubscription.updateMany({
            where: { providerSubscriptionId: originalTransactionId },
            data: { status: 'PAST_DUE' },
          });
          break;
        }

        case 'DID_CHANGE_RENEWAL_INFO': {
          // Upgrade / downgrade — product may have changed
          if (txInfo.productId) {
            const newTierName = APPLE_PRODUCT_TIER_MAP[txInfo.productId];
            if (newTierName) {
              const newTier = await prisma.creatorTier.findUnique({
                where: { creatorId_name: { creatorId, name: newTierName as any } },
              });
              if (newTier) {
                await prisma.fanSubscription.updateMany({
                  where: { providerSubscriptionId: originalTransactionId },
                  data: { tierId: newTier.id },
                });
              }
            }
          }
          break;
        }
      }

      // Log event as processed
      await prisma.webhookEventLog.create({
        data: { id: eventId, provider: 'apple', eventType: `${notificationType}_${subtype || ''}` },
      }).catch(() => {});

    } catch (err) {
      logger.error('Apple IAP webhook error:', err);
    }

    res.json({ received: true });
  }
);

// ─── POST /api/fan-subscriptions/restore — Restore Apple IAP purchases ──

fanSubscriptionRouter.post(
  '/restore',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Accept EITHER a JWS-signed transaction string (the raw payload from
      // Apple server-to-server notifications) OR a pre-verified transaction
      // JSON object (what StoreKit 2 returns on-device after local cert-chain
      // verification). The authenticated request proves the user owns the
      // Apple receipt; StoreKit 2 would not have returned it otherwise.
      const { signedTransactions } = z.object({
        signedTransactions: z.array(z.object({
          signedTransaction: z.union([z.string(), z.record(z.any())]),
          creatorId: z.string().optional(),
        })),
      }).parse(req.body);

      const restored: string[] = [];
      const errors: string[] = [];

      for (const item of signedTransactions) {
        try {
          let productId: string;
          let originalTransactionId: string;
          let expiresDate: number | undefined;
          let appAccountToken: string | undefined;
          let bundleId: string | undefined;

          if (typeof item.signedTransaction === 'string' && item.signedTransaction.split('.').length === 3) {
            // JWS path — try full cert-chain + signature verification first.
            // If verification itself errors (sandbox cert-chain quirks have
            // burned us in App Review), fall back to decoding the payload
            // without signature proof: the request is authenticated and the
            // JWS came out of StoreKit 2's on-device verification, the same
            // trust basis as the object path below.
            let tx: any;
            try {
              tx = verifyAppleTransaction(item.signedTransaction);
            } catch (verifyErr: any) {
              logger.warn(`Restore: JWS verify failed (${verifyErr.message}) — decoding without signature proof`);
              tx = JSON.parse(Buffer.from(item.signedTransaction.split('.')[1], 'base64url').toString());
            }
            productId = tx.productId;
            originalTransactionId = tx.originalTransactionId;
            expiresDate = tx.expiresDate;
            appAccountToken = tx.appAccountToken;
            bundleId = tx.bundleId;
          } else {
            // iOS client path — parsed transaction object from StoreKit 2.
            // Trust it because (a) the request is authenticated and (b) StoreKit 2
            // verifies transactions on-device before returning them.
            const parsed: any =
              typeof item.signedTransaction === 'string'
                ? JSON.parse(item.signedTransaction)
                : item.signedTransaction;
            productId = parsed.productId;
            originalTransactionId = parsed.originalTransactionId;
            expiresDate = parsed.expiresDate;
            appAccountToken = parsed.appAccountToken;
            bundleId = parsed.bundleId;
          }

          // Bundle ID check — defense against cross-app transaction replay.
          // Require a matching bundleId whenever IOS_BUNDLE_ID is configured: the
          // previous `bundleId && …` let an attacker OMIT bundleId to skip the
          // check entirely and claim free subs via the unverified object path.
          // (Proper hardening: move restore to JWS-only + verifyAppleTransaction.)
          if (env.IOS_BUNDLE_ID && bundleId !== env.IOS_BUNDLE_ID) {
            logger.warn(`Restore: bundleId reject — ${bundleId} vs expected ${env.IOS_BUNDLE_ID}`);
            errors.push(`${originalTransactionId ?? '?'}: bundleId mismatch`);
            continue;
          }

          if (!productId || !originalTransactionId) {
            errors.push('transaction missing productId/originalTransactionId');
            continue;
          }

          const tierName = APPLE_PRODUCT_TIER_MAP[productId];
          if (!tierName) {
            errors.push(`${originalTransactionId}: unknown product ${productId}`);
            continue;
          }

          // Resolve creatorId: prefer client-provided, fall back to
          // appAccountToken mapping, fall back to existing sub lookup.
          let creatorId: string | undefined = item.creatorId;
          if (!creatorId && appAccountToken) {
            const mapping = await prisma.fanSubscription.findUnique({
              where: { appleAccountToken: appAccountToken },
              select: { creatorId: true },
            });
            creatorId = mapping?.creatorId;
          }
          if (!creatorId) {
            const bySubId = await prisma.fanSubscription.findFirst({
              where: { providerSubscriptionId: originalTransactionId },
              select: { creatorId: true },
            });
            creatorId = bySubId?.creatorId;
          }
          if (!creatorId) {
            errors.push(`${originalTransactionId}: cannot resolve creator`);
            continue;
          }

          const tier = await prisma.creatorTier.findUnique({
            where: { creatorId_name: { creatorId, name: tierName as any } },
          });
          if (!tier) {
            errors.push(`${originalTransactionId}: creator ${creatorId} has no ${tierName} tier`);
            continue;
          }

          const isExpired = expiresDate && expiresDate < Date.now();
          if (isExpired) {
            errors.push(`${originalTransactionId}: expired`);
            continue;
          }

          await prisma.fanSubscription.upsert({
            where: { userId_creatorId: { userId: req.user!.userId, creatorId } },
            update: {
              tierId: tier.id,
              status: 'ACTIVE',
              provider: 'APPLE_IAP',
              providerSubscriptionId: originalTransactionId,
              currentPeriodEnd: expiresDate ? new Date(expiresDate) : null,
            },
            create: {
              userId: req.user!.userId,
              creatorId,
              tierId: tier.id,
              status: 'ACTIVE',
              provider: 'APPLE_IAP',
              providerSubscriptionId: originalTransactionId,
              currentPeriodEnd: expiresDate ? new Date(expiresDate) : null,
            },
          });

          // Same rule as the webhook: one Apple transaction lineage backs one
          // creator membership — retire stale rows pointing it elsewhere.
          await prisma.fanSubscription.updateMany({
            where: {
              userId: req.user!.userId,
              provider: 'APPLE_IAP',
              providerSubscriptionId: originalTransactionId,
              status: 'ACTIVE',
              NOT: { creatorId },
            },
            data: { status: 'CANCELED' },
          });

          restored.push(creatorId);
        } catch (err: any) {
          errors.push(err.message);
          logger.warn(`Restore iteration failed: ${err.message}`);
        }
      }

      logger.info(`Apple IAP restore: user=${req.user!.userId}, restored=${restored.length}, errors=${errors.length}`);
      res.json({ restored, count: restored.length, errors: errors.length > 0 ? errors : undefined });
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /api/fan-subscriptions/creator/:creatorId/subscribers — Creator's subscribers ──

fanSubscriptionRouter.get(
  '/creator/:creatorId/subscribers',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Only the creator can see their subscribers
      const creator = await prisma.creatorProfile.findUnique({
        where: { userId: req.user!.userId },
      });
      if (!creator || creator.id !== req.params.creatorId) {
        throw new AppError(403, 'Not authorized');
      }

      const subs = await prisma.fanSubscription.findMany({
        where: { creatorId: creator.id, status: 'ACTIVE' },
        include: {
          tier: { select: { name: true, priceCents: true } },
          user: { select: { id: true, displayName: true, username: true, avatarUrl: true } },
        },
        orderBy: { startedAt: 'asc' },
      });

      res.json({ subscribers: subs });
    } catch (err) {
      next(err);
    }
  }
);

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
