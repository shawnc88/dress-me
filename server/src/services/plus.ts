import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import type { Prisma } from '@prisma/client';
import { createNotification } from './notifications';
import type { VerifiedAppleTransaction } from './appleIap';
import { plusLock, settleEntitlements } from './entitlements';
import { applePaymentKey, buyerLock, lockKey, type PaymentProvider, type Tx } from './paymentLedger';
import {
  invoicePaymentKey,
  invoicePeriod,
  invoiceSubscriptionId,
  invoiceSubscriptionMetadata,
  sessionIsPaid,
  stripeId,
  subscriptionPeriodEnd,
} from './stripeShapes';
import { spendLevel } from './viewerFlair';

// ─── Be With Me Plus — the platform membership ────────────────────────────
//
// Plus reuses the dormant platform `Subscription` row (tier PLUS) rather than
// a new table: that row already has userId @unique, stripeCustomerId,
// currentPeriodEnd and cancelAtPeriodEnd — the exact shape Plus needs.
//
// The ONE money rule here: the monthly drop mints 500 Threads, which is
// $2.38 of payout liability per member per month. It is granted ONLY from a
// paid billing event (Stripe invoice.paid / Apple DID_RENEW), never from a
// cron and never from a client call, and `ThreadDrop @@unique([userId,
// periodKey])` makes a webhook retry a no-op.

export const PLUS_PRICE_CENTS = env.PLUS_PRICE_CENTS;       // 799
export const PLUS_YEARLY_CENTS = env.PLUS_YEARLY_CENTS;     // 7999
export const PLUS_DROP_THREADS = env.PLUS_DROP_THREADS;     // 500
export const PLUS_SALES_ENABLED = env.PLUS_SALES_ENABLED !== 'false';
export const OFFLIVE_HOLD_DAYS = env.OFFLIVE_HOLD_DAYS;     // 14

/** Stripe price lookup keys — the idempotency handle for lazily-created prices. */
export const PLUS_LOOKUP_MONTHLY = 'bwm_plus_monthly';
export const PLUS_LOOKUP_YEARLY = 'bwm_plus_yearly';
export const PLUS_PRODUCT_NAME = 'Be With Me Plus';

/** Apple product ids (own subscription group — never collides with a membership). */
export const APPLE_PLUS_PRODUCTS: Record<string, 'month' | 'year'> = {
  bwm_plus_monthly: 'month',
  bwm_plus_yearly: 'year',
};

/** Default tz for a Double Impact window a creator declared without one. */
export const DEFAULT_DOUBLE_IMPACT_TZ = 'America/New_York';

// A card can fail on the renewal date and still be retried for days. Keeping
// the badge alive through that window costs nothing (the drop is NOT granted
// until money lands) and saves a support ticket.
const PLUS_GRACE_DAYS = 3;
const GRACE_MS = PLUS_GRACE_DAYS * 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

// ─── isPlus: 60 s cache, same policy as viewerFlair/getSubscriptionBadge ──

type PlusRow = {
  id: string;
  tier: string;
  status: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  billingInterval: string | null;
  provider: string | null;
  providerSubscriptionId: string | null;
  source: string;
  lastDropAt: Date | null;
  createdAt: Date;
};

const plusCache = new Map<string, { plus: boolean; expiresAt: number }>();

/** True while the row is a Plus entitlement we should honour right now. */
export function plusIsLive(sub: Pick<PlusRow, 'tier' | 'status' | 'currentPeriodEnd'> | null, now = new Date()): boolean {
  if (!sub || sub.tier !== 'PLUS') return false;
  const end = sub.currentPeriodEnd ? sub.currentPeriodEnd.getTime() : null;
  const t = now.getTime();
  if (sub.status === 'ACTIVE' || sub.status === 'TRIALING') {
    // A null period end means "no clock yet" (dev/gift rows) — honour it.
    return end === null || end + GRACE_MS > t;
  }
  if (sub.status === 'PAST_DUE') {
    // Retry window only — expired past-due is not Plus.
    return end !== null && end + GRACE_MS > t;
  }
  return false;
}

/** The caller's raw Plus subscription row (no cache — use isPlus for hot paths). */
export async function getPlusSubscription(userId: string): Promise<PlusRow | null> {
  try {
    const sub = await prisma.subscription.findUnique({ where: { userId } });
    if (!sub || sub.tier !== 'PLUS') return null;
    return sub as unknown as PlusRow;
  } catch {
    return null;
  }
}

