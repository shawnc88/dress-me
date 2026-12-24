import crypto from 'crypto';
import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { createNotification } from './notifications';
import { creatorNetCents } from '../utils/revenue';
import { AppError } from '../middleware/error';
import { plusLock, settleEntitlements } from './entitlements';
import { accountIsGone, creditCreatorEarning, lockKey, type Tx } from './paymentLedger';
import { sessionIsPaid, sessionPaymentKey } from './stripeShapes';
import { SUPPORT_EMAIL, mayGetGifts } from './ageCheck';
import { isClosed, isClosedNow } from './closedAccounts';
import { alertOwners } from './ownerAlerts';
import {
  PLUS_DROP_THREADS,
  grantPlusDrop,
  invalidatePlus,
  plusIsLive,
} from './plus';

// ─── Gifting Plus + sponsoring a seat ────────────────────────────────────
//
// Two rails, one shape: a single Stripe `mode: 'payment'` charge (or one
// Apple consumable) becomes a GRANT row, and the grant — never the payment —
// is what hands out an entitlement. That is the whole reason gifted Plus
// cannot be a Stripe subscription: there is no card to renew, and the 500-
// Thread monthly drop has to ride a clock we own (`PlusGrant.nextDropAt`)
// so a 12-month gift never exposes more than $2.38 of liability at a time.
//
// Money rules preserved: the drop is minted once per grant-month via
// `ThreadDrop @@unique([userId, periodKey])`; a sponsored seat credits the
// creator `creatorNetCents(gross, provider)` exactly once, the same helper
// and the same `creatorProfile.totalEarnings` field the renewal path writes.

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * DAY_MS;

/** Unclaimed gifts expire (and refund) after this long. */
export const PLUS_GIFT_EXPIRY_DAYS = 90;

/** Web prices, as the designer priced them (spec Part 3 §2.4). */
export const PLUS_GIFT_PRICE_CENTS: Record<number, number> = {
  1: 799,
  3: 2199,
  12: 7999,
};

/** Stripe one-time price lookup keys — the lazily-created price's identity. */
export const PLUS_GIFT_LOOKUP_KEYS: Record<number, string> = {
  1: 'bwm_plus_gift_1m',
  3: 'bwm_plus_gift_3m',
  12: 'bwm_plus_gift_12m',
};

export const PLUS_GIFT_PRODUCT_NAME = 'Be With Me Plus — Gift';

export const PLUS_GIFT_MONTHS = [1, 3, 12] as const;
export type PlusGiftMonths = (typeof PLUS_GIFT_MONTHS)[number];

/**
 * iOS consumables. Apple has no gift-subscription API, so gifting Plus on
 * iOS is a CONSUMABLE the server converts into a PlusGrant — never an
 * auto-renewing product, and never a link to the web (Guideline 3.1.1/3.1.3).
 */
export const APPLE_PLUS_GIFT_PRODUCT = 'bwm_plus_gift_1m';
export const APPLE_SEAT_GIFT_PRODUCT = 'bwm_gift_supporter_1m';

/** Duration discount ladder for a sponsored seat: 1 / 3 (−8%) / 12 (−17%). */
export const SEAT_MONTH_FACTORS: Record<number, number> = {
  1: 1,
  3: 0.92,
  12: 0.83,
};

/** tier price × months × the duration factor, rounded to whole cents. */
export function seatGiftPriceCents(tierPriceCents: number, months: number): number {
  const factor = SEAT_MONTH_FACTORS[months];
  if (!factor) throw new Error(`Unsupported seat gift duration: ${months}`);
  return Math.round(tierPriceCents * months * factor);
}

// ─── Claim codes ──────────────────────────────────────────────────────────

// No 0/O, 1/I/L, U/V confusions — a code gets read aloud and typed by hand.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTWXYZ23456789';
const CODE_LENGTH = 10;

export function generateClaimCode(): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return out;
}

/** A code nobody holds yet. The unique index is still the real guard. */
async function freshClaimCode(): Promise<string> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = generateClaimCode();
    const taken = await prisma.plusGrant.findUnique({ where: { claimCode: code }, select: { id: true } });
    if (!taken) return code;
  }
  // 29^10 keyspace — six collisions means something is very wrong, but a
  // suffix keeps the purchase from failing after the money moved.
  return `${generateClaimCode()}${crypto.randomInt(10, 99)}`;
}

// ─── Stripe prices for gifted Plus (one-time, created lazily) ────────────

let giftPriceMemo: Record<number, string> | null = null;

