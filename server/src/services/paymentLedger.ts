import { prisma } from '../utils/prisma';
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
    const holder = await tx.user.findUnique({ where: { id: held.userId }, select: { id: true } });
    if (holder) {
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
  input: { creatorId: string; paymentKey: string; reason: string; amountCents: number; threads?: number },
): Promise<void> {
  const { creatorId, paymentKey, reason, amountCents, threads = 0 } = input;
  await lockKey(tx, `payout:${creatorId}`);
  const where = { creatorId_paymentKey: { creatorId, paymentKey } };
  const row = await tx.payoutReviewFlag.findUnique({ where });
  if (amountCents <= 0) {
    if (row?.status !== 'OPEN') return;
    await tx.payoutReviewFlag.update({ where, data: { status: 'CLEARED', resolvedAt: new Date() } });
  } else if (!row) {
    await tx.payoutReviewFlag.create({ data: { creatorId, paymentKey, reason, amountCents, threads } });
  } else {
    if (row.status === 'RESOLVED' && amountCents <= row.amountCents) return;
    await tx.payoutReviewFlag.update({
      where,
      data: { reason, amountCents, threads, status: 'OPEN', resolvedAt: null, resolvedBy: null },
    });
  }
  await syncPayoutReview(tx, creatorId);
}

/**
 * Threads this buyer had already spent from a reversed purchase went to
 * creators as gifts. Flag the newest gifts since the purchase until the
 * shortfall is covered, and clear creators who no longer owe a share.
 */
export async function flagGiftedShortfall(
  tx: Tx,
  input: { buyerId: string; paymentKey: string; since: Date; shortfallThreads: number; reason: string },
): Promise<string[]> {
  const owed = new Map<string, number>();
  let left = input.shortfallThreads;
  if (left > 0) {
    const gifts = await tx.gift.findMany({
      where: { senderId: input.buyerId, createdAt: { gte: input.since } },
      orderBy: { createdAt: 'desc' },
      select: { creatorId: true, threads: true },
    });
    for (const gift of gifts) {
      if (left <= 0) break;
      const share = Math.min(left, gift.threads);
      owed.set(gift.creatorId, (owed.get(gift.creatorId) ?? 0) + share);
      left -= share;
    }
  }
  const before = await tx.payoutReviewFlag.findMany({
    where: { paymentKey: input.paymentKey },
    select: { creatorId: true },
  });
  // Sorted, so two refunds touching the same creators cannot deadlock.
  for (const creatorId of [...new Set([...owed.keys(), ...before.map((f) => f.creatorId)])].sort()) {
    const threads = owed.get(creatorId) ?? 0;
    await flagCreatorForReview(tx, {
      creatorId,
      paymentKey: input.paymentKey,
      reason: input.reason,
      threads,
      amountCents: threadsToCents(threads),
    });
  }
  return [...owed.keys()];
}