export async function isPlus(userId: string): Promise<boolean> {
  if (!userId) return false;
  const hit = plusCache.get(userId);
  if (hit && Date.now() < hit.expiresAt) return hit.plus;

  let plus = false;
  try {
    const sub = await prisma.subscription.findUnique({
      where: { userId },
      select: { tier: true, status: true, currentPeriodEnd: true },
    });
    plus = plusIsLive(sub as any);
  } catch {}

  plusCache.set(userId, { plus, expiresAt: Date.now() + 60_000 });
  return plus;
}

/** Call after any write that changes Plus so the next read is correct. */
export function invalidatePlus(userId: string) {
  plusCache.delete(userId);
}

// ─── GET /api/plus/me payload ─────────────────────────────────────────────

export interface PlusMePayload {
  plus: boolean;
  status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'NONE';
  interval: 'month' | 'year' | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  nextDropAt: string | null;
  dropThreads: number;
  dropRemaining: number;
  source: 'SELF' | 'GIFT' | null;
  // 'GRANT' is a gifted membership with no billing relationship of its own.
  provider: 'STRIPE' | 'APPLE_IAP' | 'GRANT' | null;
  since: string | null;
  salesEnabled: boolean;
  priceCents: number;
  yearlyPriceCents: number;
  pinsLeftToday: number;
  haloSentThisMonth: number;
  replaysWatchedThisMonth: number;
  /** When this period's 500 Threads actually landed (null = never). */
  lastDropAt: string | null;
  /** The caller's spendable Threads — the paywall needs it beside the price. */
  threadBalance: number;
  stats: { sentThisMonth: number; creatorsBacked: number; level: number };
}

function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Start of the member's current billing period, best-effort. */
function periodStart(sub: PlusRow | null, now = new Date()): Date | null {
  if (!sub) return null;
  const lenMs = (sub.billingInterval === 'year' ? 366 : 31) * 24 * HOUR_MS;
  if (sub.currentPeriodEnd) return new Date(sub.currentPeriodEnd.getTime() - lenMs);
  return new Date(now.getTime() - lenMs);
}

export async function getPlusMe(userId: string): Promise<PlusMePayload> {
  const now = new Date();
  const sub = await getPlusSubscription(userId);
  const plus = plusIsLive(sub, now);

  let status: PlusMePayload['status'] = 'NONE';
  if (sub) {
    if (plus) status = sub.status === 'PAST_DUE' ? 'PAST_DUE' : 'ACTIVE';
    else status = 'CANCELED';
  }

  // Was this period's drop already paid out? dropRemaining is what is LEFT of
  // it — min(balance, 500) — so the hub can say "412 of your 500 left".
  const start = periodStart(sub, now);
  const droppedThisPeriod = !!(sub?.lastDropAt && start && sub.lastDropAt >= start);

  const since = monthStart(now);
  const [user, giftAgg, haloAgg, backedRows, lifetime, pinsUsed, replaysWatched, liveGrant] =
    await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { threadBalance: true } }),
      prisma.gift.aggregate({ where: { senderId: userId, createdAt: { gte: since } }, _sum: { threads: true } }),
      prisma.gift.aggregate({ where: { senderId: userId, giftType: 'halo', createdAt: { gte: since } }, _sum: { quantity: true } }),
      prisma.gift.findMany({ where: { senderId: userId }, distinct: ['creatorId'], select: { creatorId: true } }),
      prisma.gift.aggregate({ where: { senderId: userId }, _sum: { threads: true } }),
      // Wave 2: both of these were placeholders. They are real counters now.
      prisma.chatPin
        .count({
          where: {
            userId,
            createdAt: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) },
          },
        })
        .catch(() => 0),
      prisma.replayView.count({ where: { userId, createdAt: { gte: since } } }).catch(() => 0),
      // A gifted Plus drips on the GRANT's clock, not on a renewal date.
      prisma.plusGrant
        .findFirst({
          where: { recipientUserId: userId, status: 'CLAIMED', monthsRemaining: { gt: 0 } },
          orderBy: { nextDropAt: 'asc' },
          select: { nextDropAt: true },
        })
        .catch(() => null),
    ]);

  const balance = user?.threadBalance ?? 0;

  // nextDropAt: a paid member's drop rides their invoice, so it IS the
  // renewal date; a gifted member's rides the grant.
  let nextDropAt: string | null = null;
  if (plus) {
    if (sub?.source === 'GIFT' && liveGrant?.nextDropAt) {
      nextDropAt = liveGrant.nextDropAt.toISOString();
    } else if (!sub?.cancelAtPeriodEnd && sub?.currentPeriodEnd) {
      nextDropAt = sub.currentPeriodEnd.toISOString();
    }
  }

  return {
    plus,
    status,
    interval: (sub?.billingInterval as 'month' | 'year' | null) ?? null,
    currentPeriodEnd: sub?.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
    cancelAtPeriodEnd: !!sub?.cancelAtPeriodEnd,
    nextDropAt,
    dropThreads: PLUS_DROP_THREADS,
    dropRemaining: droppedThisPeriod ? Math.min(balance, PLUS_DROP_THREADS) : 0,
    source: (sub?.source as 'SELF' | 'GIFT' | null) ?? null,
    provider: (sub?.provider as 'STRIPE' | 'APPLE_IAP' | 'GRANT' | null) ?? null,
    since: sub ? sub.createdAt.toISOString() : null,
    salesEnabled: PLUS_SALES_ENABLED,
    priceCents: PLUS_PRICE_CENTS,
    yearlyPriceCents: PLUS_YEARLY_CENTS,
    // One pin per member per UTC day (services/pins.ts owns the rule).
    pinsLeftToday: plus ? Math.max(0, 1 - pinsUsed) : 0,
    haloSentThisMonth: haloAgg._sum.quantity ?? 0,
    // Distinct replays opened this calendar month.
    replaysWatchedThisMonth: replaysWatched,
    lastDropAt: sub?.lastDropAt ? sub.lastDropAt.toISOString() : null,
    threadBalance: balance,
    stats: {
      sentThisMonth: giftAgg._sum.threads ?? 0,
      creatorsBacked: backedRows.length,
      level: spendLevel(lifetime._sum.threads ?? 0),
    },
  };
}

