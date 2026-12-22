-- Follow-up to payment_integrity: which accounts are deleted, every Apple
-- purchase token, purchase order for Apple plan changes, and who a payout
-- review flag is about. Additive: a new table, new nullable columns, indexes.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "lastPurchaseAt" TIMESTAMP(3),
ADD COLUMN     "reversedPaymentKey" TEXT,
ADD COLUMN     "reversedSeconds" INTEGER;

-- AlterTable
ALTER TABLE "ThreadDrop" ADD COLUMN     "environment" TEXT;

-- AlterTable
ALTER TABLE "PayoutReviewFlag" ADD COLUMN     "buyerId" TEXT;

-- AlterTable
ALTER TABLE "FanSubscription" ADD COLUMN     "lastPurchaseAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PlusGrant" ADD COLUMN     "environment" TEXT;

-- CreateTable
CREATE TABLE "AppleAccountToken" (
    "token" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "creatorId" TEXT,
    "originalTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppleAccountToken_pkey" PRIMARY KEY ("token")
);

-- CreateIndex
CREATE INDEX "AppleAccountToken_userId_idx" ON "AppleAccountToken"("userId");

-- CreateIndex
CREATE INDEX "AppleAccountToken_originalTransactionId_idx" ON "AppleAccountToken"("originalTransactionId");

-- CreateIndex
CREATE INDEX "Subscription_reversedPaymentKey_idx" ON "Subscription"("reversedPaymentKey");

-- CreateIndex
CREATE INDEX "ThreadPurchase_stripePaymentId_idx" ON "ThreadPurchase"("stripePaymentId");

-- Accounts deleted before this column existed. All three markers together are
-- only ever written by account deletion.
UPDATE "User" SET "deletedAt" = "updatedAt"
WHERE "username" LIKE 'deleted\_%' AND "email" LIKE '%@deleted.local' AND "passwordHash" = 'DELETED';

-- Tokens handed out so far lived on the row they were for.
INSERT INTO "AppleAccountToken" ("token", "userId", "creatorId", "originalTransactionId")
SELECT LOWER("appleAccountToken"), "userId", "creatorId",
       CASE WHEN "provider" = 'APPLE_IAP' THEN "providerSubscriptionId" END
FROM "FanSubscription" WHERE "appleAccountToken" IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO "AppleAccountToken" ("token", "userId", "originalTransactionId")
SELECT LOWER("appleAccountToken"), "userId",
       CASE WHEN "provider" = 'APPLE_IAP' THEN "providerSubscriptionId" END
FROM "Subscription" WHERE "appleAccountToken" IS NOT NULL
ON CONFLICT DO NOTHING;