export async function ensurePlusGiftPrices(stripe: Stripe): Promise<Record<number, string>> {
  if (giftPriceMemo) return giftPriceMemo;

  const keys = Object.values(PLUS_GIFT_LOOKUP_KEYS);
  const found = await stripe.prices.list({ lookup_keys: keys, active: true, limit: 10 });

  const byMonths: Record<number, string> = {};
  for (const months of PLUS_GIFT_MONTHS) {
    const hit = found.data.find((p) => p.lookup_key === PLUS_GIFT_LOOKUP_KEYS[months]);
    if (hit) byMonths[months] = hit.id;
  }
  if (Object.keys(byMonths).length === PLUS_GIFT_MONTHS.length) {
    giftPriceMemo = byMonths;
    return byMonths;
  }

  // Keep all three prices on ONE product, reusing whatever an existing price
  // already points at (nothing is pre-created in the dashboard).
  let productId: string | undefined;
  const anyPrice = found.data[0];
  if (anyPrice) {
    productId = typeof anyPrice.product === 'string' ? anyPrice.product : anyPrice.product?.id;
  }
  if (!productId) {
    try {
      const search = await stripe.products.search({
        query: `metadata['bwm_product']:'plus_gift'`,
        limit: 1,
      });
      productId = search.data[0]?.id;
    } catch {
      // products.search is unavailable on some accounts — fall through
    }
  }
  if (!productId) {
    const product = await stripe.products.create({
      name: PLUS_GIFT_PRODUCT_NAME,
      description: 'A gift of Be With Me Plus — Threads drop, Halo, the gold badge.',
      metadata: { bwm_product: 'plus_gift' },
    });
    productId = product.id;
  }

  for (const months of PLUS_GIFT_MONTHS) {
    if (byMonths[months]) continue;
    const price = await stripe.prices.create({
      product: productId,
      unit_amount: PLUS_GIFT_PRICE_CENTS[months],
      currency: 'usd',
      lookup_key: PLUS_GIFT_LOOKUP_KEYS[months],
      metadata: { months: String(months) },
    });
    byMonths[months] = price.id;
  }

  giftPriceMemo = byMonths;
  logger.info(`Plus gift prices ready: ${JSON.stringify(byMonths)}`);
  return byMonths;
}

// ─── The gift DM ─────────────────────────────────────────────────────────
//
// Mirrors routes/messages.ts POST /send exactly (find-or-create the
// conversation and write the message in ONE transaction so an empty
// conversation row can never be orphaned). It lives here rather than being
// imported from the route module because the DM logic in this codebase is
// inline in that route, not a service.

export async function sendGiftDirectMessage(
  senderId: string,
  recipientId: string,
  content: string,
): Promise<string | null> {
  if (!senderId || !recipientId || senderId === recipientId) return null;
  try {
    const [id1, id2] = [senderId, recipientId].sort();
    const { conv } = await prisma.$transaction(async (tx) => {
      const existing = await tx.conversation.findUnique({
        where: { user1Id_user2Id: { user1Id: id1, user2Id: id2 } },
      });
      const conv = existing
        ? await tx.conversation.update({
            where: { id: existing.id },
            data: { lastMessage: content, lastAt: new Date() },
          })
        : await tx.conversation.create({
            data: { user1Id: id1, user2Id: id2, lastMessage: content, lastAt: new Date() },
          });
      await tx.directMessage.create({
        data: { conversationId: conv.id, senderId, content },
      });
      return { conv };
    });
    return conv.id;
  } catch (err: any) {
    logger.warn(`Gift DM failed (${senderId} → ${recipientId}): ${err?.message || err}`);
    return null;
  }
}

function clientUrl(): string {
  return env.CLIENT_URL || 'https://bewithme.live';
}

// ─── Creating a PlusGrant ────────────────────────────────────────────────

export interface CreatePlusGrantInput {
  granterId: string;
  recipientUserId?: string | null;
  months: number;
  message?: string | null;
  hideGranter?: boolean;
  provider: 'STRIPE' | 'APPLE_IAP';
  /** Stripe Checkout session id, or `apple_<transactionId>`. The idempotency key. */
  paymentRef?: string | null;
  /** What a refund is matched on. Defaults to paymentRef, which is already the key for Apple. */
  paymentKey?: string | null;
  amountCents?: number;
  /** Apple: 'Production' | 'Sandbox'. */
  environment?: string;
}

/** A payment buys one gift for one buyer; anyone else presenting it gets nothing. */
function assertSameBuyer(existing: { granterId: string }, granterId: string) {
  if (existing.granterId !== granterId) {
    throw new AppError(409, 'This purchase was already used on another account.')
      .withCode('PAYMENT_ALREADY_USED');
  }
}

/** Store the gift, applying a refund that was reported before it existed. */
async function settleNewGrant(tx: Tx, paymentKey: string | null, amountCents?: number) {
  if (paymentKey) await settleEntitlements(tx, paymentKey, amountCents ?? 0);
}

