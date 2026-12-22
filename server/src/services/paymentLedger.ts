import { prisma } from '../utils/prisma';
import { env } from '../config/env';
import { AppError } from '../middleware/error';
import { threadsToCents } from '../utils/revenue';

// ─── Shared payment records ───────────────────────────────────────────────
//
// Small helpers every payment path uses (coins, Plus, gifts, memberships).
// They all take the caller's transaction client, so the record and whatever it
// guards commit or roll back together. Each one is safe to run again.

export type PaymentProvider = 'STRIPE' | 'APPLE_IAP';
/** The client inside prisma.$transaction(async (tx) => …). */
export type Tx = Omit<typeof prisma, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;

/** The one spelling of an Apple payment key, shared by every table. */
export const applePaymentKey = (transactionId: string) => `apple_${transactionId}`;

/**
 * Serialize everything that touches one payment (or one creator's flags) until
 * the transaction ends. Needed because a refund can arrive before the row it
 * belongs to exists, so there is nothing to lock yet.
 */
export async function lockKey(tx: Tx, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** Held while a buyer's Threads, shortfall or gift flags are worked out. Taken after payment and Plus locks. */
export const buyerLock = (userId: string) => `buyer:${userId}`;

/** Deleted accounts keep their row, so a missing row is not the only sign. */
export async function accountIsGone(tx: Tx, userId: string): Promise<boolean> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { deletedAt: true } });
  return !user || !!user.deletedAt;
}

/** App Store test purchases cost nothing, so in production nothing they buy is money. */
export const isTestMoney = (environment?: string | null) =>
  env.NODE_ENV === 'production' && !!environment && environment !== 'Production';

export interface PaymentReversalInput {
  /** Stable per provider object: `refund_<chargeId>`, the dispute id, or `apple_<transactionId>`. */
  reversalId: string;
  paymentKey: string;
  provider: PaymentProvider;
  kind: 'REFUND' | 'DISPUTE';
  /** OPEN = dispute undecided, FINAL = money gone, CLEARED = dispute won / refund undone. */
  status: 'OPEN' | 'FINAL' | 'CLEARED';
  /** Cumulative for this object (Stripe charge.amount_refunded / dispute.amount). Omit = everything. */
  amountCents?: number;
  /** Stripe event.created or Apple signedDate; an older event never undoes a newer one. */
  occurredAt: Date;
}

/** Store the latest known state of a refund or dispute. */
export async function recordPaymentReversal(tx: Tx, input: PaymentReversalInput): Promise<void> {
  await lockKey(tx, `payment:${input.paymentKey}`);
  const row = await tx.paymentReversal.findUnique({ where: { id: input.reversalId } });
  if (row && row.paymentKey !== input.paymentKey) {
    throw new Error(`Reversal ${input.reversalId} already belongs to another payment`);
  }

  const amountCents = input.amountCents ?? null;
  if (!row) {
    await tx.paymentReversal.create({
      data: {
        id: input.reversalId,
        paymentKey: input.paymentKey,
        provider: input.provider,
        kind: input.kind,
        status: input.status,
        amountCents,
        lastEventAt: input.occurredAt,
      },
    });
    return;
  }

  if (input.occurredAt < row.lastEventAt) return;
  // Stripe timestamps are whole seconds: on a tie keep the more settled state
  // and the larger cumulative amount.
  const tie = input.occurredAt.getTime() === row.lastEventAt.getTime();
  if (tie && row.status !== 'OPEN' && input.status === 'OPEN') return;
  const keepLarger = tie && row.amountCents !== null && amountCents !== null;
  await tx.paymentReversal.update({
    where: { id: row.id },
    data: {
      status: input.status,
      amountCents: keepLarger ? Math.max(row.amountCents!, amountCents!) : amountCents,
      lastEventAt: input.occurredAt,
    },
  });
}

/**
 * How much of a payment is currently taken back, 0 to 1. Refunds and disputes
 * on the same payment add up. An unknown total counts any reversal as full.
 */
