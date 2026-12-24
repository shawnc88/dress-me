import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { authenticate, optionalAuth } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import {
  APPLE_PLUS_PRODUCTS,
  PLUS_SALES_ENABLED,
  ensurePlusPrices,
  getDoubleImpactWindow,
  getPlusMe,
  getPlusSubscription,
  invalidatePlus,
  plusIsLive,
} from '../services/plus';
// Wave 2: gifting Plus (grant rows + claim codes) and the recipient picker.
import {
  GrantError,
  PLUS_GIFT_PRICE_CENTS,
  claimPlusGrant,
  ensurePlusGiftPrices,
  getGrantPreview,
} from '../services/plusGifts';
import { issueAppleToken } from '../services/appleEvents';
import { assertNotPayingOnStripe, createPlusCheckout } from '../services/plusCheckout';
import { getBlockedUserIds } from '../utils/moderation';
import { mayGetGifts } from '../services/ageCheck';
import { closedCreatorIds, isClosed } from '../services/closedAccounts';

export const plusRouter = Router();

// Same lazy-client pattern as threads.ts / fanSubscriptions.ts — Plus must
// degrade to 503 rather than crash the process when Stripe isn't configured.
const stripe = env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any })
  : null;

/** The sale is gated until gifting has a pulse (spec §6 W2). */
function assertSalesEnabled() {
  if (!PLUS_SALES_ENABLED) {
    throw new AppError(403, 'Plus is not on sale yet.').withCode('PLUS_SALES_DISABLED');
  }
}

function requireStripe(): Stripe {
  if (!stripe) throw new AppError(503, 'Payment provider not configured');
  return stripe;
}

// ─── GET /api/plus/me ─────────────────────────────────────────────────────

plusRouter.get('/me', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getPlusMe(req.user!.userId));
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/plus/checkout — Stripe Checkout, mode subscription ─────────

plusRouter.post('/checkout', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    assertSalesEnabled();
    const { interval, source } = z
      .object({
        interval: z.enum(['month', 'year']).optional(),
        source: z.string().max(40).optional(),
      })
      .parse(req.body ?? {});
    const chosen = interval || 'month';
    const client = requireStripe();

    // Prices do not exist in the dashboard — they're created on first use and
    // found by lookup_key after that.
    const prices = await ensurePlusPrices(client);
    const priceId = chosen === 'year' ? prices.yearly : prices.monthly;

    const clientUrl = env.CLIENT_URL || 'https://bewithme.live';
    const metadata = {
      kind: 'plus',
      userId: req.user!.userId,
      interval: chosen,
      ...(source ? { source } : {}),
    };

    const session = await createPlusCheckout(client, req.user!.userId, {
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      metadata,
      // The subscription carries the same metadata so every later
      // subscription.* / invoice.* event can be routed back to Plus.
      subscription_data: { metadata },
      success_url: `${clientUrl}/payment/success?type=plus`,
      cancel_url: `${clientUrl}/payment/cancel`,
    });

    logger.info(`Plus checkout created: ${session.id} user=${req.user!.userId} interval=${chosen}`);
    res.json({ sessionId: session.id, url: session.url });
  } catch (err: any) {
    if (err instanceof AppError) return next(err);
    logger.error(`Plus checkout error: ${err?.message}`);
    next(new AppError(err?.statusCode || 500, err?.message || 'Checkout failed'));
  }
});

// ─── POST /api/plus/cancel · POST /api/plus/resume ────────────────────────

async function setCancelAtPeriodEnd(userId: string, cancel: boolean) {
  const sub = await getPlusSubscription(userId);
  if (!sub) throw new AppError(404, 'No Plus membership found');
  if (sub.provider === 'APPLE_IAP') {
    // Apple owns the renewal switch; changing it here would desync the badge.
    throw new AppError(409, 'Manage this membership in the App Store.').withCode('MANAGE_IN_APP_STORE');
  }
  if (stripe && sub.providerSubscriptionId) {
    await stripe.subscriptions.update(sub.providerSubscriptionId, { cancel_at_period_end: cancel });
  }
  const updated = await prisma.subscription.update({
    where: { userId },
    data: { cancelAtPeriodEnd: cancel },
    select: { cancelAtPeriodEnd: true, currentPeriodEnd: true },
  });
  invalidatePlus(userId);
  return updated;
}