export async function createPlusGrant(input: CreatePlusGrantInput) {
  // Idempotency first: the same Checkout session (or Apple transaction) must
  // never mint two gifts, and both Stripe endpoints may deliver the event.
  if (input.paymentRef) {
    const existing = await prisma.plusGrant.findUnique({
      where: { stripeSessionId: input.paymentRef },
    });
    if (existing) {
      assertSameBuyer(existing, input.granterId);
      logger.info(`PlusGrant already created for ${input.paymentRef} — no-op`);
      return existing;
    }
  }

  const months = input.months;
  const paymentKey = input.paymentKey ?? input.paymentRef ?? null;
  const expiresAt = new Date(Date.now() + PLUS_GIFT_EXPIRY_DAYS * DAY_MS);

  let grant;
  try {
    const claimCode = await freshClaimCode();
    grant = await prisma.$transaction(async (tx) => {
      if (paymentKey) await lockKey(tx, `payment:${paymentKey}`);
      const created = await tx.plusGrant.create({
        data: {
          granterId: input.granterId,
          recipientUserId: input.recipientUserId || null,
          claimCode,
          months,
          monthsRemaining: months,
          provider: input.provider,
          status: 'PENDING',
          message: input.message || null,
          hideGranter: !!input.hideGranter,
          stripeSessionId: input.paymentRef || null,
          paymentKey,
          amountCents: input.amountCents,
          environment: input.environment,
          expiresAt,
        },
      });
      await settleNewGrant(tx, paymentKey, input.amountCents);
      return tx.plusGrant.findUniqueOrThrow({ where: { id: created.id } });
    });
  } catch (err: any) {
    if (err?.code === 'P2002' && input.paymentRef) {
      const existing = await prisma.plusGrant.findUnique({
        where: { stripeSessionId: input.paymentRef },
      });
      if (existing) {
        assertSameBuyer(existing, input.granterId);
        return existing;
      }
    }
    throw err;
  }

  logger.info(
    `PlusGrant created: ${grant.id} (${months}mo, ${input.provider}) granter=${input.granterId} recipient=${input.recipientUserId || 'link'}`,
  );

  // Hand it over. With no recipient (the iOS consumable rail) the buyer
  // shares the code themselves, so there is nobody to notify.
  if (grant.recipientUserId && grant.status === 'PENDING') {
    const granter = await prisma.user
      .findUnique({ where: { id: grant.granterId }, select: { displayName: true, username: true } })
      .catch(() => null);
    const who = grant.hideGranter ? 'Someone' : granter?.displayName || granter?.username || 'Someone';
    const link = `/claim/${grant.claimCode}`;
    const text = `🎁 ${who} gifted you ${months} month${months === 1 ? '' : 's'} of Plus — tap to unwrap: ${link}`;

    await sendGiftDirectMessage(grant.granterId, grant.recipientUserId, text);

    await createNotification({
      userId: grant.recipientUserId,
      type: 'PLUS_GIFT',
      title: `${who} sent you a gift 🎁`,
      body: `${months} month${months === 1 ? '' : 's'} of Be With Me Plus. Tap to unwrap.`,
      data: {
        kind: 'plus_gift',
        claimCode: grant.claimCode,
        months,
        url: link,
        granterName: grant.hideGranter ? null : who,
      },
    }).catch(() => {});
  }

  return grant;
}

// ─── Claiming ────────────────────────────────────────────────────────────

export interface ClaimResult {
  plus: true;
  until: string;
  months: number;
  dropThreads: number;
  dropGranted: boolean;
  extended: boolean;
}

/** Thrown with a machine code the route turns into an AppError. */
export class GrantError extends Error {
  constructor(public statusCode: number, message: string, public code: string) {
    super(message);
  }
}

/** The payment argument for a gift's drops; gifts from before payment keys have none. */
function grantPayment(grant: { paymentKey?: string | null; amountCents?: number | null; environment?: string | null }) {
  return grant.paymentKey
    ? ([{ key: grant.paymentKey, totalCents: grant.amountCents ?? 0, environment: grant.environment }] as const)
    : ([] as const);
}