export async function reversedFraction(tx: Tx, paymentKey: string, totalCents: number): Promise<number> {
  const rows = await tx.paymentReversal.findMany({
    where: { paymentKey, status: { in: ['OPEN', 'FINAL'] } },
    select: { amountCents: true },
  });
  if (rows.length === 0) return 0;
  if (totalCents <= 0 || rows.some((r) => r.amountCents === null)) return 1;
  return Math.min(1, rows.reduce((sum, r) => sum + r.amountCents!, 0) / totalCents);
}

export interface AppleClaimInput {
  originalTransactionId: string;
  userId: string;
  creatorId?: string | null;
  productId?: string;
  environment?: string;
}

/**
 * Tie an Apple purchase lineage to one account. Call with VERIFIED transaction
 * data only. Throws 409 APPLE_PURCHASE_IN_USE when another live account holds
 * it; a deleted account's claim is taken over, so re-registering can restore.
 */
export async function claimAppleTransaction(tx: Tx, input: AppleClaimInput): Promise<void> {
  const { originalTransactionId, userId } = input;
  await lockKey(tx, `apple-claim:${originalTransactionId}`);
  const held = await tx.appleTransactionBinding.findUnique({ where: { originalTransactionId } });
  if (held && held.userId !== userId) {
    if (!(await accountIsGone(tx, held.userId))) {
      throw new AppError(409, 'This purchase is already linked to another account.')
        .withCode('APPLE_PURCHASE_IN_USE');
    }
  }
  const data = {
    userId,
    creatorId: input.creatorId,
    productId: input.productId,
    environment: input.environment,
  };
  await tx.appleTransactionBinding.upsert({
    where: { originalTransactionId },
    create: { originalTransactionId, ...data },
    update: data,
  });
}

export interface CreatorEarningInput {
  /** `stripe_invoice_<id>` | `apple_<transactionId>` | `seat_<sessionId>` */
  sourceKey: string;
  creatorId: string;
  userId?: string | null;
  provider: PaymentProvider;
  kind: 'membership' | 'seat_gift';
  amountCents: number;
  paymentKey?: string | null;
}

/** Credit a creator's totalEarnings once per payment. Returns false on a repeat. */
export async function creditCreatorEarning(tx: Tx, input: CreatorEarningInput): Promise<boolean> {
  // createMany + skipDuplicates, because a caught P2002 would still abort the
  // surrounding Postgres transaction.
  const { count } = await tx.creatorEarning.createMany({ data: [input], skipDuplicates: true });
  if (count === 0) return false;
  await tx.creatorProfile.update({
    where: { id: input.creatorId },
    data: { totalEarnings: { increment: input.amountCents } },
  });
  return true;
}

// ─── Payout review ────────────────────────────────────────────────────────

/** Copy the creator's open flags onto their PENDING payout request, if any. */
export async function syncPayoutReview(tx: Tx, creatorId: string): Promise<void> {
  const review = await openPayoutReview(tx, creatorId);
  await tx.payoutRequest.updateMany({
    where: { creatorId, status: 'PENDING' },
    data: review,
  });
}

/**
 * What an admin must look at before paying this creator. Spread the result
 * into payoutRequest.create so a new request starts with the right flags, and
 * call it again when marking one PAID: a refund may have landed in between.
 */
export async function openPayoutReview(
  tx: Tx,
  creatorId: string,
): Promise<{ needsReview: boolean; reviewAmountCents: number; reviewReason: string | null }> {
  await lockKey(tx, `payout:${creatorId}`);
  const flags = await tx.payoutReviewFlag.findMany({
    where: { creatorId, status: 'OPEN' },
    orderBy: { createdAt: 'asc' },
    select: { amountCents: true, reason: true },
  });
  return {
    needsReview: flags.length > 0,
    reviewAmountCents: flags.reduce((sum, f) => sum + f.amountCents, 0),
    reviewReason: flags.length ? [...new Set(flags.map((f) => f.reason))].join('; ') : null,
  };
}

/**
 * Set how much of a creator's earnings came from one reversed payment.
 * `amountCents: 0` clears the flag. An admin's RESOLVED decision stands unless
 * the amount grows.
 */
