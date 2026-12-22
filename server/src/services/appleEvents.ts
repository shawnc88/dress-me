import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { AppError } from '../middleware/error';
import {
  assertAppleTransactionAllowed,
  type VerifiedAppleNotification,
  type VerifiedAppleTransaction,
} from './appleIap';
import { reverseCoinPurchase } from './coinPurchases';
import { activateMembership, settleEntitlements } from './entitlements';
import {
  accountIsGone,
  applePaymentKey,
  claimAppleTransaction,
  isTestMoney,
  lockKey,
  reversedFraction,
  type Tx,
} from './paymentLedger';
import {
  activateApplePlus,
  grantApplePlusDrop,
  handlePlusAppleStatus,
  invalidatePlus,
  isApplePlusProduct,
} from './plus';

// ─── Apple purchases: server notifications and restore ────────────────────
//
// Everything here takes transactions already verified by services/appleIap.
// Both entrances share one activation path, so a restore and a notification
// for the same payment always agree. Errors propagate: the webhook turns them
// into a retry, restore into a message.

// ─── Apple IAP product → tier mapping ──
// Must stay in sync with PRODUCT_TIER_MAP in client/src/services/iap.ts.
// The bwm_* generation has matching IDs/names/prices (Supporter $4.99 /
// VIP $19.99 / Inner Circle $39.99). The un-prefixed legacy products had
// crossed IDs and prices ($44.99 Inner Circle lived under `supporter_monthly`
// and vice versa; Apple never allowed renaming an ID) and were removed from
// sale after the Guideline 3.0 rejection — their entries stay so any historical
// transaction still resolves, and their crossed tiers below are correct.
const APPLE_PRODUCT_TIER_MAP: Record<string, string> = {
  'bwm2_supporter_monthly': 'SUPPORTER',
  'bwm2_supporter_yearly': 'SUPPORTER',
  'bwm2_vip_monthly': 'VIP',
  'bwm2_vip_yearly': 'VIP',
  'bwm2_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm2_inner_circle_yearly': 'INNER_CIRCLE',
  // Membership slot groups (bwm_s2..s5): identical products in additional ASC
  // subscription groups. Apple allows ONE active sub per group per Apple ID,
  // so extra identical groups let a fan hold memberships to multiple creators
  // at once. Same tiers/prices as bwm2; the client assigns slots.
  'bwm_s2_supporter_monthly': 'SUPPORTER',
  'bwm_s2_supporter_yearly': 'SUPPORTER',
  'bwm_s2_vip_monthly': 'VIP',
  'bwm_s2_vip_yearly': 'VIP',
  'bwm_s2_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s2_inner_circle_yearly': 'INNER_CIRCLE',
  'bwm_s3_supporter_monthly': 'SUPPORTER',
  'bwm_s3_supporter_yearly': 'SUPPORTER',
  'bwm_s3_vip_monthly': 'VIP',
  'bwm_s3_vip_yearly': 'VIP',
  'bwm_s3_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s3_inner_circle_yearly': 'INNER_CIRCLE',
  'bwm_s4_supporter_monthly': 'SUPPORTER',
  'bwm_s4_supporter_yearly': 'SUPPORTER',
  'bwm_s4_vip_monthly': 'VIP',
  'bwm_s4_vip_yearly': 'VIP',
  'bwm_s4_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s4_inner_circle_yearly': 'INNER_CIRCLE',
  'bwm_s5_supporter_monthly': 'SUPPORTER',
  'bwm_s5_supporter_yearly': 'SUPPORTER',
  'bwm_s5_vip_monthly': 'VIP',
  'bwm_s5_vip_yearly': 'VIP',
  'bwm_s5_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_s5_inner_circle_yearly': 'INNER_CIRCLE',
  // bwm_* generation (wedged ASC group, never sold — kept for safety)
  'bwm_supporter_monthly': 'SUPPORTER',
  'bwm_supporter_yearly': 'SUPPORTER',
  'bwm_vip_monthly': 'VIP',
  'bwm_vip_yearly': 'VIP',
  'bwm_inner_circle_monthly': 'INNER_CIRCLE',
  'bwm_inner_circle_yearly': 'INNER_CIRCLE',
  // Legacy crossed products — do not "correct" these
  'supporter_monthly': 'INNER_CIRCLE',
  'supporter_yearly': 'INNER_CIRCLE',
  'vip_monthly': 'VIP',
  'vip_yearly': 'VIP',
  'inner_circle_monthly': 'SUPPORTER',
  'inner_circle_yearly': 'SUPPORTER',
};