export async function claimPlusGrant(claimCode: string, userId: string): Promise<ClaimResult> {
  const grant = await prisma.plusGrant.findUnique({ where: { claimCode } });
  if (!grant) throw new GrantError(404, 'That gift code doesn’t exist.', 'GRANT_NOT_FOUND');

  if (grant.status === 'CLAIMED') {
    throw new GrantError(409, 'This gift has already been unwrapped.', 'ALREADY_CLAIMED');
  }
  if (grant.status === 'REFUNDED' || grant.status === 'EXPIRED') {
    throw new GrantError(409, 'This gift expired and was refunded.', 'GRANT_EXPIRED');
  }
  if (grant.expiresAt.getTime() <= Date.now()) {
    throw new GrantError(409, 'This gift expired and is being refunded.', 'GRANT_EXPIRED');
  }
  // A targeted gift is only claimable by its target. An untargeted one (the
  // iOS rail) is claimable by whoever holds the code.
  if (grant.recipientUserId && grant.recipientUserId !== userId) {
    throw new GrantError(403, 'This gift was sent to someone else.', 'NOT_YOUR_GIFT');
  }
  // It stays unopened: someone else can use the code, or it is refunded when it runs out.
  if (!(await mayGetGifts(userId))) {
    throw new GrantError(403, 'This gift can’t be opened on this account.', 'CANNOT_CLAIM');
  }

  const now = new Date();
  const { until, alreadyPlus } = await prisma.$transaction(async (tx) => {
    // Payment before Plus, the same order a refund takes them in.
    if (grant.paymentKey) await lockKey(tx, `payment:${grant.paymentKey}`);
    await lockKey(tx, plusLock(userId));

    // The conditional write, not the read above, is what lets one tap win: a
    // second claim, a refund or the expiry sweep leaves nothing to match.
    const { count } = await tx.plusGrant.updateMany({
      where: { id: grant.id, status: 'PENDING', expiresAt: { gt: now } },
      data: {
        status: 'CLAIMED',
        claimedAt: now,
        // Remember WHO claimed it: the drop clock credits this balance every
        // 30 days, and an untargeted gift has no recipient until now.
        recipientUserId: grant.recipientUserId || userId,
        monthsRemaining: Math.max(0, grant.months - 1),
        nextDropAt: grant.months > 1 ? new Date(now.getTime() + MONTH_MS) : null,
      },
    });
    if (count === 0) {
      throw new GrantError(409, 'This gift has already been unwrapped or refunded.', 'ALREADY_CLAIMED');
    }

    const existing = await tx.subscription.findUnique({ where: { userId } });

    // An existing live Plus EXTENDS — it never resets. Stacking months onto
    // periodEnd is what the spec promises ("Your Plus now runs to May 13").
    const alreadyPlus = plusIsLive(existing as any, now);
    const base =
      alreadyPlus && existing?.currentPeriodEnd && existing.currentPeriodEnd.getTime() > now.getTime()
        ? existing.currentPeriodEnd
        : now;
    const until = new Date(base.getTime() + grant.months * MONTH_MS);

    const subData = {
      tier: 'PLUS' as const,
      status: 'ACTIVE' as const,
      currentPeriodEnd: until,
      // A grant does not auto-renew; saying so keeps "ends on" honest and stops
      // the Stripe/Apple cancel paths being offered for a gifted month.
      cancelAtPeriodEnd: true,
      billingInterval: null,
      source: 'GIFT',
      grantedById: grant.granterId,
      revokedAt: null,
    };

    if (existing) {
      await tx.subscription.update({
        where: { userId },
        data: {
          ...subData,
          // Keep a self-serve provider's ids intact: a gift stacked on top of
          // a paid month must not orphan the Stripe/Apple subscription.
          ...(existing.provider ? {} : { provider: 'GRANT' }),
        },
      });
    } else {
      await tx.subscription.create({
        data: { userId, ...subData, provider: 'GRANT' },
      });
    }
    return { until, alreadyPlus };
  });

  invalidatePlus(userId);

  // The first drop lands immediately — the unwrap screen promises "500
  // Threads landed". Idempotent on (userId, periodKey).
  const drop = await grantPlusDrop(
    userId,
    `grant:${grant.claimCode}:1`,
    'plus_grant',
    ...grantPayment(grant),
  ).catch(async (err) => {
    logger.error(`Plus grant first drop failed (${grant.id}): ${err?.message || err}`);
    // The code is spent, so hand month one to the daily sweep instead.
    await prisma.plusGrant
      .updateMany({
        where: { id: grant.id, status: 'CLAIMED' },
        data: { monthsRemaining: grant.months, nextDropAt: now },
      })
      .catch(() => {});
    return { granted: false, duplicate: false, threads: 0, balance: 0 };
  });

  // "Jonah opened your gift" — the gifter's payoff moment.
  const claimer = await prisma.user
    .findUnique({ where: { id: userId }, select: { displayName: true, username: true } })
    .catch(() => null);
  createNotification({
    userId: grant.granterId,
    type: 'PLUS_GIFT_CLAIMED',
    title: `${claimer?.displayName || claimer?.username || 'They'} opened your gift`,
    body: `Plus is on for ${grant.months} month${grant.months === 1 ? '' : 's'}.`,
    data: { kind: 'plus_gift_claimed', claimCode: grant.claimCode, months: grant.months },
  }).catch(() => {});

  logger.info(
    `PlusGrant claimed: ${grant.id} by ${userId} (${grant.months}mo, until ${until.toISOString()}, extended=${alreadyPlus})`,
  );

  return {
    plus: true,
    until: until.toISOString(),
    months: grant.months,
    dropThreads: PLUS_DROP_THREADS,
    dropGranted: drop.granted,
    extended: alreadyPlus,
  };
}

/** The unwrap preview — never leaks the price or who else was gifted. */
export async function getGrantPreview(claimCode: string, viewerId: string) {
  const grant = await prisma.plusGrant.findUnique({ where: { claimCode } });
  if (!grant) throw new GrantError(404, 'That gift code doesn’t exist.', 'GRANT_NOT_FOUND');

  let granter: { displayName: string; avatarUrl: string | null } | null = null;
  if (!grant.hideGranter && !(await isClosed(grant.granterId))) {
    const row = await prisma.user.findUnique({
      where: { id: grant.granterId },
      select: { displayName: true, avatarUrl: true },
    });
    granter = row ? { displayName: row.displayName, avatarUrl: row.avatarUrl } : null;
  }

  return {
    months: grant.months,
    message: grant.message,
    granter,
    status: grant.status,
    expiresAt: grant.expiresAt.toISOString(),
    forYou: !grant.recipientUserId || grant.recipientUserId === viewerId,
  };
}

// ─── Creating a FanSubGrant (sponsor a seat) ─────────────────────────────

export interface CreateFanSubGrantInput {
  granterId: string;
  recipientUserId: string;
  creatorId: string;
  tierName: 'SUPPORTER' | 'VIP' | 'INNER_CIRCLE';
  months: number;
  grossCents: number;
  provider: 'STRIPE' | 'APPLE_IAP';
  paymentRef?: string | null;
  /** What a refund is matched on. Defaults to paymentRef. */
  paymentKey?: string | null;
}