export async function flagCreatorForReview(
  tx: Tx,
  input: { creatorId: string; paymentKey: string; reason: string; amountCents: number; threads?: number; buyerId?: string },
): Promise<void> {
  const { creatorId, paymentKey, reason, amountCents, threads = 0, buyerId } = input;
  await lockKey(tx, `payout:${creatorId}`);
  const where = { creatorId_paymentKey: { creatorId, paymentKey } };
  const row = await tx.payoutReviewFlag.findUnique({ where });
  if (amountCents <= 0) {
    if (row?.status !== 'OPEN') return;
    await tx.payoutReviewFlag.update({ where, data: { status: 'CLEARED', resolvedAt: new Date() } });
  } else if (!row) {
    await tx.payoutReviewFlag.create({ data: { creatorId, paymentKey, buyerId, reason, amountCents, threads } });
  } else {
    if (row.status === 'RESOLVED' && amountCents <= row.amountCents) return;
    await tx.payoutReviewFlag.update({
      where,
      data: { reason, amountCents, threads, status: 'OPEN', resolvedAt: null, resolvedBy: null },
    });
  }
  await syncPayoutReview(tx, creatorId);
}

interface BuyerPayment {
  paymentKey: string;
  createdAt: Date;
  /** Threads from this payment that were spent but not (or no longer) paid for. */
  owed: number;
  reason: string;
}