/** US App Store prices in cents, monthly and yearly. */
const APPLE_LIST_PRICE: Record<string, [number, number]> = {
  SUPPORTER: [499, 4999],
  VIP: [1999, 19999],
  INNER_CIRCLE: [3999, 39999],
};

/**
 * What Apple sold this membership for. Never the creator's own tier price:
 * Apple's products have fixed prices. Other currencies count as the US price.
 */
function appleGrossCents(txn: VerifiedAppleTransaction, tierName: string): number {
  if (txn.currency === 'USD' && txn.price !== undefined) return Math.round(txn.price / 10);
  return APPLE_LIST_PRICE[tierName][txn.productId.endsWith('_yearly') ? 1 : 0];
}

/** 'ignored' = genuine, but nothing here can ever act on it. */
export type EventOutcome = 'processed' | 'ignored';

const REVERSALS = ['REFUND', 'REVOKE', 'REFUND_REVERSED'];

function isPayment(n: VerifiedAppleNotification): boolean {
  return (
    ['SUBSCRIBED', 'DID_RENEW', 'OFFER_REDEEMED'].includes(n.notificationType) ||
    // An upgrade is charged and takes effect at once. A downgrade waits for
    // the next renewal, whose own transaction then names the new product.
    (n.notificationType === 'DID_CHANGE_RENEWAL_PREF' && n.subtype === 'UPGRADE')
  );
}

interface AppleOwner {
  userId: string;
  creatorId?: string;
  /** Named by the token this member registered before buying, not by an earlier record. */
  byToken: boolean;
}

async function findIssuedToken(token: string, plus: boolean): Promise<{ userId: string; creatorId?: string } | null> {
  const issued = await prisma.appleAccountToken.findUnique({ where: { token: token.toLowerCase() } });
  if (issued) return plus === !issued.creatorId ? { userId: issued.userId, creatorId: issued.creatorId ?? undefined } : null;
  // Only on the row: written by the server version before the token table.
  const where = { appleAccountToken: token };
  return plus
    ? prisma.subscription.findUnique({ where, select: { userId: true } })
    : prisma.fanSubscription.findUnique({ where, select: { userId: true, creatorId: true } });
}

/**
 * Remember what an Apple purchase is about to be for. Each attempt gets its
 * own row, so starting a second one cannot orphan a first that is still
 * waiting for approval.
 */
export async function issueAppleToken(token: string, userId: string, creatorId: string | null): Promise<void> {
  const row = { token: token.toLowerCase(), userId, creatorId };
  await prisma.appleAccountToken.createMany({ data: [row], skipDuplicates: true });
  const saved = await prisma.appleAccountToken.findUnique({ where: { token: row.token } });
  if (saved?.userId !== userId || saved.creatorId !== creatorId) {
    throw new AppError(409, 'Please start this purchase again.').withCode('TOKEN_IN_USE');
  }
}

/**
 * Who a transaction belongs to: the /prepare-iap token Apple signed into it,
 * then the membership it already backs, then the recorded claim (all that is
 * left after an account was deleted and made again).
 */
async function findOwner(txn: VerifiedAppleTransaction): Promise<AppleOwner | null> {
  const plus = isApplePlusProduct(txn.productId);
  if (txn.appAccountToken) {
    const issued = await findIssuedToken(txn.appAccountToken, plus);
    // Renewals keep the token they were bought with, so after an account is
    // deleted the claim says who has the subscription now.
    if (issued && !(await accountIsGone(prisma, issued.userId))) return { ...issued, byToken: true };
  }
  const claim = await prisma.appleTransactionBinding.findUnique({
    where: { originalTransactionId: txn.originalTransactionId },
  });
  if (plus) {
    const row = claim ?? (await prisma.subscription.findFirst({
      where: { providerSubscriptionId: txn.originalTransactionId, tier: 'PLUS' },
      select: { userId: true },
    }));
    return row && { userId: row.userId, byToken: false };
  }
  const row = await prisma.fanSubscription.findFirst({
    where: {
      providerSubscriptionId: txn.originalTransactionId,
      provider: 'APPLE_IAP',
      ...(claim ? { userId: claim.userId } : {}),
    },
    orderBy: { currentPeriodEnd: 'desc' },
    select: { userId: true, creatorId: true },
  });
  if (row) return { ...row, byToken: false };
  return claim && { userId: claim.userId, creatorId: claim.creatorId ?? undefined, byToken: false };
}