export async function createFanSubGrant(input: CreateFanSubGrantInput) {
  if (input.paymentRef) {
    const existing = await prisma.fanSubGrant.findUnique({
      where: { stripeSessionId: input.paymentRef },
    });
    if (existing) {
      assertSameBuyer(existing, input.granterId);
      logger.info(`FanSubGrant already created for ${input.paymentRef} — no-op`);
      return existing;
    }
  }

  // Stack, never overwrite: if the recipient already holds a live seat (paid
  // or gifted) for this creator, the gift starts when that one runs out — the
  // spec's "starts Dec 1" card. No new column needed; the entitlement read
  // takes the highest live tier.
  const now = new Date();
  const [paidSub, liveGrant] = await Promise.all([
    prisma.fanSubscription
      .findUnique({
        where: { userId_creatorId: { userId: input.recipientUserId, creatorId: input.creatorId } },
        select: { status: true, currentPeriodEnd: true },
      })
      .catch(() => null),
    prisma.fanSubGrant
      .findFirst({
        where: {
          recipientUserId: input.recipientUserId,
          creatorId: input.creatorId,
          status: 'ACTIVE',
          currentPeriodEnd: { gt: now },
        },
        orderBy: { currentPeriodEnd: 'desc' },
        select: { currentPeriodEnd: true },
      })
      .catch(() => null),
  ]);
  let startFrom = now;
  if (paidSub?.status === 'ACTIVE' && paidSub.currentPeriodEnd && paidSub.currentPeriodEnd > startFrom) {
    startFrom = paidSub.currentPeriodEnd;
  }
  if (liveGrant?.currentPeriodEnd && liveGrant.currentPeriodEnd > startFrom) {
    startFrom = liveGrant.currentPeriodEnd;
  }
  const currentPeriodEnd = new Date(startFrom.getTime() + input.months * MONTH_MS);
  // The honest ledger: ONE credit at purchase, using the same helper and the
  // same field the renewal path writes (fanSubscriptions invoice.paid). A
  // gifted seat is paid up front, so splitting the credit by month would
  // claim money that already landed had not.
  const creatorNet = creatorNetCents(input.grossCents, input.provider);
  const paymentKey = input.paymentKey ?? input.paymentRef ?? null;

  let grant;
  try {
    grant = await prisma.$transaction(async (tx) => {
      if (paymentKey) await lockKey(tx, `payment:${paymentKey}`);
      const created = await tx.fanSubGrant.create({
        data: {
          granterId: input.granterId,
          recipientUserId: input.recipientUserId,
          creatorId: input.creatorId,
          tierName: input.tierName,
          months: input.months,
          monthsRemaining: input.months,
          currentPeriodEnd,
          status: 'ACTIVE',
          stripeSessionId: input.paymentRef || null,
          paymentKey,
          amountCents: input.grossCents,
        },
      });
      await creditCreatorEarning(tx, {
        sourceKey: `seat_${input.paymentRef ?? created.id}`,
        creatorId: input.creatorId,
        userId: input.granterId,
        provider: input.provider,
        kind: 'seat_gift',
        amountCents: creatorNet,
        paymentKey,
      });
      await settleNewGrant(tx, paymentKey, input.grossCents);
      return tx.fanSubGrant.findUniqueOrThrow({ where: { id: created.id } });
    });
  } catch (err: any) {
    if (err?.code === 'P2002' && input.paymentRef) {
      const existing = await prisma.fanSubGrant.findUnique({
        where: { stripeSessionId: input.paymentRef },
      });
      if (existing) {
        assertSameBuyer(existing, input.granterId);
        return existing;
      }
    }
    throw err;
  }
  if (grant.status === 'REFUNDED') return grant;

  logger.info(
    `FanSubGrant created: ${grant.id} ${input.tierName} ${input.months}mo creator=${input.creatorId} recipient=${input.recipientUserId} creatorNet=${creatorNet}`,
  );

  const [granter, creator] = await Promise.all([
    prisma.user
      .findUnique({ where: { id: input.granterId }, select: { displayName: true, username: true } })
      .catch(() => null),
    prisma.creatorProfile
      .findUnique({
        where: { id: input.creatorId },
        select: { userId: true, user: { select: { displayName: true, username: true } } },
      })
      .catch(() => null),
  ]);
  const who = (!(await isClosed(input.granterId)) && (granter?.displayName || granter?.username)) || 'Someone';
  const creatorName = creator?.user?.displayName || creator?.user?.username || 'a creator';
  const tierLabel = input.tierName === 'INNER_CIRCLE' ? 'Inner Circle' : input.tierName === 'VIP' ? 'VIP' : 'Supporter';

  await sendGiftDirectMessage(
    input.granterId,
    input.recipientUserId,
    `🎁 ${who} sponsored your seat — ${tierLabel} with ${creatorName} for ${input.months} month${input.months === 1 ? '' : 's'}. It’s already on.`,
  );

  createNotification({
    userId: input.recipientUserId,
    type: 'SEAT_GIFT',
    title: `${who} sponsored your seat 🎁`,
    body: `${tierLabel} with ${creatorName}, ${input.months} month${input.months === 1 ? '' : 's'}. Already on.`,
    data: {
      kind: 'seat_gift',
      creatorId: input.creatorId,
      tierName: input.tierName,
      months: input.months,
      until: currentPeriodEnd.toISOString(),
    },
  }).catch(() => {});

  if (creator?.userId) {
    createNotification({
      userId: creator.userId,
      type: 'SEAT_GIFT_RECEIVED',
      title: 'Someone sponsored a seat',
      body: `${who} gifted a ${tierLabel} membership to a fan.`,
      data: { kind: 'seat_gift_received', tierName: input.tierName, months: input.months },
    }).catch(() => {});
  }

  return grant;
}