// ─── Stripe prices, created lazily by lookup_key ──────────────────────────

let priceMemo: { monthly: string; yearly: string } | null = null;

/**
 * Idempotently materialise the Plus product + both prices in Stripe.
 * There is no Stripe key locally and nothing is pre-created in the dashboard,
 * so the FIRST checkout creates them. `lookup_key` is the idempotency handle:
 * we search by it before creating anything.
 */
export async function ensurePlusPrices(stripe: Stripe): Promise<{ monthly: string; yearly: string }> {
  if (priceMemo) return priceMemo;

  const found = await stripe.prices.list({
    lookup_keys: [PLUS_LOOKUP_MONTHLY, PLUS_LOOKUP_YEARLY],
    active: true,
    limit: 10,
  });

  let monthly = found.data.find((p) => p.lookup_key === PLUS_LOOKUP_MONTHLY)?.id;
  let yearly = found.data.find((p) => p.lookup_key === PLUS_LOOKUP_YEARLY)?.id;

  if (monthly && yearly) {
    priceMemo = { monthly, yearly };
    return priceMemo;
  }

  // Reuse the product an existing price already points at, so the two prices
  // never end up on two different products.
  let productId: string | undefined;
  const anyPrice = found.data[0];
  if (anyPrice) {
    productId = typeof anyPrice.product === 'string' ? anyPrice.product : anyPrice.product?.id;
  }
  if (!productId) {
    try {
      const search = await stripe.products.search({
        query: `metadata['bwm_product']:'plus'`,
        limit: 1,
      });
      productId = search.data[0]?.id;
    } catch {
      // products.search is unavailable on some accounts — fall through to create
    }
  }
  if (!productId) {
    const product = await stripe.products.create({
      name: PLUS_PRODUCT_NAME,
      description: `${PLUS_DROP_THREADS} Threads every month, the Plus badge, Halo, Double Impact Hour.`,
      metadata: { bwm_product: 'plus' },
    });
    productId = product.id;
  }

  if (!monthly) {
    const price = await stripe.prices.create({
      product: productId,
      unit_amount: PLUS_PRICE_CENTS,
      currency: 'usd',
      recurring: { interval: 'month' },
      lookup_key: PLUS_LOOKUP_MONTHLY,
    });
    monthly = price.id;
  }
  if (!yearly) {
    const price = await stripe.prices.create({
      product: productId,
      unit_amount: PLUS_YEARLY_CENTS,
      currency: 'usd',
      recurring: { interval: 'year' },
      lookup_key: PLUS_LOOKUP_YEARLY,
    });
    yearly = price.id;
  }

  priceMemo = { monthly, yearly };
  logger.info(`Plus Stripe prices ready: monthly=${monthly}, yearly=${yearly}`);
  return priceMemo;
}

// ─── The monthly Threads drop ─────────────────────────────────────────────

/** One drop per paid invoice — stable across webhook retries, and new when someone joins again the same day. */
export function stripeDropPeriodKey(invoiceId: string): string {
  return `stripe:${invoiceId}`;
}