/**
 * One Apple ID can lapse on one account and later buy from another; Apple
 * keeps the same lineage. The signed token proves who bought this time, so an
 * account with nothing live left on the lineage gives it up.
 */
async function releaseLapsedClaim(tx: Tx, originalTransactionId: string, userId: string): Promise<void> {
  await lockKey(tx, `apple-claim:${originalTransactionId}`);
  const held = await tx.appleTransactionBinding.findUnique({ where: { originalTransactionId } });
  if (!held || held.userId === userId) return;
  const live = {
    userId: held.userId,
    providerSubscriptionId: originalTransactionId,
    status: { in: ['ACTIVE' as const, 'PAST_DUE' as const] },
    currentPeriodEnd: { gt: new Date() },
  };
  const inUse = (await tx.fanSubscription.count({ where: live })) + (await tx.subscription.count({ where: live }));
  if (inUse === 0) await tx.appleTransactionBinding.delete({ where: { originalTransactionId } });
}

/** Activate a verified, allowed subscription payment for its owner. Returns what it supports. */
async function activateApple(txn: VerifiedAppleTransaction, owner: AppleOwner): Promise<string> {
  const { originalTransactionId, productId, environment } = txn;
  const { userId } = owner;
  const claim = async (tx: Tx, creatorId?: string) => {
    if (owner.byToken) {
      await releaseLapsedClaim(tx, originalTransactionId, userId);
      await tx.appleAccountToken.updateMany({
        where: { token: txn.appAccountToken!.toLowerCase() },
        data: { originalTransactionId },
      });
    }
    await claimAppleTransaction(tx, { originalTransactionId, userId, creatorId, productId, environment });
    // Whoever had it before (a deleted account) no longer does.
    const lost = {
      where: {
        providerSubscriptionId: originalTransactionId,
        userId: { not: userId },
        status: { in: ['ACTIVE' as const, 'PAST_DUE' as const] },
      },
      data: { status: 'CANCELED' as const },
    };
    await tx.fanSubscription.updateMany({ ...lost, data: { ...lost.data, endsAt: new Date() } });
    await tx.subscription.updateMany(lost);
  };

  if (isApplePlusProduct(productId)) {
    await prisma.$transaction(async (tx) => {
      await claim(tx);
      await activateApplePlus(tx, userId, txn);
    });
    invalidatePlus(userId);
    return 'plus';
  }

  const tierName = APPLE_PRODUCT_TIER_MAP[productId];
  if (!tierName) throw new AppError(400, 'This purchase is not a membership.').withCode('UNKNOWN_PRODUCT');
  const { creatorId } = owner;
  const tier = creatorId
    ? await prisma.creatorTier.findUnique({ where: { creatorId_name: { creatorId, name: tierName as any } } })
    : null;
  if (!creatorId || !tier) {
    throw new AppError(404, 'We could not match this purchase to a creator. Please contact support.')
      .withCode('CREATOR_UNRESOLVED');
  }

  return prisma.$transaction(async (tx) => {
    await claim(tx, creatorId);
    const paymentKey = applePaymentKey(txn.transactionId);
    const result = await activateMembership(tx, {
      userId,
      creatorId,
      tierId: tier.id,
      provider: 'APPLE_IAP',
      providerSubscriptionId: originalTransactionId,
      periodEnd: new Date(txn.expiresDate!),
      purchasedAt: txn.purchaseDate ? new Date(txn.purchaseDate) : undefined,
      paymentKey,
      environment,
      // Test purchases move no money, so in production they earn nobody any.
      earning: isTestMoney(environment) ? null : { sourceKey: paymentKey, grossCents: appleGrossCents(txn, tierName) },
    });
    if (result.creatorId !== creatorId) {
      // An older transaction: the lineage has since moved to another creator.
      await tx.appleTransactionBinding.update({
        where: { originalTransactionId },
        data: { creatorId: result.creatorId },
      });
    }
    return result.creatorId;
  });
}