plusRouter.post('/cancel', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await setCancelAtPeriodEnd(req.user!.userId, true);
    res.json({
      ok: true,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: updated.currentPeriodEnd ? updated.currentPeriodEnd.toISOString() : null,
    });
  } catch (err) {
    next(err);
  }
});

plusRouter.post('/resume', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await setCancelAtPeriodEnd(req.user!.userId, false);
    res.json({
      ok: true,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: updated.currentPeriodEnd ? updated.currentPeriodEnd.toISOString() : null,
    });
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/plus/prepare-iap ───────────────────────────────────────────
//
// StoreKit 2 requires appAccountToken to be a UUID, so the mapping
// (token → user) must live in our DB before the purchase — same flow as
// fanSubscriptions /prepare-iap. The client may send its own UUID; if it
// doesn't, we mint one and hand it back.

plusRouter.post('/prepare-iap', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    assertSalesEnabled();
    const { productId, appAccountToken } = z
      .object({
        productId: z.enum(['bwm_plus_monthly', 'bwm_plus_yearly']),
        appAccountToken: z.string().uuid().optional(),
      })
      .parse(req.body ?? {});

    const token = appAccountToken || (await import('crypto')).randomUUID();
    const interval = APPLE_PLUS_PRODUCTS[productId];
    const userId = req.user!.userId;

    const existing = await prisma.subscription.findUnique({ where: { userId } });

    // Buying here while a card is still being charged would bill them twice.
    if (stripe) await assertNotPayingOnStripe(stripe, existing);
    await issueAppleToken(token, userId, null);

    if (existing && plusIsLive(existing)) {
      // Renewal / plan change / gifted month — just attach the new token. The
      // rest of the row changes when Apple confirms the purchase.
      await prisma.subscription.update({
        where: { userId },
        data: { appleAccountToken: token },
      });
    } else {
      await prisma.subscription.upsert({
        where: { userId },
        update: {
          tier: 'PLUS',
          status: 'INCOMPLETE',
          provider: 'APPLE_IAP',
          billingInterval: interval,
          appleAccountToken: token,
        },
        create: {
          userId,
          tier: 'PLUS',
          status: 'INCOMPLETE',
          provider: 'APPLE_IAP',
          billingInterval: interval,
          appleAccountToken: token,
        },
      });
    }

    invalidatePlus(userId);
    logger.info(`Plus IAP prepared: user=${userId}, product=${productId}, token=${token}`);
    res.status(201).json({ ok: true, appAccountToken: token });
  } catch (err) {
    next(err);
  }
});

// ─── Double Impact Hour ───────────────────────────────────────────────────

// GET /api/plus/double-impact?creatorId=  (public — the in-room badge needs it)
plusRouter.get('/double-impact', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creatorId = String(req.query.creatorId || '').trim();
    if (!creatorId) throw new AppError(400, 'creatorId required');

    const creator = await prisma.creatorProfile.findUnique({
      where: { id: creatorId },
      select: { doubleImpactDay: true, doubleImpactHour: true, doubleImpactTz: true },
    });
    res.json(getDoubleImpactWindow((await closedCreatorIds()).has(creatorId) ? null : creator));
  } catch (err) {
    next(err);
  }
});

// GET /api/plus/double-impact/upcoming — windows for creators the user follows
plusRouter.get('/double-impact/upcoming', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const follows = await prisma.userFollow.findMany({
      where: { followerId: req.user!.userId },
      select: { creatorId: true },
      take: 500,
    });
    if (follows.length === 0) return res.json([]);

    const creators = await prisma.creatorProfile.findMany({
      where: {
        id: { in: follows.map((f) => f.creatorId), notIn: [...(await closedCreatorIds())] },
        doubleImpactDay: { not: null },
        doubleImpactHour: { not: null },
        user: { hiddenFromPublic: false },
      },
      select: {
        id: true,
        doubleImpactDay: true,
        doubleImpactHour: true,
        doubleImpactTz: true,
        user: { select: { username: true, displayName: true, avatarUrl: true } },
      },
    });

    const now = new Date();
    const horizon = now.getTime() + 7 * 24 * 60 * 60 * 1000;
    const items = creators
      .map((c) => {
        const w = getDoubleImpactWindow(c, now);
        if (!w.startsAt) return null;
        if (new Date(w.startsAt).getTime() > horizon) return null;
        return {
          creatorId: c.id,
          username: c.user?.username ?? null,
          displayName: c.user?.displayName ?? null,
          avatarUrl: c.user?.avatarUrl ?? null,
          startsAt: w.startsAt,
          endsAt: w.endsAt,
          label: w.label,
          active: w.active,
        };
      })
      .filter(Boolean) as Array<{ startsAt: string }>;

    items.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    res.json(items);
  } catch (err) {
    next(err);
  }
});