export function applePlusDropPeriodKey(originalTransactionId: string, expiresDate?: number | null): string {
  return `apple:${originalTransactionId}:${expiresDate ?? 'none'}`;
}

/** Fire-and-forget socket emit — never let a dead socket layer fail a webhook. */
async function emitToUser(userId: string, event: string, payload: unknown) {
  try {
    const { io } = await import('../index');
    io.to(`user:${userId}`).emit(event, payload);
  } catch (err: any) {
    logger.warn(`Plus socket emit failed (${event}): ${err?.message || err}`);
  }
}

export interface DropResult {
  granted: boolean;
  duplicate: boolean;
  threads: number;
  balance: number;
}

/**
 * Credit this member's monthly Threads. Idempotent via ThreadDrop's
 * @@unique([userId, periodKey]) — a webhook retry returns duplicate:true and
 * mints nothing.
 */
export async function grantPlusDrop(
  userId: string,
  periodKey: string,
  reason = 'plus_monthly',
  /** What paid for it, so a refund can take it back. No total = checked at the next refund event. */
  payment?: { key: string; totalCents?: number | null; environment?: string | null },
): Promise<DropResult> {
  if (!userId || !periodKey) return { granted: false, duplicate: false, threads: 0, balance: 0 };

  let balance = 0;
  try {
    balance = await prisma.$transaction(async (tx) => {
      if (payment) {
        // The order a refund takes them in.
        await lockKey(tx, `payment:${payment.key}`);
        await lockKey(tx, plusLock(userId));
        await lockKey(tx, buyerLock(userId));
      }
      // The unique constraint — not a SELECT — is what makes this safe under
      // concurrent webhook deliveries.
      await tx.threadDrop.create({
        data: {
          userId, threads: PLUS_DROP_THREADS, reason, periodKey,
          ...(payment ? { paymentKey: payment.key, environment: payment.environment } : {}),
        },
      });
      const user = await tx.user.update({
        where: { id: userId },
        data: { threadBalance: { increment: PLUS_DROP_THREADS } },
        select: { threadBalance: true },
      });
      await tx.subscription.updateMany({
        where: { userId },
        data: { lastDropAt: new Date() },
      });
      // The refund may have been reported first.
      if (payment && payment.totalCents != null) {
        const { found } = await settleEntitlements(tx, payment.key, payment.totalCents);
        if (found) {
          const settled = await tx.user.findUnique({ where: { id: userId }, select: { threadBalance: true } });
          return settled?.threadBalance ?? 0;
        }
      }
      return user.threadBalance;
    });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      const user = await prisma.user
        .findUnique({ where: { id: userId }, select: { threadBalance: true } })
        .catch(() => null);
      logger.info(`Plus drop already granted for ${userId} @ ${periodKey} — no-op`);
      return { granted: false, duplicate: true, threads: 0, balance: user?.threadBalance ?? 0 };
    }
    throw err;
  }

  invalidatePlus(userId);

  await emitToUser(userId, 'plus:drop', { threads: PLUS_DROP_THREADS, balance, periodKey });

  await createNotification({
    userId,
    type: 'PLUS_DROP',
    title: `${PLUS_DROP_THREADS} Threads just landed`,
    body: 'Your Plus drop is in. Go make someone’s night.',
    data: { threads: PLUS_DROP_THREADS, balance, periodKey, kind: 'plus_drop' },
  }).catch(() => {});

  logger.info(`Plus drop granted: user=${userId}, threads=${PLUS_DROP_THREADS}, periodKey=${periodKey}`);
  return { granted: true, duplicate: false, threads: PLUS_DROP_THREADS, balance };
}

// ─── Double Impact Hour ───────────────────────────────────────────────────

export interface DoubleImpactWindow {
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  label: string | null;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Milliseconds the zone is ahead of UTC at `date` (DST-correct). */
function tzOffsetMs(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const hour = get('hour') === 24 ? 0 : get('hour');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second'));
  return asUtc - date.getTime();
}

/** A wall-clock time in `tz` → the real instant, handling DST shifts. */
function zonedWallToUtc(y: number, m: number, d: number, h: number, tz: string): Date {
  const naive = Date.UTC(y, m - 1, d, h, 0, 0);
  const guess = naive - tzOffsetMs(new Date(naive), tz);
  const corrected = naive - tzOffsetMs(new Date(guess), tz);
  return new Date(corrected);
}

function zonedParts(date: Date, tz: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: WEEKDAY_SHORT.indexOf(get('weekday')),
  };
}

