-- Be With Me Plus + off-live gifting (2026-11-14)
--
-- Hand-authored because the Gift.creatorId backfill cannot be expressed by
-- `prisma migrate dev`: the column must land nullable, be filled from the
-- gift's stream, and only then become NOT NULL. Render runs
-- `prisma migrate deploy` on boot, so this file must be safe on a table that
-- already holds live gift rows.

-- ─── 1. Plus tier on the dormant platform Subscription ──────────────────
-- BASIC/PREMIUM/ELITE are kept: historical/dev rows must still resolve.
-- (Postgres 12+ allows ADD VALUE inside a transaction as long as the new
-- value is not *used* in the same transaction — nothing below uses 'PLUS'.)
ALTER TYPE "SubscriptionTier" ADD VALUE IF NOT EXISTS 'PLUS';

-- A Plus /prepare-iap row holds appleAccountToken before Apple confirms the
-- purchase. Mirrors FanSubStatus.INCOMPLETE; never counts as an entitlement.
ALTER TYPE "SubStatus" ADD VALUE IF NOT EXISTS 'INCOMPLETE';

ALTER TABLE "Subscription"
  ADD COLUMN "provider"               TEXT,
  ADD COLUMN "providerSubscriptionId" TEXT,
  ADD COLUMN "appleAccountToken"      TEXT,
  ADD COLUMN "billingInterval"        TEXT,
  ADD COLUMN "lastDropAt"             TIMESTAMP(3),
  ADD COLUMN "source"                 TEXT NOT NULL DEFAULT 'SELF',
  ADD COLUMN "grantedById"            TEXT;

CREATE UNIQUE INDEX "Subscription_appleAccountToken_key" ON "Subscription"("appleAccountToken");
CREATE INDEX "Subscription_providerSubscriptionId_idx" ON "Subscription"("providerSubscriptionId");
CREATE INDEX "Subscription_tier_status_idx" ON "Subscription"("tier", "status");

-- ─── 2. The monthly-drop idempotency ledger ─────────────────────────────
-- Webhooks retry; a double drop is $2.38 of real payout liability.
CREATE TABLE "ThreadDrop" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "threads" INTEGER NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'plus_monthly',
    "periodKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ThreadDrop_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ThreadDrop_userId_idx" ON "ThreadDrop"("userId");
CREATE UNIQUE INDEX "ThreadDrop_userId_periodKey_key" ON "ThreadDrop"("userId", "periodKey");

-- ─── 3. Hidden accounts (public-list curation, not a ban) ───────────────
ALTER TABLE "User" ADD COLUMN "hiddenFromPublic" BOOLEAN NOT NULL DEFAULT false;

-- ─── 4. Double Impact Hour + "while you were away" bookmark ─────────────
ALTER TABLE "CreatorProfile"
  ADD COLUMN "doubleImpactDay"  INTEGER,
  ADD COLUMN "doubleImpactHour" INTEGER,
  ADD COLUMN "doubleImpactTz"   TEXT,
  ADD COLUMN "lastAwaySeenAt"   TIMESTAMP(3);

-- ─── 5. Gift: off-live gifting (the three-step backfill) ────────────────
-- 5a. additive columns + creatorId NULLABLE first
ALTER TABLE "Gift"
  ADD COLUMN "creatorId"       TEXT,
  ADD COLUMN "surface"         TEXT NOT NULL DEFAULT 'live',
  ADD COLUMN "quantity"        INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "scoreMultiplier" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "postId"          TEXT,
  ADD COLUMN "conversationId"  TEXT,
  ADD COLUMN "poolId"          TEXT,
  ADD COLUMN "holdUntil"       TIMESTAMP(3);

-- 5b. backfill every existing gift from its stream's creator
UPDATE "Gift" g
   SET "creatorId" = s."creatorId"
  FROM "Stream" s
 WHERE g."streamId" = s.id;

-- 5c. require it, and allow streamId to be null (off-live gifts)
ALTER TABLE "Gift" ALTER COLUMN "creatorId" SET NOT NULL;
ALTER TABLE "Gift" ALTER COLUMN "streamId" DROP NOT NULL;

CREATE INDEX "Gift_creatorId_idx" ON "Gift"("creatorId");
CREATE INDEX "Gift_creatorId_createdAt_idx" ON "Gift"("creatorId", "createdAt");
CREATE INDEX "Gift_holdUntil_idx" ON "Gift"("holdUntil");

-- ─── 6. Founding-creator applications (public form) ────────────────────
-- No FK to "User": most applicants have no account yet.
CREATE TABLE "FoundingApplication" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "cityTz" TEXT NOT NULL,
    "streams" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "attribution" JSONB,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FoundingApplication_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FoundingApplication_status_idx" ON "FoundingApplication"("status");
CREATE INDEX "FoundingApplication_createdAt_idx" ON "FoundingApplication"("createdAt");