// ─── Gift a Plus ──────────────────────────────────────────────────────────
//
// Web/Android: ONE Stripe payment (mode 'payment', never a subscription —
// there is no card to renew). The webhook turns the payment into a PlusGrant
// with a claim code; claiming is what creates the entitlement.

plusRouter.post('/gift', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    assertSalesEnabled();
    const body = z
      .object({
        recipientUserId: z.string().optional(),
        months: z.union([z.literal(1), z.literal(3), z.literal(12)]),
        message: z.string().max(140).optional(),
        hideGranter: z.boolean().optional(),
      })
      .parse(req.body ?? {});

    const granterId = req.user!.userId;

    if (body.recipientUserId) {
      if (body.recipientUserId === granterId) {
        throw new AppError(400, 'Gift it to someone else.').withCode('SELF_GIFT');
      }
      const recipient = await prisma.user.findUnique({
        where: { id: body.recipientUserId },
        select: { id: true, username: true },
      });
      if (!recipient || recipient.username.startsWith('deleted_') || (await isClosed(recipient.id))) {
        throw new AppError(404, 'We can’t find that person.').withCode('RECIPIENT_NOT_FOUND');
      }
      // A blocked relation in either direction kills the gift before money
      // moves — a gift is a message, and blocks mean no messages.
      const blocked = await getBlockedUserIds(granterId);
      if (blocked.has(body.recipientUserId) || !(await mayGetGifts(body.recipientUserId))) {
        throw new AppError(403, 'You can’t gift this person.').withCode('BLOCKED');
      }
    }

    const client = requireStripe();
    const prices = await ensurePlusGiftPrices(client);
    const priceId = prices[body.months];
    if (!priceId) throw new AppError(503, 'Gift pricing is not available right now.');

    const user = await prisma.user.findUnique({
      where: { id: granterId },
      select: { email: true },
    });

    const url = env.CLIENT_URL || 'https://bewithme.live';
    const session = await client.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      ...(user?.email ? { customer_email: user.email } : {}),
      metadata: {
        kind: 'plus_gift',
        granterId,
        months: String(body.months),
        ...(body.recipientUserId ? { recipientUserId: body.recipientUserId } : {}),
        ...(body.message ? { message: body.message } : {}),
        ...(body.hideGranter ? { hideGranter: 'true' } : {}),
        priceCents: String(PLUS_GIFT_PRICE_CENTS[body.months]),
      },
      success_url: `${url}/payment/success?type=plus_gift`,
      cancel_url: `${url}/payment/cancel`,
    });

    logger.info(
      `Plus gift checkout: ${session.id} granter=${granterId} months=${body.months} recipient=${body.recipientUserId || 'link'}`,
    );
    res.json({ sessionId: session.id, url: session.url, priceCents: PLUS_GIFT_PRICE_CENTS[body.months] });
  } catch (err: any) {
    if (err instanceof AppError) return next(err);
    logger.error(`Plus gift checkout error: ${err?.message}`);
    next(new AppError(err?.statusCode || 500, err?.message || 'Checkout failed'));
  }
});

// ─── GET /api/plus/gift/recipients?q= — the recipient picker ──────────────
// People you actually talk to first (DM contacts, then accounts you follow),
// then a username/display-name search. Hidden and blocked accounts never
// appear, and neither do you.

