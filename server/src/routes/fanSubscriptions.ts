import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { authenticate, authenticateEvenClosed } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { hideClosed } from '../middleware/hideClosed';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { AppleIapError, verifyAppleNotification, verifyAppleTransaction } from '../services/appleIap';
import { handleAppleNotification, issueAppleToken, restoreAppleTransaction, type EventOutcome } from '../services/appleEvents';
import { handleStripeWebhook } from '../services/stripeEvents';
import { getActiveFanSubGrant } from '../services/fanGrants';
import { NOBODY, closedAsDeleted, closedCreatorIds, closedUserIds } from '../services/closedAccounts';
import { publicCreatorSelect } from './streams';

export const fanSubscriptionRouter = Router();
hideClosed(fanSubscriptionRouter, { creatorId: 'creator' });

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
      const closed = await closedCreatorIds();
      const creators = await prisma.creatorProfile.findMany({
        where: { id: { in: creatorIds } },
        select: publicCreatorSelect,
      });
      // Still listed, so that it can be canceled, but without saying whose it was.
      const shown = await closedAsDeleted();
      const creatorMap = Object.fromEntries(creators.map(c => [c.id, { ...c, user: shown(c.user), ...(closed.has(c.id) ? { userId: NOBODY, isLive: false, socialLinks: null } : {}) }]));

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
      if (!tier || !tier.active || (await closedCreatorIds()).has(tier.creatorId)) throw new AppError(404, 'Tier not found or inactive');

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
            // Not if the creator changed the price meanwhile: it would be the old one.
            where: { id: tier.id, stripePriceId: null, priceCents: tier.priceCents },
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
      if (!existing || existing.status !== 'ACTIVE' || (await closedCreatorIds()).has(creatorId)) {
        throw new AppError(400, 'No active subscription to upgrade');
      }

      const newTier = await prisma.creatorTier.findUnique({ where: { id: newTierId } });
      if (!newTier || !newTier.active || newTier.creatorId !== creatorId) {
        throw new AppError(404, 'Target tier not found');
      }
      if (newTier.id === existing.tierId) return res.json({ subscription: existing });

      // Apple changes plans in its own purchase sheet; only Stripe can be
      // changed from here, and nothing moves until it says so.
      if (existing.provider !== 'STRIPE') {
        throw new AppError(400, 'Change this membership from the iOS app or your Apple subscriptions.');
      }
      if (env.NODE_ENV === 'production' && (!stripe || !existing.providerSubscriptionId)) {
        throw new AppError(503, 'Plan changes are unavailable right now.');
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
          await prisma.creatorTier.updateMany({
            where: { id: newTier.id, stripePriceId: null, priceCents: newTier.priceCents },
            data: { stripePriceId: priceId },
          });
        }

        // An upgrade is charged now and fails as a whole if the card does; a
        // downgrade leaves a credit on the next invoice.
        const upgrading = newTier.priceCents > existing.tier.priceCents;
        const changed = await stripe.subscriptions.update(existing.providerSubscriptionId, {
          items: [{
            id: stripeSub.items.data[0].id,
            price: priceId,
          }],
          proration_behavior: upgrading ? 'always_invoice' : 'create_prorations',
          payment_behavior: 'error_if_incomplete',
          metadata: { tierId: newTier.id, tierName: newTier.name },
        }).catch((err: any) => {
          if (err?.type !== 'StripeCardError' && err?.statusCode !== 402) throw err;
          throw new AppError(402, 'Your card was declined, so your membership was not changed.');
        });
        if (changed.status !== 'active' || changed.items.data[0]?.price.id !== priceId) {
          throw new AppError(402, 'The payment did not go through, so your membership was not changed.');
        }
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

      if (stripe && sub.provider === 'STRIPE' && sub.providerSubscriptionId) {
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
// persist the (token → user, creator) mapping (AppleAccountToken) beside a
// pending FanSubscription, and then passes the same UUID to StoreKit.purchase.
// When the Apple webhook arrives, we look the token up and promote the sub.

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
      if (!tier || !tier.active || tier.creatorId !== creatorId || (await closedCreatorIds()).has(creatorId)) {
        throw new AppError(404, 'Tier not found or inactive');
      }
      await issueAppleToken(appAccountToken, req.user!.userId, creatorId);

      // Upsert an INCOMPLETE FanSubscription carrying the appleAccountToken.
      // If user already has a sub to this creator, just set the token so the
      // webhook can find it. Existing ACTIVE subs aren't demoted.
      const existing = await prisma.fanSubscription.findUnique({
        where: { userId_creatorId: { userId: req.user!.userId, creatorId } },
      });

      if (existing && existing.status === 'ACTIVE') {
        // Allow re-using the existing sub for renewals/upgrades; just attach the
        // token. The tier changes when Apple confirms the purchase, not before.
        await prisma.fanSubscription.update({
          where: { id: existing.id },
          data: { appleAccountToken: appAccountToken },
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

      // Same price only: a different tier has to be bought from Apple.
      if (tierName && tierName !== activeSub.tier.name) {
        throw new AppError(400, 'Changing tier needs a new purchase.');
      }
      const targetTierName = activeSub.tier.name;
      const targetTier = await prisma.creatorTier.findUnique({
        where: { creatorId_name: { creatorId, name: targetTierName } },
      });
      if (!targetTier || (await closedCreatorIds()).has(creatorId)) {
        throw new AppError(404, `Creator has no ${targetTierName} tier`);
      }

      await prisma.$transaction(async (tx) => {
        const target = await tx.fanSubscription.findUnique({
          where: { userId_creatorId: { userId, creatorId } },
        });
        if (target?.status === 'ACTIVE') throw new AppError(409, 'You already support this creator.');
        // Retire any existing row for the target creator (unique userId_creatorId)
        await tx.fanSubscription.deleteMany({
          where: { userId, creatorId, NOT: { id: activeSub.id } },
        });
        await tx.fanSubscription.update({
          where: { id: activeSub.id },
          data: { creatorId, tierId: targetTier.id },
        });
        // Restores read the creator from here, so it has to follow the move.
        await tx.appleTransactionBinding.updateMany({
          where: { originalTransactionId: activeSub.providerSubscriptionId ?? '', userId },
          data: { creatorId },
        });
        // Renewals still carry the token this was bought with.
        await tx.appleAccountToken.updateMany({
          where: { originalTransactionId: activeSub.providerSubscriptionId ?? '', userId, creatorId: { not: null } },
          data: { creatorId },
        });
      });

      logger.info(`Membership switch: user=${userId} → creator=${creatorId} tier=${targetTierName}`);
      res.json({ switched: true });
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /api/fan-subscriptions/webhook/stripe — Stripe webhook ──
// Same handler as /api/threads/webhook; see services/stripeEvents.

fanSubscriptionRouter.post('/webhook/stripe', handleStripeWebhook);

// ─── POST /api/fan-subscriptions/webhook/apple — Apple IAP webhook ──
//
// A failure answers 5xx and stays out of the event log, so Apple sends it
// again; everything in services/appleEvents is safe to repeat.

fanSubscriptionRouter.post(
  '/webhook/apple',
  async (req: Request, res: Response) => {
    // Apple Server Notifications V2 sends { signedPayload: "JWS..." }.
    // This route may be mounted with express.raw (Buffer body) OR express.json,
    // so normalize both — a Buffer would otherwise destructure to undefined and
    // 400 every notification (renewals/cancels/refunds silently dropped).
    let signedPayload: unknown;
    try {
      const body = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8')) : req.body;
      signedPayload = body?.signedPayload;
    } catch {}
    if (typeof signedPayload !== 'string') {
      logger.warn('Apple webhook: missing signedPayload');
      return res.status(400).json({ error: 'Missing signedPayload' });
    }

    try {
      let id: string;
      let eventType: string;
      let handle: () => Promise<EventOutcome>;
      try {
        const notification = verifyAppleNotification(signedPayload);
        id = notification.notificationUUID;
        eventType = `${notification.notificationType}_${notification.subtype || ''}`;
        handle = () => handleAppleNotification(notification);
      } catch (err) {
        if (!(err instanceof AppleIapError)) throw err;
        if (err.code !== 'NO_TRANSACTION' || !err.notification) {
          logger.error(`Apple webhook: JWS verification failed: ${err.message}`);
          return res.status(400).json({ error: 'Invalid signed payload' });
        }
        // Genuine, but about no purchase (Apple's TEST notification).
        id = err.notification.notificationUUID;
        eventType = `${err.notification.notificationType}_${err.notification.subtype || ''}`;
        handle = async () => 'ignored';
      }

      if (await prisma.webhookEventLog.findUnique({ where: { id } })) {
        logger.info(`Apple webhook event ${id} already processed`);
        return res.json({ received: true, duplicate: true });
      }
      const outcome = await handle();
      await prisma.webhookEventLog.createMany({
        data: [{ id, provider: 'apple', eventType, outcome }],
        skipDuplicates: true,
      });
      res.json({ received: true });
    } catch (err: any) {
      logger.error(`Apple webhook failed, will be retried: ${err?.message || err}`);
      res.status(500).json({ error: 'Webhook handling failed' });
    }
  }
);

// ─── POST /api/fan-subscriptions/restore — Restore Apple IAP purchases ──
//
// Also how the app syncs a purchase it just made, memberships and Plus alike.
// Only Apple's signed transaction (StoreKit 2's jwsRepresentation, which the
// native plugin sends as signedTransactionInfo) counts as proof. A creatorId
// in the body is accepted from older clients and ignored.

// Works for a closed account too: Apple has already been paid.
fanSubscriptionRouter.post(
  '/restore',
  authenticateEvenClosed,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { signedTransactions } = z.object({
        signedTransactions: z.array(z.object({ signedTransaction: z.unknown() })).max(50),
      }).parse(req.body);

      const restored: string[] = [];
      const failures: AppError[] = [];

      for (const { signedTransaction } of signedTransactions) {
        try {
          if (typeof signedTransaction !== 'string') {
            throw new AppError(400, 'Apple’s signed receipt is missing. Please update the app and try again.')
              .withCode('SIGNED_TRANSACTION_REQUIRED');
          }
          restored.push(await restoreAppleTransaction(verifyAppleTransaction(signedTransaction), req.user!.userId));
        } catch (err: any) {
          logger.warn(`Restore refused for ${req.user!.userId}: ${err.message}`);
          if (err instanceof AppError) failures.push(err);
          else if (err instanceof AppleIapError) {
            failures.push(new AppError(400, 'Apple’s receipt could not be verified.').withCode(err.code));
          } else throw err;
        }
      }

      logger.info(`Apple IAP restore: user=${req.user!.userId}, restored=${restored.length}, errors=${failures.length}`);
      // A single purchase that was refused has to say so; a batch reports per item.
      if (signedTransactions.length === 1 && failures.length === 1) throw failures[0];
      res.json({
        restored,
        count: restored.length,
        errors: failures.length > 0 ? failures.map((f) => f.message) : undefined,
      });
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
        where: { creatorId: creator.id, status: 'ACTIVE', userId: { notIn: [...(await closedUserIds())] } },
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
