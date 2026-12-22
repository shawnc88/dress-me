import { logger } from '../utils/logger';
import {
  creditCreatorEarning,
  flagCreatorForReview,
  flagGiftedShortfall,
  lockKey,
  reversedFraction,
  type PaymentProvider,
  type Tx,
} from './paymentLedger';
import { creatorNetCents } from '../utils/revenue';

// ─── What a payment entitles someone to ───────────────────────────────────
//
// Shared by Stripe and Apple. Two halves: turn a confirmed membership payment
// into access + creator earnings, and bring everything a payment bought in
// line with its refunds. Lock order everywhere: Apple claim, then payment,
// then member / plus, then payout.

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export const memberLock = (userId: string) => `member:${userId}`;
export const plusLock = (userId: string) => `plus:${userId}`;

export interface PaidMembership {
  userId: string;
  creatorId: string;
  tierId: string;
  provider: PaymentProvider;
  providerSubscriptionId: string;
  periodEnd: Date;
  /** Null only when the provider gave us none; refunds then cannot find it. */
  paymentKey: string | null;
  stripeCustomerId?: string;
  environment?: string;
  /** Null = access only (sandbox money earns nobody anything). */
  earning: { sourceKey: string; grossCents: number } | null;
}

/**
 * Apply one confirmed membership payment: access, creator credit, and any
 * refund that got here first. Safe to repeat and to run out of order: an older
 * payment still counts as earnings but never rewinds a newer period.
 * Returns the creator this subscription currently supports.
 */
export async function activateMembership(tx: Tx, m: PaidMembership): Promise<{ creatorId: string }> {
  if (m.paymentKey) await lockKey(tx, `payment:${m.paymentKey}`);
  await lockKey(tx, memberLock(m.userId));

  const rows = await tx.fanSubscription.findMany({
    where: {
      userId: m.userId,
      OR: [{ creatorId: m.creatorId }, { providerSubscriptionId: m.providerSubscriptionId }],
    },
  });
  const own = rows.find((r) => r.creatorId === m.creatorId);
  const endsLater = (r: (typeof rows)[number]) => !!r.currentPeriodEnd && r.currentPeriodEnd > m.periodEnd;
  const newer = rows.find((r) => r.providerSubscriptionId === m.providerSubscriptionId && endsLater(r));
  const sameSub = own?.providerSubscriptionId === m.providerSubscriptionId;
  // Another subscription to this creator already runs longer.
  const outlasted = !!own && !sameSub && own.status === 'ACTIVE' && endsLater(own);
  // Stripe never revives a deleted subscription, so a late invoice must not either.
  const deleted =
    m.provider === 'STRIPE' &&
    sameSub &&
    own.status === 'CANCELED' &&
    !own.revokedAt &&
    !!own.currentPeriodEnd &&
    own.currentPeriodEnd >= m.periodEnd;

  if (!newer && !outlasted && !deleted && m.periodEnd > new Date()) {
    const data = {
      tierId: m.tierId,
      status: 'ACTIVE' as const,
      provider: m.provider,
      providerSubscriptionId: m.providerSubscriptionId,
      stripeCustomerId: m.stripeCustomerId,
      lastPaymentKey: m.paymentKey,
      environment: m.environment,
      currentPeriodEnd: m.periodEnd,
      endsAt: null,
      revokedAt: null,
    };
    await tx.fanSubscription.upsert({
      where: { userId_creatorId: { userId: m.userId, creatorId: m.creatorId } },
      // A repeat of the same payment must not undo a cancellation since.
      update: { ...data, ...(own?.lastPaymentKey === m.paymentKey && sameSub ? {} : { cancelAtPeriodEnd: false }) },
      create: { userId: m.userId, creatorId: m.creatorId, ...data },
    });
    // One subscription backs at most ONE creator membership — an Apple
    // plan-change purchase for a new creator reuses the same lineage, so
    // retire any row still pointing it at a different creator.
    await tx.fanSubscription.updateMany({
      where: {
        userId: m.userId,
        providerSubscriptionId: m.providerSubscriptionId,
        status: { in: ['ACTIVE', 'PAST_DUE'] },
        NOT: { creatorId: m.creatorId },
      },
      data: { status: 'CANCELED', endsAt: new Date() },
    });
  }

  if (m.earning && m.earning.grossCents > 0) {
    await creditCreatorEarning(tx, {
      sourceKey: m.earning.sourceKey,
      creatorId: m.creatorId,
      userId: m.userId,
      provider: m.provider,
      kind: 'membership',
      // The creator's share of NET receipts — see utils/revenue.
      amountCents: creatorNetCents(m.earning.grossCents, m.provider),
      paymentKey: m.paymentKey,
    });
  }
  if (m.paymentKey) await settleEntitlements(tx, m.paymentKey, m.earning?.grossCents ?? 0);
  return { creatorId: newer?.creatorId ?? m.creatorId };
}

