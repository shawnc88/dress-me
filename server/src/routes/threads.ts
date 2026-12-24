import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { authenticate, authenticateEvenClosed } from '../middleware/auth';
import { AppError } from '../middleware/error';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { assertAppleTransactionAllowed, verifyAppleTransaction } from '../services/appleIap';
import { creditCoinPurchase } from '../services/coinPurchases';
import { heldThreadsFor } from '../services/creatorMoney';
import { countGifts, giftCountsByStream } from '../services/giftCounts';
import {
  applePaymentKey,
  buyerLock,
  flagGiftedShortfall,
  lockKey,
  openPayoutReview,
  withUnpaidThreads,
} from '../services/paymentLedger';
import { handleStripeWebhook } from '../services/stripeEvents';
import { serializable } from '../utils/serializable';
import type { Tx } from '../services/paymentLedger';
import { getSubscriptionBadge } from '../services/streaming/chat';
import { notifyGiftReceived } from '../services/notifications';
import { CREATOR_PAYOUT_RATE, threadsToCents } from '../utils/revenue'; // 210 threads = $1
// The gift catalog moved to utils/gifts.ts so services/pools.ts (club pools)
// reads the SAME price ladder and Plus gate instead of a second copy.
import {
  GIFT_PRICE_BY_TYPE,
  GIFT_QUANTITIES,
  GIFT_SURFACES,
  PLUS_ONLY_GIFTS,
  type GiftSurface,
} from '../utils/gifts';
import { getViewerFlair } from '../services/viewerFlair';
import { sendModerationAlert } from '../services/email';
import { OFFLIVE_HOLD_DAYS, isPlus, scoreMultiplierFor } from '../services/plus';
import { mayGetGifts } from '../services/ageCheck';
import { accountClosed, closedAsDeleted, closedCreatorIds, isClosedNow } from '../services/closedAccounts';
import { assertIdChecked, idCheckView, payoutIdCheckOn, refreshIdCheck, startIdCheck } from '../services/payoutIdCheck';
// The iOS gift rail is a CONSUMABLE verified through the coin path below.
import {
  APPLE_PLUS_GIFT_PRODUCT,
  APPLE_SEAT_GIFT_PRODUCT,
  createPlusGrant,
} from '../services/plusGifts';

export const threadRouter = Router();

// Initialize Stripe
const stripe = env.STRIPE_SECRET_KEY
  ? new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' as any })
  : null;

// Thread package config — must stay in sync with client + Apple IAP product IDs
interface CoinPackage {
  id: string;
  productId: string;         // Apple IAP product ID
  coins: number;             // total coins credited (base + bonus)
  priceLabel: string;
  usdAmount: number;         // cents
  badge?: 'most_popular' | 'best_value' | 'vip_pack';
  bonusLabel?: string;
  active: boolean;
}

// Bonus ladder is CAPPED AT 25%: coins pay out at 210/$1, so any pack that
// sells coins below ~125/$1 loses money on its own payout liability (the old
// 8,000-coin pack was −$3.11/sale). Never sell a coin cheaper than that.
// productIds are frozen in ASC (Apple can't rename) — the numeric suffix no
// longer matching `coins` is expected, same precedent as the legacy packs.
const THREAD_PACKAGES: CoinPackage[] = [
  { id: 'pack_500',   productId: 'bwm_threads_500',  coins: 500,  priceLabel: '$4.99',  usdAmount: 499,  active: true },
  { id: 'pack_1050',  productId: 'bwm_threads_1200', coins: 1200, priceLabel: '$9.99',  usdAmount: 999,  badge: 'most_popular', bonusLabel: '20% extra', active: true },
  { id: 'pack_5500',  productId: 'bwm_threads_3500', coins: 3125, priceLabel: '$24.99', usdAmount: 2499, badge: 'best_value',   bonusLabel: '25% extra', active: true },
  { id: 'pack_11500', productId: 'bwm_threads_8000', coins: 6250, priceLabel: '$49.99', usdAmount: 4999, badge: 'vip_pack',     bonusLabel: '25% extra', active: true },
];

// Legacy alias for backward compatibility with checkout endpoint
const LEGACY_PACKAGE_MAP: Record<string, CoinPackage> = {};
THREAD_PACKAGES.forEach(p => { LEGACY_PACKAGE_MAP[p.id] = p; });

// Get thread packages
threadRouter.get('/packages', (_req: Request, res: Response) => {
  res.json({ packages: THREAD_PACKAGES, payoutRate: CREATOR_PAYOUT_RATE });
});

