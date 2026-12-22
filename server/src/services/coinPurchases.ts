import { prisma } from '../utils/prisma';
import { AppError } from '../middleware/error';
import { logger } from '../utils/logger';
import {
  buyerLock,
  flagGiftedShortfall,
  lockKey,
  recordPaymentReversal,
  returnThreads,
  reversedFraction,
  type PaymentProvider,
  type PaymentReversalInput,
  type Tx,
} from './paymentLedger';

// ─── Coin purchases ───────────────────────────────────────────────────────
//
// The only two places bought Threads enter or leave a balance. The purchase
// row and the balance change share one transaction, and the unique
// ThreadPurchase.paymentKey is what makes a repeat harmless.

export interface CreditCoinInput {
  userId: string;
  threads: number;
  /** What the buyer paid. 0 when unknown (Apple). */
  amountCents: number;
  provider: PaymentProvider;
  /** Stripe payment intent id (session id if there is none), or applePaymentKey(transactionId). */
  paymentKey: string;
  productId?: string;
  environment?: string;
}

export interface CreditCoinResult {
  /** True when this payment was already credited to this same account. */
  duplicate: boolean;
  purchaseId: string;
  /** What this payment is worth now: less than bought if some was refunded. */
  threads: number;
  balance: number;
}

/**
 * Credit a verified coin payment exactly once. Throws 409 PAYMENT_ALREADY_USED
 * if another account already claimed it. If the provider reported a refund
 * before this ran, the refund is applied straight away.
 */
export async function creditCoinPurchase(input: CreditCoinInput): Promise<CreditCoinResult> {
  const { userId, threads, amountCents, provider, paymentKey, productId, environment } = input;
  if (!paymentKey) throw new Error('creditCoinPurchase needs a paymentKey');
  if (!Number.isInteger(threads) || threads <= 0) throw new Error(`Invalid thread amount: ${threads}`);

  return prisma.$transaction(async (tx) => {
    await lockKey(tx, `payment:${paymentKey}`);
    const existing = await findPurchase(tx, paymentKey);
    if (existing) {
      if (existing.userId !== userId) {
        logger.warn(`Coin payment ${paymentKey} belongs to ${existing.userId}, refused for ${userId}`);
        throw new AppError(409, 'This purchase was already used on another account.')
          .withCode('PAYMENT_ALREADY_USED');
      }
      return {
        duplicate: true,
        purchaseId: existing.id,
        threads: existing.threads - existing.reversedThreads,
        balance: await balanceOf(tx, userId),
      };
    }

    // Before the balance row, the order everything else takes them in.
    await lockKey(tx, buyerLock(userId));
    const purchase = await tx.threadPurchase.create({
      data: {
        userId,
        threads,
        amountCents,
        provider,
        paymentKey,
        stripePaymentId: paymentKey,
        productId,
        environment,
      },
    });
    await tx.user.update({ where: { id: userId }, data: { threadBalance: { increment: threads } } });
    const { reversedThreads } = await settle(tx, paymentKey);
    return { duplicate: false, purchaseId: purchase.id, threads: threads - reversedThreads, balance: await balanceOf(tx, userId) };
  });
}

export interface ReverseCoinResult {
  /** False when no coin purchase has this key (yet): it may be another product. */
  found: boolean;
  userId?: string;
  /** Change to the buyer's balance made by this call; negative = taken back. */
  balanceChange: number;
  /** Totals for the purchase after this call. */
  reversedThreads: number;
  shortfallThreads: number;
  status?: string;
  /** Creators whose payouts now need an admin's look. */
  flaggedCreatorIds: string[];
}

/**
 * Apply a refund, dispute or revocation to a coin purchase, or undo one
 * (`status: 'CLEARED'`). Safe to repeat and to receive out of order: the
 * event is stored first, then the purchase is brought in line with the total.
 */