/** When this member's unwrapped gifts alone would run out. */
async function giftedUntil(tx: Tx, userId: string): Promise<Date | null> {
  const gifts = await tx.plusGrant.findMany({
    where: { recipientUserId: userId, status: 'CLAIMED', claimedAt: { not: null } },
    orderBy: { claimedAt: 'asc' },
    select: { claimedAt: true, months: true },
  });
  let end = 0;
  for (const gift of gifts) end = Math.max(end, gift.claimedAt!.getTime()) + gift.months * MONTH_MS;
  return end > Date.now() ? new Date(end) : null;
}

/**
 * Bring everything but coins that one payment bought in line with its
 * PaymentReversal rows, in either direction. Access ends only when the whole
 * payment is gone; Threads and creator flags follow a partial refund
 * proportionally. `totalCents` 0 = unknown, any reversal counts as full.
 * Callers invalidatePlus() the returned ids once the transaction commits.
 */
export async function settleEntitlements(
  tx: Tx,
  paymentKey: string,
  totalCents: number,
): Promise<{ found: boolean; plusUserIds: string[] }> {
  await lockKey(tx, `payment:${paymentKey}`);
  const fraction = await reversedFraction(tx, paymentKey, totalCents);
  const gone = fraction >= 1;
  const now = new Date();
  const plusUserIds = new Set<string>();
  let found = false;

  for (const { userId } of await tx.fanSubscription.findMany({
    where: { lastPaymentKey: paymentKey },
    select: { userId: true },
  })) {
    found = true;
    await lockKey(tx, memberLock(userId));
    const where = { userId, lastPaymentKey: paymentKey };
    if (gone) {
      await tx.fanSubscription.updateMany({
        where: { ...where, revokedAt: null },
        data: { status: 'CANCELED', endsAt: now, revokedAt: now },
      });
    } else {
      await tx.fanSubscription.updateMany({
        where: { ...where, revokedAt: { not: null }, currentPeriodEnd: { gt: now } },
        data: { status: 'ACTIVE', endsAt: null, revokedAt: null },
      });
    }
  }

  const plus = await tx.subscription.findFirst({
    where: { lastPaymentKey: paymentKey, tier: 'PLUS' },
    select: { userId: true },
  });
  if (plus) {
    found = true;
    plusUserIds.add(plus.userId);
    await lockKey(tx, plusLock(plus.userId));
    const where = { userId: plus.userId, lastPaymentKey: paymentKey };
    if (gone) {
      // A gift stacked on the refunded period was paid for by someone else.
      const gifted = await giftedUntil(tx, plus.userId);
      await tx.subscription.updateMany({
        where: { ...where, revokedAt: null },
        data: gifted
          ? { currentPeriodEnd: gifted, source: 'GIFT', lastPaymentKey: null }
          : { status: 'CANCELED', revokedAt: now },
      });
    } else {
      await tx.subscription.updateMany({
        where: { ...where, revokedAt: { not: null }, currentPeriodEnd: { gt: now } },
        data: { status: 'ACTIVE', revokedAt: null },
      });
    }
  }

  const grants = await tx.plusGrant.findMany({ where: { paymentKey } });
  for (const grant of grants) {
    found = true;
    const userId = grant.claimedAt ? grant.recipientUserId : null;
    if (gone && grant.status !== 'REFUNDED') {
      await tx.plusGrant.update({ where: { id: grant.id }, data: { status: 'REFUNDED', refundedAt: now } });
      if (userId) await shiftGiftedPlus(tx, userId, -grant.months);
    } else if (!gone && grant.status === 'REFUNDED' && grant.refundedAt) {
      await tx.plusGrant.update({
        where: { id: grant.id },
        data: { status: grant.claimedAt ? 'CLAIMED' : 'PENDING', refundedAt: null },
      });
      if (userId) await shiftGiftedPlus(tx, userId, grant.months);
    }
    if (userId) plusUserIds.add(userId);
  }

  const seats = await tx.fanSubGrant.findMany({ where: { paymentKey } });
  for (const seat of seats) {
    found = true;
    if (gone && seat.status !== 'REFUNDED') {
      await tx.fanSubGrant.update({ where: { id: seat.id }, data: { status: 'REFUNDED', refundedAt: now } });
    } else if (!gone && seat.status === 'REFUNDED' && seat.refundedAt) {
      await tx.fanSubGrant.update({
        where: { id: seat.id },
        data: { status: seat.currentPeriodEnd > now ? 'ACTIVE' : 'EXPIRED', refundedAt: null },
      });
    }
  }

  if (await settleDrops(tx, paymentKey, fraction)) found = true;

  // What the creator already earned stays theirs; an admin looks before paying out.
  for (const earning of await tx.creatorEarning.findMany({ where: { paymentKey } })) {
    found = true;
    if (!!earning.reversedAt !== fraction > 0) {
      await tx.creatorEarning.update({
        where: { id: earning.id },
        data: { reversedAt: fraction > 0 ? now : null },
      });
    }
    await flagCreatorForReview(tx, {
      creatorId: earning.creatorId,
      paymentKey,
      reason:
        earning.kind === 'seat_gift'
          ? 'A gifted seat was later refunded or disputed'
          : 'A membership payment was later refunded or disputed',
      amountCents: Math.round(earning.amountCents * fraction),
    });
  }

  return { found, plusUserIds: [...plusUserIds] };
}