function hour12(h: number): { n: number; mer: 'am' | 'pm' } {
  const mer = h < 12 ? 'am' : 'pm';
  const n = h % 12 === 0 ? 12 : h % 12;
  return { n, mer };
}

/** "Thu 9–10pm" — and "Thu 11pm–12am" when the hour crosses noon/midnight. */
export function doubleImpactLabel(day: number, hour: number): string {
  const a = hour12(hour);
  const b = hour12((hour + 1) % 24);
  const range = a.mer === b.mer ? `${a.n}–${b.n}${b.mer}` : `${a.n}${a.mer}–${b.n}${b.mer}`;
  return `${WEEKDAY_SHORT[day] ?? '?'} ${range}`;
}

/**
 * The creator's declared Double Impact hour, resolved against real time.
 * Returns the window that is live now, else the next upcoming one.
 */
export function getDoubleImpactWindow(
  creator: { doubleImpactDay?: number | null; doubleImpactHour?: number | null; doubleImpactTz?: string | null } | null,
  now: Date = new Date(),
): DoubleImpactWindow {
  const day = creator?.doubleImpactDay;
  const hour = creator?.doubleImpactHour;
  if (creator == null || day == null || hour == null || day < 0 || day > 6 || hour < 0 || hour > 23) {
    return { active: false, startsAt: null, endsAt: null, label: null };
  }
  const tz = creator.doubleImpactTz || DEFAULT_DOUBLE_IMPACT_TZ;

  let local;
  try {
    local = zonedParts(now, tz);
  } catch {
    local = zonedParts(now, DEFAULT_DOUBLE_IMPACT_TZ);
  }

  // Walk from today forward and take the first occurrence that hasn't ended.
  // (Starting at -1 catches a window still running across a tz date flip.)
  for (let delta = -1; delta <= 7; delta++) {
    const probe = new Date(Date.UTC(local.year, local.month - 1, local.day + delta, 12));
    const probeLocal = zonedParts(probe, tz);
    if (probeLocal.weekday !== day) continue;
    const startsAt = zonedWallToUtc(probeLocal.year, probeLocal.month, probeLocal.day, hour, tz);
    const endsAt = new Date(startsAt.getTime() + HOUR_MS);
    if (endsAt.getTime() <= now.getTime()) continue;
    return {
      active: startsAt.getTime() <= now.getTime(),
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      label: doubleImpactLabel(day, hour),
    };
  }
  return { active: false, startsAt: null, endsAt: null, label: doubleImpactLabel(day, hour) };
}

/**
 * 2 only when the sender is Plus AND the creator's Double Impact window is
 * live. Score only — `threads` (the payout number) is never doubled.
 */
export async function scoreMultiplierFor(
  senderId: string,
  creator: { doubleImpactDay?: number | null; doubleImpactHour?: number | null; doubleImpactTz?: string | null } | null,
  now: Date = new Date(),
): Promise<number> {
  const window = getDoubleImpactWindow(creator, now);
  if (!window.active) return 1;
  return (await isPlus(senderId)) ? 2 : 1;
}

// ─── Billing webhooks ─────────────────────────────────────────────────────
//
// Plus deliberately rides the EXISTING webhook routes (Stripe + Apple) in
// routes/fanSubscriptions.ts rather than adding new endpoints: one signed
// endpoint per provider, one WebhookEventLog idempotency guard. These two
// functions hold all the Plus logic so the branch in that 1,176-line file
// stays six lines long.

function mapStripePlusStatus(stripeStatus: string): 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING' | 'INCOMPLETE' {
  switch (stripeStatus) {
    case 'active':
      return 'ACTIVE';
    case 'trialing':
      return 'TRIALING';
    case 'past_due':
    case 'unpaid':
      // 'unpaid' = retries exhausted but there's still a grace window to fix
      // the card. Treat as past-due so the badge isn't yanked prematurely.
      return 'PAST_DUE';
    case 'canceled':
      return 'CANCELED';
    default:
      return 'INCOMPLETE';
  }
}

interface PlusUpsert {
  userId: string;
  status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING' | 'INCOMPLETE';
  provider: PaymentProvider;
  providerSubscriptionId?: string | null;
  stripeCustomerId?: string | null;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
  billingInterval?: 'month' | 'year' | null;
  /** Set only when this write is a confirmed payment; null = paid, but with no key to find it by. */
  paymentKey?: string | null;
  /** Apple only: when it was bought. Orders plan changes, which can shorten the period. */
  purchasedAt?: Date;
  environment?: string;
}

/**
 * Write the Plus entitlement row. userId is @unique, so this is an upsert.
 * Events arrive late and repeated, so a write that a newer one has already
 * overtaken is dropped, and gifted months stacked on top are never shortened.
 */
