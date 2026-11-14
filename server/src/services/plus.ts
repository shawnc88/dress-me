import Stripe from 'stripe';
import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { createNotification } from './notifications';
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

/** `${provider}:${periodStartISO.slice(0,10)}` — stable across webhook retries. */
export function stripeDropPeriodKey(periodStartUnixSeconds: number): string {
  return `stripe:${new Date(periodStartUnixSeconds * 1000).toISOString().slice(0, 10)}`;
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
): Promise<DropResult> {
  if (!userId || !periodKey) return { granted: false, duplicate: false, threads: 0, balance: 0 };

  let balance = 0;
  try {
    balance = await prisma.$transaction(async (tx) => {
      // The unique constraint — not a SELECT — is what makes this safe under
      // concurrent webhook deliveries.
      await tx.threadDrop.create({
        data: { userId, threads: PLUS_DROP_THREADS, reason, periodKey },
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
  provider: 'STRIPE' | 'APPLE_IAP';
  providerSubscriptionId?: string | null;
  stripeCustomerId?: string | null;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
  billingInterval?: 'month' | 'year' | null;
}

/** Write the Plus entitlement row. userId is @unique, so this is an upsert. */
export async function upsertPlusSubscription(data: PlusUpsert) {
  const shared: Record<string, unknown> = {
    tier: 'PLUS',
    status: data.status,
    provider: data.provider,
  };
  if (data.providerSubscriptionId !== undefined) {
    shared.providerSubscriptionId = data.providerSubscriptionId;
    if (data.provider === 'STRIPE') shared.stripeSubId = data.providerSubscriptionId;
  }
  if (data.stripeCustomerId !== undefined) shared.stripeCustomerId = data.stripeCustomerId;
  if (data.currentPeriodEnd !== undefined) shared.currentPeriodEnd = data.currentPeriodEnd;
  if (data.cancelAtPeriodEnd !== undefined) shared.cancelAtPeriodEnd = data.cancelAtPeriodEnd;
  if (data.billingInterval !== undefined) shared.billingInterval = data.billingInterval;

  const row = await prisma.subscription.upsert({
    where: { userId: data.userId },
    update: shared as any,
    create: { userId: data.userId, ...(shared as any) },
  });
  invalidatePlus(data.userId);
  return row;
}

/** Period start of a subscription invoice, in unix seconds. */
function invoicePeriodStart(invoice: any): number {
  return invoice?.lines?.data?.[0]?.period?.start ?? invoice?.period_start ?? Math.floor(Date.now() / 1000);
}

function invoicePeriodEnd(invoice: any): number | null {
  return invoice?.lines?.data?.[0]?.period?.end ?? invoice?.period_end ?? null;
}

/**
 * Handle a Stripe event if it belongs to Plus.
 * @returns true when the event WAS a Plus event (caller should stop), false
 * when it belongs to some other product (caller continues as before).
 */
export async function handlePlusStripeEvent(event: Stripe.Event): Promise<boolean> {
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.metadata?.kind !== 'plus') return false;
      const userId = session.metadata.userId;
      if (!userId) return true;
      const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
      const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
      await upsertPlusSubscription({
        userId,
        status: 'ACTIVE',
        provider: 'STRIPE',
        providerSubscriptionId: subId ?? null,
        stripeCustomerId: customerId ?? null,
        billingInterval: (session.metadata.interval as 'month' | 'year') || 'month',
      });
      logger.info(`Plus checkout completed: user=${userId}, sub=${subId}`);
      return true;
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = event.data.object as Stripe.Subscription;
      if (sub.metadata?.kind !== 'plus') return false;
      const userId = sub.metadata.userId;
      if (!userId) return true;
      const interval = (sub.items?.data?.[0]?.price?.recurring?.interval as 'month' | 'year')
        || (sub.metadata.interval as 'month' | 'year')
        || 'month';
      await upsertPlusSubscription({
        userId,
        status: mapStripePlusStatus(sub.status),
        provider: 'STRIPE',
        providerSubscriptionId: sub.id,
        stripeCustomerId: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
        currentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end * 1000) : null,
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        billingInterval: interval,
      });
      logger.info(`Plus ${event.type}: user=${userId}, status=${sub.status}`);
      return true;
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription;
      if (sub.metadata?.kind !== 'plus') return false;
      await prisma.subscription.updateMany({
        where: { providerSubscriptionId: sub.id, tier: 'PLUS' },
        data: { status: 'CANCELED', cancelAtPeriodEnd: true },
      });
      if (sub.metadata.userId) invalidatePlus(sub.metadata.userId);
      logger.info(`Plus canceled: sub=${sub.id}`);
      return true;
    }

    case 'invoice.payment_failed': {
      const invoice = event.data.object as any;
      const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
      if (!subId) return false;
      const row = await prisma.subscription.findFirst({
        where: { providerSubscriptionId: subId, tier: 'PLUS' },
        select: { userId: true },
      });
      if (!row) return false;
      await prisma.subscription.updateMany({
        where: { providerSubscriptionId: subId, tier: 'PLUS' },
        data: { status: 'PAST_DUE' },
      });
      invalidatePlus(row.userId);
      logger.info(`Plus payment failed: user=${row.userId}`);
      return true;
    }

    case 'invoice.paid': {
      const invoice = event.data.object as any;
      const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
      const metaKind = invoice.subscription_details?.metadata?.kind;
      let userId: string | undefined;

      if (subId) {
        const row = await prisma.subscription.findFirst({
          where: { providerSubscriptionId: subId, tier: 'PLUS' },
          select: { userId: true },
        });
        userId = row?.userId;
      }
      // invoice.paid can beat customer.subscription.created to the door.
      if (!userId && metaKind === 'plus') {
        userId = invoice.subscription_details?.metadata?.userId;
      }
      if (!userId) return false;

      const periodEnd = invoicePeriodEnd(invoice);
      await upsertPlusSubscription({
        userId,
        status: 'ACTIVE',
        provider: 'STRIPE',
        providerSubscriptionId: subId ?? null,
        currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : undefined,
        billingInterval: (invoice.subscription_details?.metadata?.interval as 'month' | 'year') || undefined,
      });

      // Drop-on-invoice beats a cron: it can never pay a member who did not
      // pay us. ThreadDrop's unique key makes a retry a no-op.
      const periodKey = stripeDropPeriodKey(invoicePeriodStart(invoice));
      await grantPlusDrop(userId, periodKey);
      return true;
    }

    default:
      return false;
  }
}

export interface AppleNotificationBits {
  notificationType: string;
  subtype?: string;
  productId: string;
  originalTransactionId: string;
  expiresDate?: number | null;
  appAccountToken?: string | null;
}

/** True when this Apple product id is a Plus subscription (its own ASC group). */
export function isApplePlusProduct(productId: string): boolean {
  return !!APPLE_PLUS_PRODUCTS[productId];
}

/** Handle an Apple Server Notification for a Plus product. */
export async function handlePlusAppleNotification(n: AppleNotificationBits): Promise<void> {
  const interval = APPLE_PLUS_PRODUCTS[n.productId];

  // Resolve the member: the /prepare-iap token first, then the transaction
  // lineage for renewals (same resolution order as fan subscriptions).
  let userId: string | undefined;
  if (n.appAccountToken) {
    const byToken = await prisma.subscription.findUnique({
      where: { appleAccountToken: n.appAccountToken },
      select: { userId: true },
    });
    userId = byToken?.userId;
  }
  if (!userId) {
    const bySub = await prisma.subscription.findFirst({
      where: { providerSubscriptionId: n.originalTransactionId, tier: 'PLUS' },
      select: { userId: true },
    });
    userId = bySub?.userId;
  }
  if (!userId) {
    logger.warn(`Apple Plus notification: cannot resolve user (token=${n.appAccountToken}, tx=${n.originalTransactionId})`);
    return;
  }

  switch (n.notificationType) {
    case 'SUBSCRIBED':
    case 'DID_RENEW':
    case 'OFFER_REDEEMED': {
      await upsertPlusSubscription({
        userId,
        status: 'ACTIVE',
        provider: 'APPLE_IAP',
        providerSubscriptionId: n.originalTransactionId,
        currentPeriodEnd: n.expiresDate ? new Date(n.expiresDate) : null,
        cancelAtPeriodEnd: false,
        billingInterval: interval,
      });
      await grantPlusDrop(userId, applePlusDropPeriodKey(n.originalTransactionId, n.expiresDate));
      logger.info(`Apple Plus ${n.notificationType}: user=${userId}`);
      break;
    }

    case 'DID_CHANGE_RENEWAL_STATUS': {
      if (n.subtype === 'AUTO_RENEW_DISABLED' || n.subtype === 'AUTO_RENEW_ENABLED') {
        await prisma.subscription.updateMany({
          where: { userId, tier: 'PLUS' },
          data: { cancelAtPeriodEnd: n.subtype === 'AUTO_RENEW_DISABLED' },
        });
        invalidatePlus(userId);
      }
      break;
    }

    case 'EXPIRED':
    case 'REVOKE': {
      await prisma.subscription.updateMany({
        where: { userId, tier: 'PLUS' },
        data: { status: 'CANCELED' },
      });
      invalidatePlus(userId);
      logger.info(`Apple Plus ${n.notificationType}: user=${userId}`);
      break;
    }

    case 'DID_FAIL_TO_RENEW': {
      await prisma.subscription.updateMany({
        where: { userId, tier: 'PLUS' },
        data: { status: 'PAST_DUE' },
      });
      invalidatePlus(userId);
      break;
    }

    case 'DID_CHANGE_RENEWAL_INFO': {
      if (interval) {
        await prisma.subscription.updateMany({
          where: { userId, tier: 'PLUS' },
          data: { billingInterval: interval },
        });
      }
      break;
    }
  }
}