/** Refund, revocation or their undoing, whatever was bought: coins, gift code, Plus or a membership. */
async function reverseApple(n: VerifiedAppleNotification): Promise<EventOutcome> {
  const txn = n.transaction;
  const paymentKey = applePaymentKey(txn.transactionId);
  const [purchase, gift, owner] = await Promise.all([
    prisma.threadPurchase.findUnique({ where: { paymentKey }, select: { userId: true } }),
    prisma.plusGrant.findFirst({ where: { paymentKey }, select: { granterId: true } }),
    findOwner(txn),
  ]);
  const userId = purchase?.userId ?? gift?.granterId ?? owner?.userId;
  await assertAllowedFor(txn, userId, true);

  const input = {
    reversalId: paymentKey,
    paymentKey,
    provider: 'APPLE_IAP' as const,
    kind: 'REFUND' as const,
    status: n.notificationType === 'REFUND_REVERSED' ? ('CLEARED' as const) : ('FINAL' as const),
    occurredAt: new Date(n.signedDate ?? txn.signedDate ?? Date.now()),
  };
  // Records the reversal even when nothing matches yet, so a credit that
  // comes later is taken back at once.
  const coins = await reverseCoinPurchase(input);
  if (coins.found) return 'processed';

  const { found, plusUserIds } = await prisma.$transaction(async (tx) => {
    await lockKey(tx, `payment:${paymentKey}`);
    // Rows from before payments were recorded: the lineage is all we have.
    const legacy = {
      where: {
        providerSubscriptionId: txn.originalTransactionId,
        provider: 'APPLE_IAP' as const,
        lastPaymentKey: null,
      },
      data: { lastPaymentKey: paymentKey },
    };
    if (APPLE_PRODUCT_TIER_MAP[txn.productId]) await tx.fanSubscription.updateMany(legacy);
    if (isApplePlusProduct(txn.productId)) {
      await tx.subscription.updateMany({ ...legacy, where: { ...legacy.where, reversedPaymentKey: null } });
    }
    return settleEntitlements(tx, paymentKey, 0);
  });
  plusUserIds.forEach(invalidatePlus);
  logger.info(`Apple ${n.notificationType}: ${paymentKey} (${txn.productId}), found=${found}`);
  return 'processed';
}

/** Bundle, sandbox and revocation policy, judged by the account the purchase is for. */
async function assertAllowedFor(txn: VerifiedAppleTransaction, userId?: string, allowRevoked = false) {
  const user = userId
    ? await prisma.user.findUnique({ where: { id: userId }, select: { username: true } })
    : null;
  assertAppleTransactionAllowed(txn, user, { allowRevoked });
}

/** Apply a verified App Store Server Notification. Throws when Apple should send it again. */
export async function handleAppleNotification(n: VerifiedAppleNotification): Promise<EventOutcome> {
  const { notificationType, subtype, transaction: txn } = n;
  try {
    if (REVERSALS.includes(notificationType)) return await reverseApple(n);

    if (!isApplePlusProduct(txn.productId) && !APPLE_PRODUCT_TIER_MAP[txn.productId]) {
      // Coins and gift codes are delivered by the app's own signed request.
      logger.info(`Apple webhook: nothing to do for ${notificationType} on ${txn.productId}`);
      return 'ignored';
    }
    const owner = await findOwner(txn);
    if (!owner) {
      await assertAllowedFor(txn);
      // Money with nobody to give it to. The buyer may still be syncing or
      // restoring it, so have Apple send it again rather than lose it.
      if (isPayment(n)) throw new Error(`no account for ${notificationType}, txId ${txn.originalTransactionId}`);
      logger.error(`Apple webhook: no account for ${notificationType}, txId ${txn.originalTransactionId}`);
      return 'ignored';
    }
    await assertAllowedFor(txn, owner.userId);

    if (isPayment(n)) {
      if (!txn.expiresDate) {
        logger.error(`Apple webhook: ${txn.transactionId} has no expiry date`);
        return 'ignored';
      }
      await activateApple(txn, owner);
      if (isApplePlusProduct(txn.productId)) await grantApplePlusDrop(owner.userId, txn);
      logger.info(`Apple ${notificationType}: user=${owner.userId}, product=${txn.productId}`);
      return 'processed';
    }

    if (isApplePlusProduct(txn.productId)) await handlePlusAppleStatus(notificationType, subtype, txn);
    else await handleMembershipStatus(notificationType, subtype, txn);
    return 'processed';
  } catch (err) {
    // Our own refusals (policy, another account's purchase, no such creator)
    // come out the same every time; anything else deserves a retry.
    if (err instanceof AppError && err.statusCode < 500) {
      logger.error(`Apple webhook: ${notificationType} ${txn.transactionId} not applied: ${err.message}`);
      return 'ignored';
    }
    throw err;
  }
}