export async function upsertPlusSubscription(tx: Tx, data: PlusUpsert): Promise<void> {
  await lockKey(tx, plusLock(data.userId));
  const row = await tx.subscription.findUnique({ where: { userId: data.userId } });
  const live = plusIsLive(row);
  const liveStatus = data.status === 'ACTIVE' || data.status === 'TRIALING';
  const paid = data.paymentKey !== undefined;
  const sameSub = !!row?.providerSubscriptionId && row.providerSubscriptionId === data.providerSubscriptionId;
  const end = data.currentPeriodEnd ?? null;
  const endsLater = !!row?.currentPeriodEnd && !!end && row.currentPeriodEnd > end;
  const gifted = live && row?.source === 'GIFT' && !!row.currentPeriodEnd && row.currentPeriodEnd.getTime() > Date.now();

  // Another subscription ending, or the paid part under a gift, ends nothing here.
  if (!liveStatus && live && ((row?.providerSubscriptionId && !sameSub) || gifted)) return;
  // Where Apple dated both purchases that settles it: a move from the yearly
  // plan to the monthly one ends sooner but is the newer purchase.
  const newness = sameSub && paid && row?.lastPurchaseAt && data.purchasedAt
    ? data.purchasedAt.getTime() - row.lastPurchaseAt.getTime()
    : 0;
  if (newness < 0) return;
  if (paid && !gifted) {
    if (live && endsLater && newness === 0) return;
    // Stripe never revives a deleted subscription, so a late invoice must not either.
    if (
      data.provider === 'STRIPE' && sameSub && row?.status === 'CANCELED' && !row.revokedAt &&
      row.currentPeriodEnd && end && row.currentPeriodEnd >= end
    ) return;
  }

  const keepGift = liveStatus && gifted && (!end || endsLater);
  const shared: Record<string, unknown> = {
    tier: 'PLUS',
    // Ended by a refund: only a new payment brings it back.
    status: sameSub && row?.revokedAt && !paid ? row.status : data.status,
    provider: data.provider,
  };
  if (data.providerSubscriptionId !== undefined) {
    shared.providerSubscriptionId = data.providerSubscriptionId;
    if (data.provider === 'STRIPE') shared.stripeSubId = data.providerSubscriptionId;
  }
  if (data.stripeCustomerId !== undefined) shared.stripeCustomerId = data.stripeCustomerId;
  if (data.currentPeriodEnd !== undefined && !keepGift) shared.currentPeriodEnd = data.currentPeriodEnd;
  if (data.cancelAtPeriodEnd !== undefined) shared.cancelAtPeriodEnd = data.cancelAtPeriodEnd;
  if (data.billingInterval !== undefined) shared.billingInterval = data.billingInterval;
  if (data.environment !== undefined) shared.environment = data.environment;
  if (paid) {
    shared.lastPaymentKey = data.paymentKey;
    shared.lastPurchaseAt = data.purchasedAt ?? null;
    shared.revokedAt = null;
    if (!keepGift) {
      shared.source = 'SELF';
      shared.grantedById = null;
    }
  }

  await tx.subscription.upsert({
    where: { userId: data.userId },
    update: shared as any,
    create: { userId: data.userId, ...(shared as any) },
  });
}

/** Nothing can be delivered to a deleted account, and a retry will not change that. */
async function memberExists(userId: string, what: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) logger.error(`Plus ${what}: account ${userId} no longer exists`);
  return !!user;
}

/** The subscription ended or its payment failed. */
async function markPlus(
  providerSubscriptionId: string,
  status: 'CANCELED' | 'PAST_DUE',
  extra: Prisma.SubscriptionWhereInput = {},
): Promise<void> {
  // Gifted months stacked on top outlive the paid subscription under them.
  const where: Prisma.SubscriptionWhereInput = {
    providerSubscriptionId,
    tier: 'PLUS',
    AND: [{ OR: [{ source: { not: 'GIFT' } }, { currentPeriodEnd: { lt: new Date() } }] }, extra],
  };
  const rows = await prisma.subscription.findMany({ where, select: { userId: true } });
  await prisma.subscription.updateMany({
    where,
    data: status === 'CANCELED' ? { status, cancelAtPeriodEnd: true, revokedAt: null } : { status },
  });
  rows.forEach((r) => invalidatePlus(r.userId));
}

/**
 * Handle a Stripe event if it belongs to Plus. Errors propagate so the webhook
 * can ask Stripe to retry; every branch is safe to run again.
 * @returns true when the event WAS a Plus event (caller should stop), false
 * when it belongs to some other product (caller continues as before).
 */