// ─── Stripe webhook branch ───────────────────────────────────────────────
//
// Rides the EXISTING signed endpoints (routes/threads.ts /webhook and
// routes/fanSubscriptions.ts /webhook/stripe), right next to the Plus branch,
// so there is still one WebhookEventLog guard per provider and a
// single-endpoint Stripe config keeps working.

/**
 * The payment page was opened before someone here said they are under 18. That
 * is refused before any charge elsewhere; this late, the gift is not delivered.
 * For a closed account the money stays where it is and an owner decides. For
 * staff, whose accounts never close, it goes straight back.
 */
async function notDelivered(stripe: Stripe | null, session: Stripe.Checkout.Session, granterId: string, receivers: string[]): Promise<boolean> {
  if ((await Promise.all(receivers.map((id) => mayGetGifts(id)))).every(Boolean)) return false;
  const where = { stripeSessionId: session.id };
  // Delivered before the answer: a repeated event must not undo it.
  if ((await prisma.plusGrant.count({ where })) + (await prisma.fanSubGrant.count({ where })) > 0) return false;
  for (const id of receivers) if (await isClosedNow(id, prisma)) { await holdForOwner(session, granterId, id); return true; }
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  if (!stripe || !paymentIntent) {
    throw new AppError(410, `gift session ${session.id} is paid but can't be delivered: refund it in Stripe`);
  }
  await stripe.refunds.create({ payment_intent: paymentIntent }, { idempotencyKey: `gift_undeliverable_${session.id}` });
  logger.info(`Gift session ${session.id} refunded: it can't be delivered`);
  await createNotification({
    userId: granterId,
    type: 'PLUS_GIFT_EXPIRED',
    title: 'Your gift was refunded',
    body: 'We couldn’t deliver it, so the money is on its way back to you.',
  }).catch(() => {});
  return true;
}

/** Nothing is refunded by itself because an account closed. The owners are told what was paid, and by whom. */
async function holdForOwner(session: Stripe.Checkout.Session, granterId: string, closedId: string): Promise<void> {
  const [closed, buyer] = await Promise.all(
    [closedId, granterId].map((id) => prisma.user.findUnique({ where: { id }, select: { username: true } })),
  );
  const path = `/admin/users?search=${encodeURIComponent(closed?.username ?? '')}&gift=${session.id}`;
  const told = () => prisma.notification.count({ where: { type: 'owner_gift_held', data: { path: ['url'], equals: path } } });
  if (await told()) return;
  await alertOwners({
    type: 'owner_gift_held',
    title: 'A paid gift is waiting for you',
    body: `@${buyer?.username ?? 'deleted_user'} paid $${((session.amount_total ?? 0) / 100).toFixed(2)} for a gift that can't be delivered, because the account of @${closed?.username} is closed. `
      + `Nothing was refunded. To give the money back, find payment ${session.id} in Stripe and refund it there.`,
    path,
    action: 'Open Users',
    aboutUserId: closedId,
  });
  // The alert is the only record of it here, so without one Stripe has to send this again.
  if (!(await told())) throw new AppError(503, `gift session ${session.id} is paid and held, but no owner could be told`);
  logger.info(`Gift session ${session.id} held for an owner: it can't be delivered`);
  await createNotification({
    userId: granterId,
    type: 'PLUS_GIFT_EXPIRED',
    title: "Your gift wasn't delivered",
    body: `We couldn't deliver it. Our team has been told about your payment. Questions? Write to ${SUPPORT_EMAIL}.`,
  }).catch(() => {});
}