async function handleMembershipStatus(
  notificationType: string,
  subtype: string | undefined,
  txn: VerifiedAppleTransaction,
): Promise<void> {
  const lineage = { providerSubscriptionId: txn.originalTransactionId, provider: 'APPLE_IAP' as const };
  // A late event about an older period must not touch a renewed one.
  const notRenewed = {
    AND: [
      txn.expiresDate ? { OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lte: new Date(txn.expiresDate) } }] } : {},
      txn.purchaseDate ? { OR: [{ lastPurchaseAt: null }, { lastPurchaseAt: { lte: new Date(txn.purchaseDate) } }] } : {},
    ],
  };
  switch (notificationType) {
    case 'DID_CHANGE_RENEWAL_STATUS':
      if (subtype === 'AUTO_RENEW_DISABLED' || subtype === 'AUTO_RENEW_ENABLED') {
        await prisma.fanSubscription.updateMany({
          where: lineage,
          data: { cancelAtPeriodEnd: subtype === 'AUTO_RENEW_DISABLED' },
        });
      }
      break;
    case 'EXPIRED':
      await prisma.fanSubscription.updateMany({
        where: { ...lineage, ...notRenewed, status: { not: 'CANCELED' } },
        data: { status: 'CANCELED', endsAt: new Date() },
      });
      break;
    case 'DID_FAIL_TO_RENEW':
      await prisma.fanSubscription.updateMany({
        where: { ...lineage, ...notRenewed, status: 'ACTIVE' },
        data: { status: 'PAST_DUE' },
      });
      break;
    // Extra time given by Apple or by us through App Store Connect; nothing was charged.
    case 'RENEWAL_EXTENDED':
      if (!txn.expiresDate) break;
      await prisma.fanSubscription.updateMany({
        where: { ...lineage, ...notRenewed, status: { in: ['ACTIVE', 'PAST_DUE'] } },
        data: { currentPeriodEnd: new Date(txn.expiresDate) },
      });
      break;
  }
  logger.info(`Apple subscription ${notificationType}: txId=${txn.originalTransactionId}`);
}

/**
 * Restore (or sync right after buying) one verified transaction for the
 * signed-in member. Returns the creator it supports, or 'plus'. The creator
 * comes from our own records only. Throws AppError with a message to show.
 */
export async function restoreAppleTransaction(txn: VerifiedAppleTransaction, userId: string): Promise<string> {
  await assertAllowedFor(txn, userId);
  const plus = isApplePlusProduct(txn.productId);
  if (!plus && !APPLE_PRODUCT_TIER_MAP[txn.productId]) {
    throw new AppError(400, 'This purchase is not a membership.').withCode('UNKNOWN_PRODUCT');
  }
  if (!txn.expiresDate || txn.expiresDate <= Date.now()) {
    throw new AppError(410, 'This subscription has expired.').withCode('APPLE_EXPIRED');
  }

  let owner = await findOwner(txn);
  if (owner && owner.userId !== userId) {
    // Only a claim left behind by a deleted account can pass to a new one.
    if (!(await accountIsGone(prisma, owner.userId))) {
      throw new AppError(409, 'This purchase is already linked to another account.')
        .withCode('APPLE_PURCHASE_IN_USE');
    }
    owner = { ...owner, userId };
  }
  const supports = await activateApple(txn, owner ?? { userId, byToken: false });
  // A receipt signed before the refund looks fine on its own; our record knows better.
  if ((await reversedFraction(prisma, applePaymentKey(txn.transactionId), 0)) >= 1) {
    throw new AppError(403, 'This purchase was refunded.').withCode('APPLE_REVOKED');
  }
  return supports;
}
