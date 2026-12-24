import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { authenticate } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { getBlockedUserIds } from '../utils/moderation';
import { mayGetGifts } from '../services/ageCheck';
import { closedCreatorIds, isClosed } from '../services/closedAccounts';
import { SEAT_MONTH_FACTORS, seatGiftPriceCents } from '../services/plusGifts';

export const membershipRouter = Router();

// ─── Sponsor a seat — gift someone a creator membership ──────────────────
//
// Economically thin on purpose (see spec §4c: Stripe $4.99 → creator $3.63,
// we keep $0.91). This is a creator-love feature, so the honest ledger wins:
// ONE payment, ONE creator credit at purchase, and a `FanSubGrant` row
// instead of a FanSubscription — a gift is not a subscription on the
// recipient's card, and forcing it into that table would hand renewal
// webhooks a row with no provider subscription to renew.

const stripe = env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any })
  : null;

const TIER_LABEL: Record<string, string> = {
  SUPPORTER: 'Supporter',
  VIP: 'VIP',
  INNER_CIRCLE: 'Inner Circle',
};

// GET /api/memberships/gift/quote?creatorId=&tierName= — the price ladder
// the composer renders (1 / 3 / 12 with the duration discounts applied).
membershipRouter.get('/gift/quote', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creatorId = String(req.query.creatorId || '').trim();
    const tierName = String(req.query.tierName || '').trim().toUpperCase();
    if (!creatorId || !TIER_LABEL[tierName]) throw new AppError(400, 'creatorId and tierName are required');

    const tier = await prisma.creatorTier.findUnique({
      where: { creatorId_name: { creatorId, name: tierName as any } },
      select: { id: true, name: true, priceCents: true, active: true },
    });
    if (!tier || !tier.active || (await closedCreatorIds()).has(creatorId)) {
      throw new AppError(404, 'That tier isn’t available.').withCode('TIER_NOT_FOUND');
    }

    res.json({
      creatorId,
      tierName: tier.name,
      tierLabel: TIER_LABEL[tier.name],
      monthlyPriceCents: tier.priceCents,
      options: Object.keys(SEAT_MONTH_FACTORS)
        .map(Number)
        .sort((a, b) => a - b)
        .map((months) => ({
          months,
          priceCents: seatGiftPriceCents(tier.priceCents, months),
          discountPercent: Math.round((1 - SEAT_MONTH_FACTORS[months]) * 100),
        })),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/memberships/gift — Stripe payment → FanSubGrant (via webhook)
membershipRouter.post('/gift', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        recipientUserId: z.string(),
        creatorId: z.string(),
        tierName: z.enum(['SUPPORTER', 'VIP', 'INNER_CIRCLE']),
        months: z.union([z.literal(1), z.literal(3), z.literal(12)]),
      })
      .parse(req.body ?? {});

    const granterId = req.user!.userId;
    if (body.recipientUserId === granterId) {
      throw new AppError(400, 'Gift it to someone else.').withCode('SELF_GIFT');
    }

    const [recipient, creator] = await Promise.all([
      prisma.user.findUnique({
        where: { id: body.recipientUserId },
        select: { id: true, username: true, displayName: true },
      }),
      prisma.creatorProfile.findUnique({
        where: { id: body.creatorId },
        select: {
          id: true,
          userId: true,
          isOnboarded: true,
          user: { select: { displayName: true, username: true, hiddenFromPublic: true } },
        },
      }),
    ]);

    if (!recipient || recipient.username.startsWith('deleted_') || (await isClosed(recipient.id))) {
      throw new AppError(404, 'We can’t find that person.').withCode('RECIPIENT_NOT_FOUND');
    }
    if (!creator || !creator.isOnboarded || creator.user?.hiddenFromPublic || !(await mayGetGifts(creator.userId))) {
      throw new AppError(400, 'This creator can’t receive gifts yet.').withCode('CREATOR_NOT_READY');
    }
    // Sponsoring the creator's own seat is the self-gift loop with extra steps.
    if (creator.userId === body.recipientUserId) {
      throw new AppError(400, 'They already have the keys.').withCode('SELF_GIFT');
    }

    const blocked = await getBlockedUserIds(granterId);
    if (blocked.has(body.recipientUserId) || blocked.has(creator.userId) || !(await mayGetGifts(body.recipientUserId))) {
      throw new AppError(403, 'You can’t gift this membership.').withCode('BLOCKED');
    }

    const tier = await prisma.creatorTier.findUnique({
      where: { creatorId_name: { creatorId: body.creatorId, name: body.tierName } },
      select: { id: true, name: true, priceCents: true, active: true, slotLimit: true },
    });
    if (!tier || !tier.active) {
      throw new AppError(404, 'That tier isn’t available.').withCode('TIER_NOT_FOUND');
    }
    if (tier.priceCents <= 0) {
      throw new AppError(400, 'That tier is free — no need to gift it.').withCode('TIER_FREE');
    }
    // Respect the creator's slot cap the same way /fan-subscriptions/checkout
    // does: a gifted seat still occupies a seat.
    if (tier.slotLimit) {
      const [subs, grants] = await Promise.all([
        prisma.fanSubscription.count({ where: { tierId: tier.id, status: 'ACTIVE' } }),
        prisma.fanSubGrant.count({
          where: {
            creatorId: body.creatorId,
            tierName: body.tierName,
            status: 'ACTIVE',
            currentPeriodEnd: { gt: new Date() },
          },
        }),
      ]);
      if (subs + grants >= tier.slotLimit) {
        throw new AppError(400, 'This tier is full. No spots available.').withCode('TIER_FULL');
      }
    }

    if (!stripe) throw new AppError(503, 'Payment provider not configured');

    const priceCents = seatGiftPriceCents(tier.priceCents, body.months);
    const url = env.CLIENT_URL || 'https://bewithme.live';
    const creatorName = creator.user?.displayName || creator.user?.username || 'a creator';

    // price_data (ad hoc) rather than a stored Price: the amount is
    // tier price × months × discount, so there is no reusable price object.
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            unit_amount: priceCents,
            product_data: {
              name: `${TIER_LABEL[tier.name]} with ${creatorName}`,
              description: `${body.months} month${body.months === 1 ? '' : 's'}, gifted to @${recipient.username}`,
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        kind: 'seat_gift',
        granterId,
        recipientUserId: body.recipientUserId,
        creatorId: body.creatorId,
        tierId: tier.id,
        tierName: tier.name,
        months: String(body.months),
        priceCents: String(priceCents),
      },
      success_url: `${url}/payment/success?type=seat_gift`,
      cancel_url: `${url}/payment/cancel`,
    });

    logger.info(
      `Seat gift checkout: ${session.id} granter=${granterId} recipient=${body.recipientUserId} creator=${body.creatorId} ${tier.name} ${body.months}mo ${priceCents}c`,
    );
    res.json({ sessionId: session.id, url: session.url, priceCents, months: body.months });
  } catch (err: any) {
    if (err instanceof AppError) return next(err);
    logger.error(`Seat gift checkout error: ${err?.message}`);
    next(new AppError(err?.statusCode || 500, err?.message || 'Checkout failed'));
  }
});