/** @returns true when the event WAS a gift event (caller stops). */
export async function handleGiftStripeEvent(event: Stripe.Event, stripe: Stripe | null = null): Promise<boolean> {
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') {
    return false;
  }
  const session = event.data.object as Stripe.Checkout.Session;
  const kind = session.metadata?.kind;
  if (kind !== 'plus_gift' && kind !== 'seat_gift') return false;

  // Delayed payment methods complete first and pay later.
  if (!sessionIsPaid(session)) return true;

  const meta = session.metadata || {};

  if (kind === 'plus_gift') {
    const granterId = meta.granterId;
    const months = Number(meta.months);
    if (!granterId || !PLUS_GIFT_PRICE_CENTS[months]) {
      logger.error(`plus_gift session ${session.id} has bad metadata — dropping`);
      return true;
    }
    // With nobody left to receive it, it stays unclaimed and the sweep refunds it.
    if (meta.recipientUserId && (await notDelivered(stripe, session, granterId, [meta.recipientUserId]))) return true;
    const recipientGone = !!meta.recipientUserId && (await accountIsGone(prisma, meta.recipientUserId));
    if (recipientGone) logger.error(`plus_gift session ${session.id}: recipient no longer exists`);
    await createPlusGrant({
      granterId,
      recipientUserId: recipientGone ? null : meta.recipientUserId || null,
      months,
      message: meta.message || null,
      hideGranter: meta.hideGranter === 'true',
      provider: 'STRIPE',
      paymentRef: session.id,
      paymentKey: sessionPaymentKey(session),
      amountCents: session.amount_total ?? undefined,
    });
    return true;
  }

  // seat_gift
  const { granterId, recipientUserId, creatorId, tierName } = meta;
  const months = Number(meta.months);
  if (!granterId || !recipientUserId || !creatorId || !tierName || !SEAT_MONTH_FACTORS[months]) {
    logger.error(`seat_gift session ${session.id} has bad metadata — dropping`);
    return true;
  }
  const creator = await prisma.creatorProfile.findUnique({ where: { id: creatorId }, select: { userId: true } });
  if (!creator || (await accountIsGone(prisma, creator.userId)) || (await accountIsGone(prisma, recipientUserId))) {
    // Nothing to retry for: the webhook logs this and acknowledges the event.
    throw new AppError(410, `seat_gift session ${session.id} is paid but its creator or recipient is gone: refund it in Stripe`);
  }
  if (await notDelivered(stripe, session, granterId, [creator.userId, recipientUserId])) return true;
  await createFanSubGrant({
    granterId,
    recipientUserId,
    creatorId,
    tierName: tierName as 'SUPPORTER' | 'VIP' | 'INNER_CIRCLE',
    months,
    // What actually landed, not what we asked for.
    grossCents: session.amount_total ?? (Number(meta.priceCents) || 0),
    provider: 'STRIPE',
    paymentRef: session.id,
    paymentKey: sessionPaymentKey(session),
  });
  return true;
}

// ─── The daily sweep ─────────────────────────────────────────────────────
//
// Four jobs, all of them things a webhook cannot do:
//   (a) the 2nd..Nth monthly drop of a claimed multi-month gift
//   (b) the monthly drop of a YEARLY paid member (Stripe/Apple invoice once a
//       year, but the perk is 500 Threads a MONTH)
//   (c) expire + refund gifts nobody unwrapped inside 90 days
//   (d) retire a gifted Plus whose months ran out
//
// Everything here is idempotent: (a)/(b) through ThreadDrop's unique key,
// (c) through the status transition, (d) through the status filter.

export interface SweepResult {
  grantDrops: number;
  yearlyDrops: number;
  expired: number;
  refunded: number;
  retired: number;
}

function monthKey(now: Date): string {
  return now.toISOString().slice(0, 7); // YYYY-MM
}