/** Take back, or give back, the months one gift added to a Plus period. */
async function shiftGiftedPlus(tx: Tx, userId: string, months: number): Promise<void> {
  await lockKey(tx, plusLock(userId));
  const sub = await tx.subscription.findUnique({ where: { userId } });
  // SELF = a later paid period replaced the gifted one, nothing left to undo.
  if (!sub || sub.tier !== 'PLUS' || sub.source !== 'GIFT' || !sub.currentPeriodEnd) return;
  const end = new Date(sub.currentPeriodEnd.getTime() + months * MONTH_MS);
  const live = end.getTime() > Date.now();
  await tx.subscription.update({
    where: { userId },
    data: {
      currentPeriodEnd: end,
      ...(live ? { status: 'ACTIVE', revokedAt: null } : { status: 'CANCELED', revokedAt: sub.revokedAt ?? new Date() }),
    },
  });
}

/**
 * Take back the monthly Threads a refunded payment minted, never below zero.
 * The running total lives in one negative ThreadDrop row per payment, so a
 * repeat or a second partial refund only moves the difference.
 */
async function settleDrops(tx: Tx, paymentKey: string, fraction: number): Promise<boolean> {
  const drops = await tx.threadDrop.findMany({
    where: { paymentKey, threads: { gt: 0 } },
    orderBy: { createdAt: 'asc' },
  });
  if (drops.length === 0) return false;
  const { userId } = drops[0];
  const where = { userId_periodKey: { userId, periodKey: `reversal:${paymentKey}` } };
  const row = await tx.threadDrop.findUnique({ where });
  const target = Math.round(drops.reduce((sum, d) => sum + d.threads, 0) * fraction);
  const delta = target + (row?.threads ?? 0);
  if (delta === 0) return true;

  let shortfall = row?.shortfallThreads ?? 0;
  let balanceChange: number;
  if (delta > 0) {
    // Locked so a gift sent at the same moment cannot spend what we take.
    const [user] = await tx.$queryRaw<{ threadBalance: number }[]>`
      SELECT "threadBalance" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const taken = Math.min(delta, Math.max(0, user?.threadBalance ?? 0));
    shortfall += delta - taken;
    balanceChange = -taken;
  } else {
    const forgiven = Math.min(shortfall, -delta);
    shortfall -= forgiven;
    balanceChange = -delta - forgiven;
  }
  if (balanceChange !== 0) {
    await tx.user.updateMany({ where: { id: userId }, data: { threadBalance: { increment: balanceChange } } });
  }
  const data = { threads: -target, shortfallThreads: shortfall };
  await tx.threadDrop.upsert({
    where,
    create: { ...where.userId_periodKey, ...data, reason: 'plus_reversal', paymentKey },
    update: data,
  });
  await tx.threadDrop.updateMany({
    where: { paymentKey, threads: { gt: 0 } },
    data: { reversedAt: fraction > 0 ? new Date() : null },
  });
  await flagGiftedShortfall(tx, {
    buyerId: userId,
    paymentKey,
    since: drops[0].createdAt,
    shortfallThreads: shortfall,
    reason: 'Gifts paid for with a Plus drop that was later refunded or disputed',
  });
  logger.info(`Plus drop reversal ${paymentKey}: user=${userId}, change=${balanceChange}, shortfall=${shortfall}`);
  return true;
}