export async function handlePlusStripeEvent(event: Stripe.Event): Promise<boolean> {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.metadata?.kind !== 'plus') return false;
      const userId = session.metadata.userId;
      const subId = stripeId(session.subscription);
      if (!userId || !subId || !sessionIsPaid(session) || !(await memberExists(userId, 'checkout'))) return true;
      // Only the first word on a new subscription: once its own events have
      // written the row, they know the status better than a replayed checkout.
      const known = await prisma.subscription.findFirst({
        where: { userId, providerSubscriptionId: subId },
        select: { id: true },
      });
      if (!known) {
        await prisma.$transaction((tx) =>
          upsertPlusSubscription(tx, {
            userId,
            status: 'ACTIVE',
            provider: 'STRIPE',
            providerSubscriptionId: subId,
            stripeCustomerId: stripeId(session.customer) ?? null,
            billingInterval: (session.metadata!.interval as 'month' | 'year') || 'month',
          }),
        );
        invalidatePlus(userId);
      }
      logger.info(`Plus checkout completed: user=${userId}, sub=${subId}`);
      return true;
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = event.data.object as Stripe.Subscription;
      if (sub.metadata?.kind !== 'plus') return false;
      const userId = sub.metadata.userId;
      if (!userId || !(await memberExists(userId, event.type))) return true;
      const interval = (sub.items?.data?.[0]?.price?.recurring?.interval as 'month' | 'year')
        || (sub.metadata.interval as 'month' | 'year')
        || 'month';
      await prisma.$transaction((tx) =>
        upsertPlusSubscription(tx, {
          userId,
          status: mapStripePlusStatus(sub.status),
          provider: 'STRIPE',
          providerSubscriptionId: sub.id,
          stripeCustomerId: stripeId(sub.customer),
          currentPeriodEnd: subscriptionPeriodEnd(sub),
          cancelAtPeriodEnd: sub.cancel_at_period_end,
          billingInterval: interval,
        }),
      );
      invalidatePlus(userId);
      logger.info(`Plus ${event.type}: user=${userId}, status=${sub.status}`);
      return true;
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription;
      if (sub.metadata?.kind !== 'plus') return false;
      await markPlus(sub.id, 'CANCELED');
      logger.info(`Plus canceled: sub=${sub.id}`);
      return true;
    }

    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice;
      const subId = invoiceSubscriptionId(invoice);
      if (!subId) return false;
      const row = await prisma.subscription.findFirst({
        where: { providerSubscriptionId: subId, tier: 'PLUS' },
        select: { userId: true, lastPaymentKey: true },
      });
      if (!row) return invoiceSubscriptionMetadata(invoice).kind === 'plus';
      // Stripe retries the same payment: a late failure must not undo its success.
      const paymentKey = invoicePaymentKey(invoice);
      if (paymentKey && paymentKey === row.lastPaymentKey) return true;
      await markPlus(subId, 'PAST_DUE', { status: { in: ['ACTIVE', 'TRIALING'] } });
      logger.info(`Plus payment failed: user=${row.userId}`);
      return true;
    }

    case 'invoice.paid': {
      const invoice = event.data.object as Stripe.Invoice;
      const subId = invoiceSubscriptionId(invoice);
      const meta = invoiceSubscriptionMetadata(invoice);
      // The metadata names the payer; the row is the fallback for invoices without it.
      let userId: string | undefined = meta.kind === 'plus' ? meta.userId : undefined;
      if (!userId && subId) {
        const row = await prisma.subscription.findFirst({
          where: { providerSubscriptionId: subId, tier: 'PLUS' },
          select: { userId: true },
        });
        userId = row?.userId;
      }
      if (!userId) return false;
      if (invoice.amount_paid === 0) return true;
      if (!subId || !(await memberExists(userId, 'invoice.paid'))) return true;

      const member = userId;
      const { end } = invoicePeriod(invoice);
      const paymentKey = invoicePaymentKey(invoice);
      const totalCents = invoice.amount_paid ?? 0;
      await prisma.$transaction(async (tx) => {
        if (paymentKey) await lockKey(tx, `payment:${paymentKey}`);
        await upsertPlusSubscription(tx, {
          userId: member,
          status: 'ACTIVE',
          provider: 'STRIPE',
          providerSubscriptionId: subId,
          currentPeriodEnd: end ? new Date(end * 1000) : undefined,
          billingInterval: (meta.interval as 'month' | 'year') || undefined,
          paymentKey,
        });
        if (paymentKey) await settleEntitlements(tx, paymentKey, totalCents);
      });
      invalidatePlus(member);

      // Drop-on-invoice beats a cron: it can never pay a member who did not
      // pay us. ThreadDrop's unique key makes a retry a no-op.
      await grantPlusDrop(
        member,
        stripeDropPeriodKey(invoice.id),
        'plus_monthly',
        paymentKey ? { key: paymentKey, totalCents } : undefined,
      );
      return true;
    }

    default:
      return false;
  }
}