/** This person's payments whose Threads are not covered by money, fully or in part. */
async function unpaidPayments(tx: Tx, buyerId: string): Promise<BuyerPayment[]> {
  const out: BuyerPayment[] = [];
  const testReason = 'Gifts paid for with App Store test purchases';

  for (const p of await tx.threadPurchase.findMany({ where: { userId: buyerId, paymentKey: { not: null } } })) {
    const test = isTestMoney(p.environment);
    if (!test && p.reversedThreads === 0) continue;
    out.push({
      paymentKey: p.paymentKey!,
      createdAt: p.createdAt,
      // Test coins are owed in full, less what a reversal really took back.
      owed: test ? p.threads - p.reversedThreads + p.shortfallThreads : p.shortfallThreads,
      reason: test ? testReason : 'Gifts paid for with a purchase that was later refunded or disputed',
    });
  }

  const drops = await tx.threadDrop.findMany({
    where: { userId: buyerId, paymentKey: { not: null } },
    orderBy: { createdAt: 'asc' },
  });
  for (const paymentKey of new Set(drops.map((d) => d.paymentKey!))) {
    const rows = drops.filter((d) => d.paymentKey === paymentKey);
    const minted = rows.filter((d) => d.threads > 0);
    // One row per payment holds what was reversed, as a negative number.
    const reversal = rows.find((d) => d.periodKey === `reversal:${paymentKey}`);
    const reversed = -(reversal?.threads ?? 0);
    const shortfall = reversal?.shortfallThreads ?? 0;
    const test = minted.some((d) => isTestMoney(d.environment));
    if (minted.length === 0 || (!test && reversed === 0)) continue;
    out.push({
      paymentKey,
      createdAt: minted[0].createdAt,
      owed: test ? minted.reduce((sum, d) => sum + d.threads, 0) - reversed + shortfall : shortfall,
      reason: test ? testReason : 'Gifts paid for with a Plus drop that was later refunded or disputed',
    });
  }
  return out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * Of these people, who may have gifted Threads nobody paid for? Cheap check
 * before flagGiftedShortfall, which every gift would otherwise have to run.
 */
export async function withUnpaidThreads(tx: Tx, userIds: string[], what: 'any' | 'test' = 'any'): Promise<string[]> {
  const kinds = [
    ...(what === 'any' ? [{ shortfallThreads: { gt: 0 } }] : []),
    ...(env.NODE_ENV === 'production' ? [{ environment: { not: 'Production' } }] : []),
  ];
  if (kinds.length === 0) return [];
  const where = { userId: { in: userIds }, OR: kinds };
  const select = { userId: true };
  const rows = [
    ...(await tx.threadPurchase.findMany({ where, select, distinct: ['userId'] })),
    ...(await tx.threadDrop.findMany({ where, select, distinct: ['userId'] })),
  ];
  return [...new Set(rows.map((r) => r.userId))];
}

/**
 * Threads this buyer spent but never (or no longer) paid for went to creators
 * as gifts. Work out who got them, across all of the buyer's payments at once:
 * Threads are interchangeable, so one refund can be met from another
 * purchase's coins, and no gift may be counted twice.
 *
 * A creator already flagged for a payment stays the one flagged for it; the
 * rest goes to the newest gifts not yet spoken for, never to gifts older than
 * the first such payment. Returns the flagged creators per payment.
 */
export async function flagGiftedShortfall(tx: Tx, buyerId: string): Promise<Map<string, string[]>> {
  await lockKey(tx, buyerLock(buyerId));
  const payments = await unpaidPayments(tx, buyerId);
  const flags = await tx.payoutReviewFlag.findMany({ where: { buyerId } });
  const owing = payments.filter((p) => p.owed > 0);
  if (owing.length === 0 && flags.length === 0) return new Map();

  const gifts = owing.length
    ? await tx.gift.findMany({
        where: { senderId: buyerId, createdAt: { gte: payments[0].createdAt } },
        orderBy: { createdAt: 'desc' },
        select: { creatorId: true, threads: true },
      })
    : [];
  const free = new Map<string, number>();
  for (const g of gifts) free.set(g.creatorId, (free.get(g.creatorId) ?? 0) + g.threads);

  const plan = owing.map((p) => ({ ...p, left: p.owed, share: new Map<string, number>() }));
  const assign = (p: (typeof plan)[number], limit: (creatorId: string) => number) => {
    for (const { creatorId, threads } of gifts) {
      const n = Math.min(p.left, threads, free.get(creatorId)!, limit(creatorId));
      if (n <= 0) continue;
      p.share.set(creatorId, (p.share.get(creatorId) ?? 0) + n);
      free.set(creatorId, free.get(creatorId)! - n);
      p.left -= n;
    }
  };
  for (const p of plan) {
    const held = new Map(
      flags.filter((f) => f.paymentKey === p.paymentKey && f.status !== 'CLEARED').map((f) => [f.creatorId, f.threads]),
    );
    assign(p, (creatorId) => (held.get(creatorId) ?? 0) - (p.share.get(creatorId) ?? 0));
  }
  for (const p of plan) assign(p, () => Infinity);

  const changes = [
    ...plan.flatMap((p) => [...p.share].map(([creatorId, threads]) => ({ creatorId, threads, ...p }))),
    ...flags
      .filter((f) => !plan.some((p) => p.paymentKey === f.paymentKey && p.share.has(f.creatorId)))
      .map((f) => ({ creatorId: f.creatorId, threads: 0, paymentKey: f.paymentKey, reason: f.reason })),
  ];
  // Sorted, so two refunds touching the same creators cannot deadlock.
  changes.sort((a, b) => (a.creatorId < b.creatorId ? -1 : a.creatorId > b.creatorId ? 1 : 0));
  for (const { creatorId, paymentKey, reason, threads } of changes) {
    await flagCreatorForReview(tx, {
      creatorId, paymentKey, buyerId, reason, threads, amountCents: threadsToCents(threads),
    });
  }
  return new Map(plan.map((p) => [p.paymentKey, [...p.share.keys()]]));
}

/**
 * Hand Threads back to someone (a pool that fell short, a dispute they won).
 * What they still owe on refunded payments is settled first; the rest lands
 * on the balance. Returns the change to the balance. Follow it with
 * flagGiftedShortfall, since a smaller debt can clear a creator.
 */
export async function returnThreads(tx: Tx, userId: string, threads: number): Promise<number> {
  await lockKey(tx, buyerLock(userId));
  let left = threads;
  const query = { where: { userId, shortfallThreads: { gt: 0 } }, orderBy: { createdAt: 'asc' as const } };
  for (const row of await tx.threadPurchase.findMany(query)) {
    const n = Math.min(left, row.shortfallThreads);
    if (n > 0) await tx.threadPurchase.update({ where: { id: row.id }, data: { shortfallThreads: { decrement: n } } });
    left -= n;
  }
  for (const row of await tx.threadDrop.findMany(query)) {
    const n = Math.min(left, row.shortfallThreads);
    if (n > 0) await tx.threadDrop.update({ where: { id: row.id }, data: { shortfallThreads: { decrement: n } } });
    left -= n;
  }
  if (left > 0) await tx.user.updateMany({ where: { id: userId }, data: { threadBalance: { increment: left } } });
  return left;
}