plusRouter.get('/gift/recipients', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const me = req.user!.userId;
    const q = String(req.query.q || '').trim();
    const matches = (u: { username: string; displayName: string }) =>
      !q ||
      u.username.toLowerCase().includes(q.toLowerCase()) ||
      u.displayName.toLowerCase().includes(q.toLowerCase());

    const blocked = await getBlockedUserIds(me);
    const out: Array<{
      userId: string;
      username: string;
      displayName: string;
      avatarUrl: string | null;
      source: 'dm' | 'following' | 'search';
    }> = [];
    const seen = new Set<string>([me]);

    const push = (
      u: { id: string; username: string; displayName: string; avatarUrl: string | null; hiddenFromPublic?: boolean },
      source: 'dm' | 'following' | 'search',
    ) => {
      if (out.length >= 20) return;
      if (seen.has(u.id) || blocked.has(u.id)) return;
      if (u.hiddenFromPublic) return;
      if (u.username.startsWith('deleted_')) return;
      if (!matches(u)) return;
      seen.add(u.id);
      out.push({
        userId: u.id,
        username: u.username,
        displayName: u.displayName,
        avatarUrl: u.avatarUrl,
        source,
      });
    };

    // 1. DM contacts, most recent conversation first.
    const convos = await prisma.conversation.findMany({
      where: { OR: [{ user1Id: me }, { user2Id: me }] },
      orderBy: { lastAt: 'desc' },
      take: 60,
      select: {
        user1: { select: { id: true, username: true, displayName: true, avatarUrl: true, hiddenFromPublic: true } },
        user2: { select: { id: true, username: true, displayName: true, avatarUrl: true, hiddenFromPublic: true } },
      },
    });
    for (const c of convos) {
      const other = c.user1?.id === me ? c.user2 : c.user1;
      if (other) push(other, 'dm');
    }

    // 2. Creators you follow (UserFollow stores CreatorProfile ids).
    if (out.length < 20) {
      const follows = await prisma.userFollow.findMany({
        where: { followerId: me },
        orderBy: { createdAt: 'desc' },
        select: { creatorId: true },
        take: 200,
      });
      if (follows.length) {
        const profiles = await prisma.creatorProfile.findMany({
          where: { id: { in: follows.map((f) => f.creatorId) } },
          select: {
            user: { select: { id: true, username: true, displayName: true, avatarUrl: true, hiddenFromPublic: true } },
          },
        });
        for (const p of profiles) if (p.user) push(p.user, 'following');
      }
    }

    // 3. Open search — 2 characters minimum, same floor as /api/search.
    if (out.length < 20 && q.length >= 2) {
      const found = await prisma.user.findMany({
        where: {
          hiddenFromPublic: false,
          id: { not: me },
          OR: [
            { username: { contains: q, mode: 'insensitive' } },
            { displayName: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: { id: true, username: true, displayName: true, avatarUrl: true, hiddenFromPublic: true },
        take: 40,
      });
      for (const u of found) push(u, 'search');
    }

    res.json(out.slice(0, 20));
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/plus/grants/:code — the unwrap preview ──────────────────────

plusRouter.get('/grants/:code', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    res.json(await getGrantPreview(code, req.user!.userId));
  } catch (err: any) {
    if (err instanceof GrantError) {
      return next(new AppError(err.statusCode, err.message).withCode(err.code));
    }
    next(err);
  }
});

// ─── POST /api/plus/claim/:code — unwrap it ───────────────────────────────
// Plus is live the moment this returns; the client ceremony is for feeling,
// not for consent.

plusRouter.post('/claim/:code', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    res.json(await claimPlusGrant(code, req.user!.userId));
  } catch (err: any) {
    if (err instanceof GrantError) {
      return next(new AppError(err.statusCode, err.message).withCode(err.code));
    }
    next(err);
  }
});

// ─── POST /api/plus/billing-portal — manage the card in Stripe ────────────

plusRouter.post('/billing-portal', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sub = await getPlusSubscription(req.user!.userId);
    if (!sub) throw new AppError(404, 'No Plus membership found');
    if (sub.provider === 'APPLE_IAP') {
      throw new AppError(409, 'Manage this membership in the App Store.').withCode('MANAGE_IN_APP_STORE');
    }
    if (sub.provider !== 'STRIPE') {
      // A gifted month has no billing relationship to manage.
      throw new AppError(409, 'This membership has no billing to manage.').withCode('NO_BILLING_PORTAL');
    }
    const row = await prisma.subscription.findUnique({
      where: { userId: req.user!.userId },
      select: { stripeCustomerId: true },
    });
    if (!row?.stripeCustomerId) {
      throw new AppError(409, 'This membership has no billing to manage.').withCode('NO_BILLING_PORTAL');
    }

    const client = requireStripe();
    const url = env.CLIENT_URL || 'https://bewithme.live';
    const session = await client.billingPortal.sessions.create({
      customer: row.stripeCustomerId,
      return_url: `${url}/settings/plus`,
    });
    res.json({ url: session.url });
  } catch (err: any) {
    if (err instanceof AppError) return next(err);
    logger.error(`Plus billing portal error: ${err?.message}`);
    next(new AppError(err?.statusCode || 500, err?.message || 'Billing portal failed'));
  }
});
