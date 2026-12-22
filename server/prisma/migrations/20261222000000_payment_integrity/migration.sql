-- Payment integrity: one credit per payment, refund and dispute records,
-- payout review flags, and a database floor of zero on Thread balances.
-- Additive: new tables, new nullable/defaulted columns, new indexes.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "environment" TEXT,
ADD COLUMN     "lastPaymentKey" TEXT,
ADD COLUMN     "revokedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ThreadDrop" ADD COLUMN     "paymentKey" TEXT,
ADD COLUMN     "reversedAt" TIMESTAMP(3),
ADD COLUMN     "shortfallThreads" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ThreadPurchase" ADD COLUMN     "environment" TEXT,
ADD COLUMN     "paymentKey" TEXT,
ADD COLUMN     "productId" TEXT,
ADD COLUMN     "provider" TEXT,
ADD COLUMN     "reversedAt" TIMESTAMP(3),
ADD COLUMN     "reversedThreads" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "shortfallThreads" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PayoutRequest" ADD COLUMN     "needsReview" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reviewAmountCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reviewReason" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedBy" TEXT;

-- AlterTable
ALTER TABLE "FanSubscription" ADD COLUMN     "environment" TEXT,
ADD COLUMN     "lastPaymentKey" TEXT,
ADD COLUMN     "revokedAt" TIMESTAMP(3),
ADD COLUMN     "stripeCustomerId" TEXT;

-- AlterTable
ALTER TABLE "WebhookEventLog" ADD COLUMN     "outcome" TEXT NOT NULL DEFAULT 'processed';

-- AlterTable
ALTER TABLE "PlusGrant" ADD COLUMN     "amountCents" INTEGER,
ADD COLUMN     "paymentKey" TEXT,
ADD COLUMN     "refundedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "FanSubGrant" ADD COLUMN     "amountCents" INTEGER,
ADD COLUMN     "paymentKey" TEXT,
ADD COLUMN     "refundedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PaymentReversal" (
    "id" TEXT NOT NULL,
    "paymentKey" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "amountCents" INTEGER,
    "lastEventAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentReversal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppleTransactionBinding" (
    "originalTransactionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "creatorId" TEXT,
    "productId" TEXT,
    "environment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppleTransactionBinding_pkey" PRIMARY KEY ("originalTransactionId")
);

-- CreateTable
CREATE TABLE "CreatorEarning" (
    "id" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "userId" TEXT,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "paymentKey" TEXT,
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreatorEarning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayoutReviewFlag" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "paymentKey" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "threads" INTEGER NOT NULL DEFAULT 0,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolvedBy" TEXT,
    "note" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutReviewFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ThreadReward" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rewardKey" TEXT NOT NULL,
    "threads" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ThreadReward_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentReversal_paymentKey_idx" ON "PaymentReversal"("paymentKey");

-- CreateIndex
CREATE INDEX "AppleTransactionBinding_userId_idx" ON "AppleTransactionBinding"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorEarning_sourceKey_key" ON "CreatorEarning"("sourceKey");

-- CreateIndex
CREATE INDEX "CreatorEarning_creatorId_idx" ON "CreatorEarning"("creatorId");

-- CreateIndex
CREATE INDEX "CreatorEarning_paymentKey_idx" ON "CreatorEarning"("paymentKey");

-- CreateIndex
CREATE INDEX "PayoutReviewFlag_creatorId_status_idx" ON "PayoutReviewFlag"("creatorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PayoutReviewFlag_creatorId_paymentKey_key" ON "PayoutReviewFlag"("creatorId", "paymentKey");

-- CreateIndex
CREATE UNIQUE INDEX "ThreadReward_userId_rewardKey_key" ON "ThreadReward"("userId", "rewardKey");

-- CreateIndex
CREATE INDEX "Subscription_lastPaymentKey_idx" ON "Subscription"("lastPaymentKey");

-- CreateIndex
CREATE INDEX "ThreadDrop_paymentKey_idx" ON "ThreadDrop"("paymentKey");

-- Backfill the payment key on the first row for each payment. Any later
-- duplicate keeps NULL, so the unique index below cannot fail on old rows.
UPDATE "ThreadPurchase" p
SET "paymentKey" = p."stripePaymentId",
    "provider" = CASE WHEN p."stripePaymentId" LIKE 'apple\_%' THEN 'APPLE_IAP' ELSE 'STRIPE' END
WHERE p."id" IN (
    SELECT DISTINCT ON ("stripePaymentId") "id"
    FROM "ThreadPurchase"
    WHERE "stripePaymentId" IS NOT NULL AND "stripePaymentId" <> ''
    ORDER BY "stripePaymentId", "createdAt", "id"
);

-- CreateIndex
CREATE UNIQUE INDEX "ThreadPurchase_paymentKey_key" ON "ThreadPurchase"("paymentKey");

-- CreateIndex
CREATE INDEX "FanSubscription_providerSubscriptionId_idx" ON "FanSubscription"("providerSubscriptionId");

-- CreateIndex
CREATE INDEX "FanSubscription_lastPaymentKey_idx" ON "FanSubscription"("lastPaymentKey");

-- CreateIndex
CREATE INDEX "PlusGrant_paymentKey_idx" ON "PlusGrant"("paymentKey");

-- CreateIndex
CREATE INDEX "FanSubGrant_paymentKey_idx" ON "FanSubGrant"("paymentKey");

-- Balances can never go below zero. NOT VALID first, so new writes are guarded
-- while old rows are not yet checked; then lift any old negative balance to
-- zero (it would otherwise block every later update of that row); then validate.
ALTER TABLE "User" ADD CONSTRAINT "User_threadBalance_nonnegative" CHECK ("threadBalance" >= 0) NOT VALID;
ALTER TABLE "CreatorProfile" ADD CONSTRAINT "CreatorProfile_threadBalance_nonnegative" CHECK ("threadBalance" >= 0) NOT VALID;

UPDATE "User" SET "threadBalance" = 0 WHERE "threadBalance" < 0;
UPDATE "CreatorProfile" SET "threadBalance" = 0 WHERE "threadBalance" < 0;

ALTER TABLE "User" VALIDATE CONSTRAINT "User_threadBalance_nonnegative";
ALTER TABLE "CreatorProfile" VALIDATE CONSTRAINT "CreatorProfile_threadBalance_nonnegative";