// ─── Apple ────────────────────────────────────────────────────────────────

/** True when this Apple product id is a Plus subscription (its own ASC group). */
export function isApplePlusProduct(productId: string): boolean {
  return !!APPLE_PLUS_PRODUCTS[productId];
}

/**
 * Turn a VERIFIED Plus transaction into the entitlement. Shared by the server
 * notification and by restore; the caller has already claimed the lineage for
 * this member in the same transaction.
 */
export async function activateApplePlus(tx: Tx, userId: string, txn: VerifiedAppleTransaction): Promise<void> {
  const paymentKey = applePaymentKey(txn.transactionId);
  await lockKey(tx, `payment:${paymentKey}`);
  if (txn.expiresDate && txn.expiresDate > Date.now()) {
    const repeat = await tx.subscription.count({ where: { userId, lastPaymentKey: paymentKey, revokedAt: null } });
    await upsertPlusSubscription(tx, {
      userId,
      status: 'ACTIVE',
      provider: 'APPLE_IAP',
      providerSubscriptionId: txn.originalTransactionId,
      currentPeriodEnd: new Date(txn.expiresDate),
      purchasedAt: txn.purchaseDate ? new Date(txn.purchaseDate) : undefined,
      // A repeat of the same payment must not undo a cancellation since.
      ...(repeat ? {} : { cancelAtPeriodEnd: false }),
      billingInterval: APPLE_PLUS_PRODUCTS[txn.productId],
      paymentKey,
      environment: txn.environment,
    });
  }
  await settleEntitlements(tx, paymentKey, 0);
}

/** The month's Threads for a paid Apple period. Notifications only, never a client call. */
export async function grantApplePlusDrop(userId: string, txn: VerifiedAppleTransaction): Promise<void> {
  await grantPlusDrop(userId, applePlusDropPeriodKey(txn.originalTransactionId, txn.expiresDate), 'plus_monthly', {
    key: applePaymentKey(txn.transactionId),
    totalCents: 0,
    environment: txn.environment,
  });
}

/** Handle an Apple status change for a Plus product (payments and refunds are handled by the caller). */
export async function handlePlusAppleStatus(
  notificationType: string,
  subtype: string | undefined,
  txn: VerifiedAppleTransaction,
): Promise<void> {
  // A late event about an older period must not touch a renewed one.
  const notRenewed: Prisma.SubscriptionWhereInput = {
    AND: [
      txn.expiresDate ? { OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lte: new Date(txn.expiresDate) } }] } : {},
      txn.purchaseDate ? { OR: [{ lastPurchaseAt: null }, { lastPurchaseAt: { lte: new Date(txn.purchaseDate) } }] } : {},
    ],
  };
  switch (notificationType) {
    case 'DID_CHANGE_RENEWAL_STATUS':
      if (subtype === 'AUTO_RENEW_DISABLED' || subtype === 'AUTO_RENEW_ENABLED') {
        await prisma.subscription.updateMany({
          where: { providerSubscriptionId: txn.originalTransactionId, tier: 'PLUS', source: { not: 'GIFT' } },
          data: { cancelAtPeriodEnd: subtype === 'AUTO_RENEW_DISABLED' },
        });
      }
      break;
    case 'EXPIRED':
      await markPlus(txn.originalTransactionId, 'CANCELED', notRenewed);
      break;
    case 'DID_FAIL_TO_RENEW':
      await markPlus(txn.originalTransactionId, 'PAST_DUE', {
        AND: [notRenewed, { status: { in: ['ACTIVE', 'TRIALING'] } }],
      });
      break;
    case 'RENEWAL_EXTENDED':
      if (!txn.expiresDate) break;
      await prisma.subscription.updateMany({
        where: {
          providerSubscriptionId: txn.originalTransactionId,
          tier: 'PLUS',
          source: { not: 'GIFT' },
          status: { in: ['ACTIVE', 'PAST_DUE'] },
          ...notRenewed,
        },
        data: { currentPeriodEnd: new Date(txn.expiresDate) },
      });
      break;
  }
  logger.info(`Apple Plus ${notificationType}: txId=${txn.originalTransactionId}`);
}