export async function reverseCoinPurchase(input: PaymentReversalInput): Promise<ReverseCoinResult> {
  const result = await prisma.$transaction(async (tx) => {
    await recordPaymentReversal(tx, input);
    return settle(tx, input.paymentKey);
  });
  if (result.found) {
    logger.info(
      `Coin ${input.kind} ${input.status} on ${input.paymentKey}: user=${result.userId}, ` +
        `change=${result.balanceChange}, shortfall=${result.shortfallThreads}`,
    );
  }
  return result;
}

async function balanceOf(tx: Tx, userId: string): Promise<number> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { threadBalance: true } });
  return user?.threadBalance ?? 0;
}

/**
 * The purchase this payment made. The server version before payment keys wrote
 * only stripePaymentId, and can still be running while this one starts, so a
 * row it left without a key is given one here. Caller holds the payment lock.
 */
async function findPurchase(tx: Tx, paymentKey: string) {
  const keyed = await tx.threadPurchase.findUnique({ where: { paymentKey } });
  if (keyed) return keyed;
  const unkeyed = await tx.threadPurchase.findFirst({
    where: { stripePaymentId: paymentKey, paymentKey: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!unkeyed) return null;
  const provider = paymentKey.startsWith('apple_') ? 'APPLE_IAP' : 'STRIPE';
  return tx.threadPurchase.update({ where: { id: unkeyed.id }, data: { paymentKey, provider } });
}

/** Bring a purchase in line with its PaymentReversal rows. Caller holds the payment lock. */
async function settle(tx: Tx, paymentKey: string): Promise<ReverseCoinResult> {
  const found = await findPurchase(tx, paymentKey);
  if (!found) {
    return { found: false, balanceChange: 0, reversedThreads: 0, shortfallThreads: 0, flaggedCreatorIds: [] };
  }
  const { userId } = found;
  await lockKey(tx, buyerLock(userId));
  // Read again: a pool paying Threads back may just have lowered the shortfall.
  const purchase = await tx.threadPurchase.findUniqueOrThrow({ where: { paymentKey } });
  const fraction = await reversedFraction(tx, paymentKey, purchase.amountCents);
  const target = Math.round(purchase.threads * fraction);
  const delta = target - purchase.reversedThreads;

  let shortfall = purchase.shortfallThreads;
  let balanceChange = 0;
  let giveBack = 0;
  if (delta > 0) {
    // Lock the row so a gift sent at the same moment cannot spend what we are
    // about to take. Missing row = deleted account: all of it is shortfall.
    const [row] = await tx.$queryRaw<{ threadBalance: number }[]>`
      SELECT "threadBalance" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const taken = Math.min(delta, Math.max(0, row?.threadBalance ?? 0));
    shortfall += delta - taken;
    balanceChange = -taken;
    if (taken > 0) await tx.user.update({ where: { id: userId }, data: { threadBalance: { decrement: taken } } });
  } else if (delta < 0) {
    // Forgive the shortfall first; only Threads really taken are given back.
    const forgiven = Math.min(shortfall, -delta);
    shortfall -= forgiven;
    giveBack = -delta - forgiven;
  }

  const openDispute = await tx.paymentReversal.count({
    where: { paymentKey, kind: 'DISPUTE', status: 'OPEN' },
  });
  const status = openDispute
    ? 'disputed'
    : fraction >= 1
      ? 'refunded'
      : fraction > 0
        ? 'partially_refunded'
        : 'completed';
  await tx.threadPurchase.update({
    where: { id: purchase.id },
    data: {
      status,
      reversedThreads: target,
      shortfallThreads: shortfall,
      reversedAt: fraction > 0 ? (purchase.reversedAt ?? new Date()) : null,
    },
  });

  if (giveBack > 0) balanceChange = await returnThreads(tx, userId, giveBack);
  const flaggedCreatorIds = delta !== 0 ? (await flagGiftedShortfall(tx, userId)).get(paymentKey) ?? [] : [];

  return { found: true, userId, balanceChange, reversedThreads: target, shortfallThreads: shortfall, status, flaggedCreatorIds };
}