export async function runPlusGrantSweep(stripe: Stripe | null = null): Promise<SweepResult> {
  const now = new Date();
  const result: SweepResult = { grantDrops: 0, yearlyDrops: 0, expired: 0, refunded: 0, retired: 0 };

  // ── (a) next drop on a claimed multi-month gift ──
  try {
    const due = await prisma.plusGrant.findMany({
      where: {
        status: 'CLAIMED',
        monthsRemaining: { gt: 0 },
        nextDropAt: { lte: now, not: null },
        recipientUserId: { not: null },
      },
      take: 500,
    });
    for (const grant of due) {
      // Drop #N where N = how many months have already been handed out + 1.
      const index = grant.months - grant.monthsRemaining + 1;
      const drop = await grantPlusDrop(
        grant.recipientUserId!,
        `grant:${grant.claimCode}:${index}`,
        'plus_grant',
        ...grantPayment(grant),
      ).catch((err) => {
        logger.error(`Grant drop failed (${grant.id}): ${err?.message || err}`);
        return null;
      });
      if (!drop) continue;
      if (drop.granted) result.grantDrops++;

      const remaining = Math.max(0, grant.monthsRemaining - 1);
      await prisma.plusGrant.updateMany({
        where: { id: grant.id, monthsRemaining: grant.monthsRemaining },
        data: {
          monthsRemaining: remaining,
          // Advance from the SCHEDULED time, not from now, so a late sweep
          // never drifts the clock later and later.
          nextDropAt: remaining > 0 ? new Date(grant.nextDropAt!.getTime() + MONTH_MS) : null,
        },
      });
    }
  } catch (err: any) {
    logger.error(`Grant drop sweep failed: ${err?.message || err}`);
  }

  // ── (b) yearly members get a MONTHLY drop ──
  // Stripe/Apple only invoice once a year, so the invoice-driven drop fires
  // once per year. The perk is monthly, so the clock lives here.
  try {
    const cutoff = new Date(now.getTime() - 30 * DAY_MS);
    const yearly = await prisma.subscription.findMany({
      where: {
        tier: 'PLUS',
        status: 'ACTIVE',
        billingInterval: 'year',
        provider: { in: ['STRIPE', 'APPLE_IAP'] },
        OR: [{ lastDropAt: null }, { lastDropAt: { lte: cutoff } }],
      },
      select: { userId: true, provider: true, currentPeriodEnd: true, lastPaymentKey: true, environment: true },
      take: 500,
    });
    for (const sub of yearly) {
      // Never pay a member whose year already lapsed.
      if (sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() < now.getTime()) continue;
      const key = `yearly:${(sub.provider || 'stripe').toLowerCase()}:${monthKey(now)}`;
      // No total here: a partial refund of the year is applied by its own event.
      const drop = await grantPlusDrop(
        sub.userId,
        key,
        'plus_yearly_monthly',
        sub.lastPaymentKey ? { key: sub.lastPaymentKey, environment: sub.environment } : undefined,
      ).catch((err) => {
        logger.error(`Yearly drop failed (${sub.userId}): ${err?.message || err}`);
        return null;
      });
      if (drop?.granted) result.yearlyDrops++;
    }
  } catch (err: any) {
    logger.error(`Yearly drop sweep failed: ${err?.message || err}`);
  }

  // ── (c) expire + refund unclaimed gifts ──
  try {
    const stale = await prisma.plusGrant.findMany({
      where: { status: 'PENDING', expiresAt: { lte: now } },
      take: 200,
    });
    for (const grant of stale) {
      // Take it off the table before refunding, so nobody unwraps it meanwhile.
      const { count } = await prisma.plusGrant.updateMany({
        where: { id: grant.id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      if (count === 0) continue;
      let refunded = false;
      if (stripe && grant.stripeSessionId && !grant.stripeSessionId.startsWith('apple_')) {
        try {
          const session = await stripe.checkout.sessions.retrieve(grant.stripeSessionId);
          const paymentIntent =
            typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
          if (paymentIntent) {
            await stripe.refunds.create(
              { payment_intent: paymentIntent },
              { idempotencyKey: `plus_gift_expired_${grant.id}` },
            );
            refunded = true;
            logger.info(`PlusGrant ${grant.id} refunded (unclaimed after ${PLUS_GIFT_EXPIRY_DAYS}d)`);
          }
        } catch (err: any) {
          logger.error(`PlusGrant refund failed (${grant.id}): ${err?.message || err}`);
        }
      }

      if (refunded) {
        await prisma.plusGrant.update({ where: { id: grant.id }, data: { status: 'REFUNDED' } });
      }
      if (refunded) result.refunded++;
      else result.expired++;

      createNotification({
        userId: grant.granterId,
        type: 'PLUS_GIFT_EXPIRED',
        title: refunded ? 'Your gift was refunded' : 'Your gift expired',
        body: refunded
          ? `Nobody unwrapped it in ${PLUS_GIFT_EXPIRY_DAYS} days, so the money is on its way back to you.`
          : `Nobody unwrapped it in ${PLUS_GIFT_EXPIRY_DAYS} days. Reply here and we’ll sort it out.`,
        data: { kind: 'plus_gift_expired', claimCode: grant.claimCode, refunded },
      }).catch(() => {});
    }
  } catch (err: any) {
    logger.error(`Grant expiry sweep failed: ${err?.message || err}`);
  }

  // ── (d) retire a gifted Plus whose months ran out ──
  // Gifted Plus has no renewal webhook to cancel it, so the clock is ours.
  try {
    const lapsed = await prisma.subscription.findMany({
      where: {
        tier: 'PLUS',
        source: 'GIFT',
        status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
        currentPeriodEnd: { lt: now },
      },
      select: { userId: true },
      take: 500,
    });
    for (const sub of lapsed) {
      await prisma.subscription.update({
        where: { userId: sub.userId },
        data: { status: 'CANCELED' },
      });
      invalidatePlus(sub.userId);
      result.retired++;
    }
  } catch (err: any) {
    logger.error(`Gifted Plus retirement sweep failed: ${err?.message || err}`);
  }

  // Also retire gifted SEATS whose period ran out, for the same reason.
  try {
    const { count } = await prisma.fanSubGrant.updateMany({
      where: { status: 'ACTIVE', currentPeriodEnd: { lt: now } },
      data: { status: 'EXPIRED' },
    });
    if (count) logger.info(`Expired ${count} gifted seat${count === 1 ? '' : 's'}`);
  } catch (err: any) {
    logger.error(`Seat grant expiry sweep failed: ${err?.message || err}`);
  }

  const touched =
    result.grantDrops + result.yearlyDrops + result.expired + result.refunded + result.retired;
  if (touched > 0) logger.info(`Plus grant sweep: ${JSON.stringify(result)}`);
  return result;
}

/** Boot + every 24 h. Called from index.ts next to the 5-minute sweeps. */
export function startPlusGrantSweepJob(stripe: Stripe | null = null) {
  const run = () =>
    runPlusGrantSweep(stripe).catch((err) =>
      logger.error(`Plus grant sweep crashed: ${err?.message || err}`),
    );
  // A missed drop or an unrefunded gift is money, so run at boot too — Render
  // restarts the process more often than once a day.
  setTimeout(run, 20_000);
  setInterval(run, DAY_MS);
}

export { DAY_MS, MONTH_MS };