// Get balance
threadRouter.get('/balance', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { threadBalance: true },
    });
    res.json({ balance: user?.threadBalance ?? 0 });
  } catch (err) {
    next(err);
  }
});

// POST /api/threads/checkout — Create Stripe Checkout Session
threadRouter.post('/checkout', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { packageId } = z.object({ packageId: z.string() }).parse(req.body);
    const pkg = THREAD_PACKAGES.find(p => p.id === packageId);
    if (!pkg) throw new AppError(400, 'Invalid package');

    if (!stripe) {
      if (env.NODE_ENV === 'production') {
        throw new AppError(503, 'Payment provider not configured');
      }
      // Dev mode: credit threads directly if Stripe not configured
      logger.info(`Stripe not configured — dev mode credit: ${pkg.coins} threads to user ${req.user!.userId}`);
      const user = await prisma.user.update({
        where: { id: req.user!.userId },
        data: { threadBalance: { increment: pkg.coins } },
        select: { threadBalance: true },
      });

      await prisma.threadPurchase.create({
        data: {
          userId: req.user!.userId,
          threads: pkg.coins,
          amountCents: pkg.usdAmount,
        },
      });

      return res.json({ devMode: true, balance: user.threadBalance, threads: pkg.coins });
    }

    const clientUrl = env.CLIENT_URL || 'https://bewithme.live';

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: pkg.priceLabel,
            description: `${pkg.coins} threads for Be With Me`,
          },
          unit_amount: pkg.usdAmount,
        },
        quantity: 1,
      }],
      metadata: {
        userId: req.user!.userId,
        packageId: pkg.id,
        threads: String(pkg.coins),
      },
      success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/payment/cancel`,
    });

    logger.info(`Stripe checkout session created: ${session.id} for user ${req.user!.userId}, package ${pkg.id}`);
    res.json({ sessionId: session.id, url: session.url });
  } catch (err: any) {
    // Log the actual error for debugging
    logger.error(`Thread checkout error: ${err.message}`, { type: err.type, code: err.code, statusCode: err.statusCode });
    if (err instanceof AppError) return next(err);
    // Wrap Stripe/unknown errors with meaningful message
    next(new AppError(err.statusCode || 500, err.message || 'Checkout failed'));
  }
});

// POST /api/threads/purchase — Direct purchase (dev fallback if no Stripe)
threadRouter.post('/purchase', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { packageId } = z.object({ packageId: z.string() }).parse(req.body);
    const pkg = THREAD_PACKAGES.find(p => p.id === packageId);
    if (!pkg) throw new AppError(400, 'Invalid package');

    // If Stripe is configured, redirect to checkout
    if (stripe) {
      throw new AppError(400, 'Use /api/threads/checkout for real payments');
    }

    if (env.NODE_ENV === 'production') {
      throw new AppError(503, 'Payment provider not configured');
    }

    // Dev mode: credit directly
    const user = await prisma.user.update({
      where: { id: req.user!.userId },
      data: { threadBalance: { increment: pkg.coins } },
      select: { threadBalance: true },
    });

    await prisma.threadPurchase.create({
      data: {
        userId: req.user!.userId,
        threads: pkg.coins,
        amountCents: pkg.usdAmount,
      },
    });

    res.json({ balance: user.threadBalance });
  } catch (err) {
    next(err);
  }
});

// Apple IAP consumable product → coin map (must match THREAD_PACKAGES.coins)
const APPLE_THREAD_PRODUCTS: Record<string, number> = {
  bwm_threads_500: 500,
  bwm_threads_1200: 1200,
  bwm_threads_3500: 3125,
  bwm_threads_8000: 6250,
  // Legacy consumables (removed from sale; IDs undercounted the granted amount)
  threads_500: 500,
  threads_1050: 1200,
  threads_5500: 3500,
  threads_11500: 8000,
};

// POST /api/threads/apple-iap — Credit threads from Apple IAP consumable purchase
// Works for a closed account too: Apple has already been paid, and the balance is kept for when it opens again.
threadRouter.post('/apple-iap', authenticateEvenClosed, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { signedTransaction } = z.object({
      signedTransaction: z.string(),
    }).parse(req.body);

    // Verify the Apple JWS signature and extract trusted payload
    let verifiedTx;
    try {
      verifiedTx = verifyAppleTransaction(signedTransaction);
    } catch (err: any) {
      logger.error(`Apple IAP thread purchase: JWS verification failed: ${err.message}`);
      throw new AppError(403, 'Transaction verification failed');
    }

    const { transactionId, productId } = verifiedTx;
    const userId = req.user!.userId;
    const paymentKey = applePaymentKey(transactionId);
    const buyer = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
    if (!buyer) throw new AppError(404, 'User not found');
    assertAppleTransactionAllowed(verifiedTx, buyer);
    const quantity = Math.max(1, verifiedTx.quantity || 1);

    // ─── Gift consumables ride this same verified path ──────────────────
    // Apple has no gift-subscription API (StoreKit gifting covers apps, not
    // auto-renewable IAPs), so gifting Plus on iOS is a CONSUMABLE the server
    // converts into a PlusGrant — never an auto-renewing product, and never a
    // link to the web (Guidelines 3.1.1 / 3.1.3).
    if (productId === APPLE_PLUS_GIFT_PRODUCT) {
      // Was this exact transaction already converted? (Same idempotency
      // question the coin path asks of ThreadPurchase.)
      const already = await prisma.plusGrant.findUnique({
        where: { stripeSessionId: paymentKey },
        select: { id: true },
      });
      const grant = await createPlusGrant({
        granterId: userId,
        // Apple tells us nothing about a recipient, so the buyer gets the
        // code and shares it themselves.
        recipientUserId: null,
        months: 1,
        provider: 'APPLE_IAP',
        paymentRef: paymentKey,
        environment: verifiedTx.environment,
      });
      // An existing grant comes back as-is, claim code included: only its
      // buyer may see it.
      if (grant.granterId !== userId) {
        throw new AppError(409, 'This purchase was already used on another account.')
          .withCode('PAYMENT_ALREADY_USED');
      }
      logger.info(`Apple IAP Plus gift: user=${userId}, grant=${grant.id}, txId=${transactionId}`);
      return res.json({
        plusGift: true,
        claimCode: grant.claimCode,
        months: grant.months,
        expiresAt: grant.expiresAt.toISOString(),
        duplicate: !!already,
      });
    }

    // A sponsored seat needs a creator AND a recipient; an Apple consumable
    // carries neither, and FanSubGrant cannot exist without them. Rather than
    // invent a dangling grant, iOS seat gifting is web-only for now.
    if (productId === APPLE_SEAT_GIFT_PRODUCT) {
      throw new AppError(501, 'Sponsoring a seat isn’t available in the app yet.')
        .withCode('SEAT_GIFT_WEB_ONLY');
    }

    // Validate product ID maps to a known thread count
    const threads = APPLE_THREAD_PRODUCTS[productId];
    if (!threads) {
      throw new AppError(400, `Invalid product: ${productId}`);
    }

    const total = threads * quantity;
    const result = await creditCoinPurchase({
      userId,
      threads: total,
      amountCents: 0, // Apple handles pricing; we don't know exact amount after Apple's cut
      provider: 'APPLE_IAP',
      paymentKey,
      productId,
      environment: verifiedTx.environment,
    });
    if (result.duplicate) {
      return res.json({ balance: result.balance, threads: result.threads, duplicate: true });
    }

    logger.info(`Apple IAP thread purchase: user=${userId}, product=${productId}, threads=${total}, txId=${transactionId}`);
    res.json({ balance: result.balance, threads: result.threads });
  } catch (err) {
    next(err);
  }
});

// POST /api/threads/webhook — Stripe. Same dispatcher as the fan-subscription
// webhook URL, so either endpoint may receive any event.
threadRouter.post('/webhook', (req: Request, res: Response, next: NextFunction) => {
  handleStripeWebhook(req, res).catch(next);
});

const GIFT_RESULT = {
  id: true, giftType: true, threads: true, quantity: true, surface: true, scoreMultiplier: true, holdUntil: true,
} as const;

/** The gift this attempt already paid for, or null. The same id on a different gift is refused. */
async function giftForAttempt(
  db: Pick<Tx, 'gift'>,
  senderId: string,
  attemptId: string,
  want: { giftType: string; quantity: number; streamId?: string; creatorId?: string },
) {
  const gift = await db.gift.findUnique({
    where: { senderId_attemptId: { senderId, attemptId } },
    select: { ...GIFT_RESULT, streamId: true, creatorId: true },
  });
  if (!gift) return null;
  const same =
    gift.giftType === want.giftType &&
    gift.quantity === want.quantity &&
    (want.streamId ? gift.streamId === want.streamId : gift.creatorId === want.creatorId);
  if (!same) throw new AppError(409, 'That send was already used for another gift.').withCode('ATTEMPT_REUSED');
  return gift;
}

// ─── POST /api/threads/gift ───────────────────────────────────────────────
// Emits directly to chat after the DB transaction (no client socket needed),
// so only PAID gifts ever appear. Handles both rails:
//   live    → streamId, stream must be LIVE, nothing held
//   offlive → creatorId + surface (profile/reel/dm/replay), 14-day hold
threadRouter.post('/gift', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Client-submitted `threads` is IGNORED — server uses canonical price map.
    const data = z.object({
      streamId: z.string().optional(),
      creatorId: z.string().optional(),   // CreatorProfile.id (off-live rail)
      surface: z.enum(GIFT_SURFACES).optional(),
      postId: z.string().optional(),
      conversationId: z.string().optional(),
      quantity: z.number().int().optional(),
      giftType: z.string(),
      message: z.string().max(200).optional(),
      attemptId: z.string().min(8).max(80).optional(),
    }).parse(req.body);

    const senderId = req.user!.userId;

    // Server-authoritative price lookup. Rejects unknown gift types.
    const unitCost = Object.hasOwn(GIFT_PRICE_BY_TYPE, data.giftType) ? GIFT_PRICE_BY_TYPE[data.giftType] : 0;
    if (!unitCost) {
      throw new AppError(400, `Unknown gift type: ${data.giftType}`);
    }

    const quantity = data.quantity ?? 1;
    if (!(GIFT_QUANTITIES as readonly number[]).includes(quantity)) {
      throw new AppError(400, `Quantity must be one of ${GIFT_QUANTITIES.join(', ')}`);
    }
    const cost = unitCost * quantity;

    // Answer a repeat with the first result. Checked before the rules below:
    // the live may have ended, or the balance run out, since it went through.
    const { attemptId } = data;
    const want = { giftType: data.giftType, quantity, streamId: data.streamId, creatorId: data.creatorId };
    const replay = async () => {
      const first = attemptId ? await giftForAttempt(prisma, senderId, attemptId, want) : null;
      if (!first) return false;
      const me = await prisma.user.findUnique({ where: { id: senderId }, select: { threadBalance: true } });
      const { streamId: _s, creatorId: _c, ...gift } = first;
      res.json({ success: true, duplicate: true, balance: me?.threadBalance ?? 0, gift });
      return true;
    };
    if (await replay()) return;

    // Entitlement gate BEFORE any balance work — a non-member must never be
    // able to spend Threads on a Plus-only gift.
    if (PLUS_ONLY_GIFTS.includes(data.giftType) && !(await isPlus(senderId))) {
      throw new AppError(403, 'Halo is a Plus gift.').withCode('PLUS_REQUIRED');
    }

    // 'live' is the default only when a stream was named; otherwise the
    // caller must say which surface it came from.
    const surface: GiftSurface = data.surface ?? (data.streamId ? 'live' : (undefined as any));
    if (!surface) {
      throw new AppError(400, 'surface is required when streamId is omitted');
    }
    const isOffLive = surface !== 'live';

    // Resolve the stream (live + replay rails) and the creator ledger.
    let stream: { id: string; creatorId: string; status: string } | null = null;
    if (data.streamId) {
      const found = await prisma.stream.findUnique({
        where: { id: data.streamId },
        select: { id: true, creatorId: true, status: true },
      });
      // Live path unchanged — same guard, same message.
      if (!found || (await closedCreatorIds()).has(found.creatorId) || (surface === 'live' && found.status !== 'LIVE')) {
        throw new AppError(400, 'Stream not found or not live');
      }
      stream = found;
    }

    const creatorId = stream?.creatorId || data.creatorId;
    if (!creatorId) {
      throw new AppError(400, 'streamId or creatorId is required');
    }

    // A gift must always land on a CreatorProfile, never a plain user:
    // creatorProfile.threadBalance IS the payout ledger.
    const creator = await prisma.creatorProfile.findUnique({
      where: { id: creatorId },
      select: {
        id: true,
        userId: true,
        isOnboarded: true,
        doubleImpactDay: true,
        doubleImpactHour: true,
        doubleImpactTz: true,
        user: { select: { hiddenFromPublic: true } },
      },
    });
    if (!creator) {
      throw new AppError(400, 'This creator can\u2019t receive gifts yet.').withCode('CREATOR_NOT_READY');
    }

    // Hard-reject self-gifting on EVERY path. Off-live gifting would
    // otherwise make the laundering loop frictionless: coins on a stolen
    // card → self-gift from a second account → request payout.
    if (creator.userId === senderId) {
      throw new AppError(400, 'You can\u2019t gift yourself.').withCode('SELF_GIFT');
    }

    // Threads piling up on someone who never set a payout method is a
    // liability we can't settle. Live gifting is unaffected (they're live).
    if (isOffLive && (!creator.isOnboarded || creator.user?.hiddenFromPublic)) {
      throw new AppError(400, 'This creator can\u2019t receive gifts yet.').withCode('CREATOR_NOT_READY');
    }

    const notReady = () => new AppError(400, 'This creator can\u2019t receive gifts yet.').withCode('CREATOR_NOT_READY');
    // The same words as above: the sender is never told why.
    if (!(await mayGetGifts(creator.userId))) throw notReady();

    // Double Impact: 2 only when the sender is Plus AND the creator's window
    // is live. SCORE only — `threads` (the payout number) is never doubled.
    const scoreMultiplier = await scoreMultiplierFor(senderId, creator);

    // Every gift clears a hold before it can be withdrawn, so a payment that
    // gets refunded or disputed is noticed first.
    const holdDays = isOffLive ? OFFLIVE_HOLD_DAYS : env.LIVE_HOLD_DAYS;
    const holdUntil = new Date(Date.now() + holdDays * 24 * 60 * 60 * 1000);

    // App Store test coins work like any others, but a payout of them has to be
    // looked at first. Only the accounts allowed to buy that way have any.
    const testCoins = (await withUnpaidThreads(prisma, [senderId], 'test')).length > 0;

    // Atomic balance check + deduction inside Serializable transaction
    // Prevents race condition where concurrent gifts overdraft balance
    const sent = await serializable(async (tx) => {
      // The same attempt may have gone through since the check above.
      if (attemptId && (await giftForAttempt(tx, senderId, attemptId, want))) return null;
      if (!(await mayGetGifts(creator.userId, tx))) throw notReady(); // answered since the check above
      if (await isClosedNow(senderId, tx)) throw accountClosed();
      if (testCoins) await lockKey(tx, buyerLock(senderId));
      const user = await tx.user.findUnique({
        where: { id: senderId },
        select: { threadBalance: true, displayName: true, username: true, avatarUrl: true },
      });
      if (!user) throw new AppError(404, 'User not found');
      if (user.threadBalance < cost) {
        throw new AppError(402, `You need ${cost - user.threadBalance} more Threads.`)
          .withCode('INSUFFICIENT_THREADS', { balance: user.threadBalance, needed: cost });
      }

      await tx.user.update({
        where: { id: senderId },
        data: { threadBalance: { decrement: cost } },
      });

      await tx.creatorProfile.update({
        where: { id: creator.id },
        data: { threadBalance: { increment: cost } },
      });

      const created = await tx.gift.create({
        data: {
          streamId: stream?.id ?? null,
          creatorId: creator.id,
          senderId,
          giftType: data.giftType,
          threads: cost,
          quantity,
          surface,
          postId: data.postId ?? null,
          conversationId: data.conversationId ?? null,
          scoreMultiplier,
          holdUntil,
          message: data.message,
          attemptId: attemptId ?? null,
        },
        select: GIFT_RESULT,
      });

      if (testCoins) await flagGiftedShortfall(tx, senderId);
      return { sender: user, gift: created };
    }).catch((err) => {
      // Two copies at once: the other one won, and this one was rolled back.
      if (attemptId && err?.code === 'P2002') return null;
      throw err;
    });
    if (!sent) {
      if (await replay()) return;
      throw new AppError(409, 'Please try that gift again.');
    }
    const { sender, gift } = sent;

    // Persist gift message in chat history (only when there IS a stream —
    // an off-live gift is a chat-less record).
    const chatMsg = stream
      ? await prisma.chatMessage.create({
          data: {
            streamId: stream.id,
            userId: senderId,
            type: 'GIFT',
            content: `${sender.displayName} sent ${data.giftType}${quantity > 1 ? ` x${quantity}` : ''} (${cost} threads)${data.message ? `: ${data.message}` : ''}`,
          },
        })
      : null;

    // Resolve the sender's subscription tier so the Live Effects Engine can
    // play tier-aware gift effects (VIP/Inner Circle gifts hit harder).
    // Cached 60s in getSubscriptionBadge — safe to await here.
    const senderTier = await getSubscriptionBadge(senderId, creator.id);
    const senderFlair = await getViewerFlair(senderId, creator.id);

    // Money moments: is this the creator's FIRST gift ever, or the gift that
    // crosses their first full dollar (210 threads)? These two celebrations
    // are the moment a creator decides the platform is real.
    // Keyed on creatorId now, so off-live gifts count too.
    const lifetimeThreads = await prisma.gift.aggregate({
      where: { creatorId: creator.id },
      _sum: { threads: true },
    }).then(a => a._sum.threads || 0).catch(() => 0);
    const firstGiftForCreator = lifetimeThreads === cost;
    const firstDollarForCreator =
      lifetimeThreads >= CREATOR_PAYOUT_RATE && lifetimeThreads - cost < CREATOR_PAYOUT_RATE;

    const payload = {
      id: chatMsg?.id || gift.id,
      type: 'gift',
      streamId: stream?.id ?? null, // lets clients ignore gifts leaked from another room
      sender: sender.displayName,
      senderUsername: sender.username,
      senderAvatar: sender.avatarUrl,
      senderTier, // 'SUPPORTER' | 'VIP' | 'INNER_CIRCLE' | null (additive; existing clients ignore)
      senderClub: senderFlair.club,
      senderLevel: senderFlair.level,
      senderPlus: senderFlair.plus,
      giftType: data.giftType,
      threads: cost,
      quantity,
      scoreMultiplier,
      surface,
      message: data.message,
      // Money-moment fields (additive) — the creator's client turns these
      // into "+$X.XX" toasts and first-gift/first-dollar celebrations.
      creatorUserId: creator.userId,
      firstGiftForCreator,
      firstDollarForCreator,
    };

    // Emit gift message to chat directly from the server
    // This is the source of truth — only fires after payment succeeds
    const { io } = await import('../index');
    if (stream) {
      io.to(`stream:${stream.id}`).emit('gift-received', payload);
    }
    // Off-live: the creator isn't in a stream room, so reach them directly.
    if (isOffLive) {
      io.to(`user:${creator.userId}`).emit('gift-received-offstage', {
        ...payload,
        cents: threadsToCents(cost),
        holdUntil: gift.holdUntil ? gift.holdUntil.toISOString() : null,
      });
    }

    // Notify the creator in-app (bell) + push. Self-gifting is rejected above.
    notifyGiftReceived(creator.userId, sender.displayName, data.giftType, cost).catch(() => {});

    logger.info(`Gift sent: ${senderId} → creator ${creator.id} (${surface}${stream ? ` stream ${stream.id}` : ''}), ${data.giftType} x${quantity} (${cost} threads, x${scoreMultiplier} score)`);
    res.json({
      success: true,
      balance: sender.threadBalance - cost,
      gift: {
        id: gift.id,
        giftType: gift.giftType,
        threads: gift.threads,
        quantity: gift.quantity,
        surface: gift.surface,
        scoreMultiplier: gift.scoreMultiplier,
        holdUntil: gift.holdUntil ? gift.holdUntil.toISOString() : null,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/threads/away — "while you were away" ────────────────────────
// Every off-live gift since the creator last looked. This is the surface that
// makes off-live gifting feel received instead of silently banked.
threadRouter.get('/away', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true, lastAwaySeenAt: true },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');

    // since = last time they looked → else the end of their last stream →
    // else a week. (A creator who never streamed still gets a window.)
    let since = creator.lastAwaySeenAt;
    if (!since) {
      const lastStream = await prisma.stream.findFirst({
        where: { creatorId: creator.id, endedAt: { not: null } },
        orderBy: { endedAt: 'desc' },
        select: { endedAt: true },
      });
      since = lastStream?.endedAt ?? null;
    }
    if (!since) since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const gifts = await prisma.gift.findMany({
      where: {
        creatorId: creator.id,
        surface: { not: 'live' },
        createdAt: { gte: since },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      },
    });

    const shown = await closedAsDeleted();

    // Reel captions give the "REEL · <caption>" context line.
    const reelIds = [...new Set(gifts.filter(g => g.surface === 'reel' && g.postId).map(g => g.postId!))];
    const reels = reelIds.length
      ? await prisma.reel.findMany({ where: { id: { in: reelIds } }, select: { id: true, caption: true } })
      : [];
    const reelMap = new Map(reels.map(r => [r.id, r.caption]));

    const totalThreads = gifts.reduce((sum, g) => sum + g.threads, 0);
    const { heldThreads, nextClearAt } = await heldThreadsFor(creator.id);

    res.json({
      since: since.toISOString(),
      totalThreads,
      totalCents: threadsToCents(totalThreads),
      giftCount: countGifts(gifts),
      fanCount: new Set(gifts.map(g => g.senderId)).size,
      heldThreads,
      nextClearAt,
      items: gifts.map((g) => {
        const caption = g.postId ? reelMap.get(g.postId) : null;
        const context =
          g.surface === 'reel'
            ? `REEL${caption ? ` \u00b7 ${caption.slice(0, 40)}` : ''}`
            : g.surface.toUpperCase();
        return {
          id: g.id,
          sender: shown(g.sender),
          giftType: g.giftType,
          threads: g.threads,
          quantity: g.quantity,
          cents: threadsToCents(g.threads),
          surface: g.surface,
          context,
          createdAt: g.createdAt,
          holdUntil: g.holdUntil,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/threads/received?streamId= — what one of the creator's own shows brought in ───
// A read and nothing else: it marks nothing seen. The creator comes from the token.
threadRouter.get('/received', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { streamId } = z.object({ streamId: z.string().min(1).max(64) }).parse(req.query);
    const creator = await prisma.creatorProfile.findUnique({ where: { userId: req.user!.userId }, select: { id: true } });
    if (!creator) throw new AppError(403, 'Creator profile required');
    const where = { creatorId: creator.id, streamId };
    const [gifts, counts] = await Promise.all([
      prisma.gift.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 300,
        select: { id: true, giftType: true, threads: true, quantity: true, poolId: true, createdAt: true, sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      }),
      giftCountsByStream(where),
    ]);
    // A club gift is one gift, however many people paid for it.
    const seen = new Set<string>();
    const shown = await closedAsDeleted();
    const items = gifts.filter((g) => !g.poolId || (!seen.has(g.poolId) && !!seen.add(g.poolId))).slice(0, 60)
      .map(({ poolId, ...g }) => (poolId ? { ...g, id: poolId, quantity: 1, sender: null, club: true } : { ...g, sender: shown(g.sender), club: false }));
    res.set('Cache-Control', 'private, no-store').json({ items, total: counts.get(streamId)?.count ?? 0 });
  } catch (err) {
    next(err);
  }
});

// POST /api/threads/away/seen — mark the away list read
threadRouter.post('/away/seen', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');
    const seenAt = new Date();
    await prisma.creatorProfile.update({
      where: { id: creator.id },
      data: { lastAwaySeenAt: seenAt },
    });
    res.json({ ok: true, seenAt: seenAt.toISOString() });
  } catch (err) {
    next(err);
  }
});

// GET /api/threads/history
threadRouter.get('/history', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { limit = '20' } = req.query;

    const [purchases, giftsGiven] = await Promise.all([
      prisma.threadPurchase.findMany({
        where: { userId: req.user!.userId },
        orderBy: { createdAt: 'desc' },
        take: Number(limit),
      }),
      prisma.gift.findMany({
        where: { senderId: req.user!.userId },
        orderBy: { createdAt: 'desc' },
        take: Number(limit),
        include: { stream: { select: { title: true } } },
      }),
    ]);

    res.json({ purchases, giftsGiven });
  } catch (err) {
    next(err);
  }
});

// POST /api/threads/request-payout — create a REAL payout request.
// Threads move into the request (escrow); nothing fakes a transfer. Settled
// by hand via Wise/Payoneer, marked PAID in /admin/payouts with a reference.
// totalEarnings is credited at PAID time, never here — the old code bumped
// it at request time, so "earned" and "paid out" could permanently disagree.
const payoutRequestSchema = z.object({
  method: z.enum(['wise', 'payoneer', 'bank']),
  handle: z.string().trim().min(3).max(200),
});

/** The creator and what they can take out now, or the reason nothing can be paid. */
async function readyForPayout(tx: Tx, userId: string) {
  const creator = await tx.creatorProfile.findUnique({
    where: { userId },
    include: { user: { select: { username: true } } },
  });
  // A token can outlive its account.
  if (!creator || creator.user?.username.startsWith('deleted_')) throw new AppError(403, 'Creator profile required');
  if (await isClosedNow(userId, tx)) throw accountClosed();

  const pending = await tx.payoutRequest.findFirst({
    where: { creatorId: creator.id, status: 'PENDING' },
  });
  if (pending) throw new AppError(409, 'You already have a payout on the way — it will be paid in the next batch.');

  // Gifts hold for LIVE_HOLD_DAYS / OFFLIVE_HOLD_DAYS before they leave the
  // building (anti-laundering). Held Threads stay on the balance and are
  // simply not withdrawable yet.
  const { heldThreads, nextClearAt } = await heldThreadsFor(creator.id, tx as any);
  const withdrawableThreads = Math.max(0, creator.threadBalance - heldThreads);
  const payoutUsd = withdrawableThreads / CREATOR_PAYOUT_RATE;
  if (payoutUsd < 10) {
    if (heldThreads > 0) {
      throw new AppError(
        400,
        `$${payoutUsd.toFixed(2)} is ready. ${heldThreads} Threads are still clearing.`,
      ).withCode('HELD', { heldThreads, nextClearAt, withdrawableThreads });
    }
    throw new AppError(400, `Minimum payout is $10.00. Your balance is $${payoutUsd.toFixed(2)}`);
  }
  return { creator, withdrawableThreads, payoutUsd };
}

threadRouter.post('/request-payout', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { method, handle } = payoutRequestSchema.parse(req.body ?? {});

    const result = await serializable(async (tx) => {
      const { creator, withdrawableThreads, payoutUsd } = await readyForPayout(tx, req.user!.userId);
      if (payoutIdCheckOn()) await assertIdChecked(creator.id, tx);

      const threadsToDeduct = withdrawableThreads;
      const amountCents = Math.round(payoutUsd * 100);

      const request = await tx.payoutRequest.create({
        data: {
          creatorId: creator.id, amountCents, threads: threadsToDeduct, method, handle,
          ...(await openPayoutReview(tx, creator.id)),
        },
      });

      await tx.creatorProfile.update({
        where: { id: creator.id },
        data: {
          threadBalance: { decrement: threadsToDeduct },
          payoutMethod: method,
          payoutHandle: handle,
        },
      });

      return { request, payoutUsd: payoutUsd.toFixed(2), threadsDeducted: threadsToDeduct };
    });

    // Alert the owner — payouts are settled by hand at this scale.
    sendModerationAlert('New payout request', [
      `Amount: $${result.payoutUsd}`,
      `Method: ${method} → ${handle}`,
      `Request: ${result.request.id}`,
      ...(result.request.needsReview ? ['Needs review first: some earnings came from refunded, disputed or test payments.'] : []),
      'Mark it paid in /admin/payouts once the transfer is sent.',
    ]).catch(() => {});

    res.json({
      success: true,
      status: 'PENDING',
      payoutUsd: result.payoutUsd,
      threadsDeducted: result.threadsDeducted,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/threads/payout-check — whether creators are asked for ID, for the Privacy page.
threadRouter.get('/payout-check', (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store').json({ on: payoutIdCheckOn() });
});

// Each of these asks Stripe, on the same account that takes card payments. The page asks every 8 seconds at most.
const idCheckLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as Request).user!.userId,
  message: { error: { message: 'That was a lot at once. Try again in a minute.' } },
});

// POST /api/threads/payout-check/start — a fresh link to Stripe's check, only when a payout could go out now.
threadRouter.post('/payout-check/start', authenticate, idCheckLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!payoutIdCheckOn()) throw new AppError(409, 'You don\'t need an ID check right now. Ask for your payout again.').withCode('ID_CHECK_OFF');
    const { creator } = await readyForPayout(prisma, req.user!.userId);
    res.set('Cache-Control', 'no-store').json(await startIdCheck(creator.id));
  } catch (err) {
    next(err);
  }
});

// POST /api/threads/payout-check/refresh — ask Stripe how the check went, in case its message never came.
threadRouter.post('/payout-check/refresh', authenticate, idCheckLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({ where: { userId: req.user!.userId }, select: { id: true } });
    if (!creator) throw new AppError(403, 'Creator profile required');
    res.set('Cache-Control', 'no-store').json({ idCheck: payoutIdCheckOn() ? await refreshIdCheck(creator.id) : null });
  } catch (err) {
    next(err);
  }
});

// GET /api/threads/payouts — the caller's payout history + saved method
threadRouter.get('/payouts', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const creator = await prisma.creatorProfile.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true, payoutMethod: true, payoutHandle: true, threadBalance: true },
    });
    if (!creator) throw new AppError(403, 'Creator profile required');
    const [requests, held, paid] = await Promise.all([
      prisma.payoutRequest.findMany({
        where: { creatorId: creator.id },
        orderBy: { createdAt: 'desc' },
        take: 24,
      }),
      heldThreadsFor(creator.id),
      prisma.payoutRequest.aggregate({
        where: { creatorId: creator.id, status: 'PAID' },
        _sum: { amountCents: true },
      }),
    ]);
    res.json({
      requests,
      // All of it, not only the requests listed above.
      paidOutCents: paid._sum.amountCents ?? 0,
      savedMethod: creator.payoutMethod,
      savedHandle: creator.payoutHandle,
      balance: creator.threadBalance,
      // Additive: gifts still clearing their hold. withdrawable is
      // what a payout request can actually take today.
      heldThreads: held.heldThreads,
      nextClearAt: held.nextClearAt,
      holdDays: Math.max(env.LIVE_HOLD_DAYS, OFFLIVE_HOLD_DAYS),
      withdrawable: Math.max(0, creator.threadBalance - held.heldThreads),
      payoutRate: CREATOR_PAYOUT_RATE,
      // Only while the check is on. An older app leaves it out.
      ...(payoutIdCheckOn() ? { idCheck: await idCheckView(creator.id) } : {}),
    });
  } catch (err) {
    next(err);
  }
});
