-- Gifted Plus, sponsored seats, club pools, chat pins, replay views
-- (2026-11-14, wave 2 of BWM-PLUS-GIFTING-2026-11).
--
-- Purely ADDITIVE: six new tables, three new enums, no column changes and no
-- drops. Safe to run on a database that already holds live rows, which is
-- what Render does on boot (`prisma migrate deploy && node dist/index.js`).
--
-- Hand-authored so the pre-existing schema drift that `prisma migrate diff`
-- also reports (Reel_category_idx / Stream_category_idx / CreatorProfile
-- category default / FanSubscription_creatorId_status_idx — none of them this
-- wave's work) is NOT dragged into this migration.

-- ─── Enums ──────────────────────────────────────────────────────────────
CREATE TYPE "PlusGrantStatus"   AS ENUM ('PENDING', 'CLAIMED', 'EXPIRED', 'REFUNDED');
CREATE TYPE "FanSubGrantStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'REFUNDED');
CREATE TYPE "GiftPoolStatus"    AS ENUM ('OPEN', 'FIRED', 'REFUNDED', 'CLOSED');

-- ─── 1. Gift a Plus ─────────────────────────────────────────────────────
-- One payment + a claim ceremony. The Subscription row only appears when the
-- gift is claimed; `monthsRemaining`/`nextDropAt` are the drop clock so a
-- 12-month gift never exposes more than one 500-Thread drop at a time.
CREATE TABLE "PlusGrant" (
    "id" TEXT NOT NULL,
    "granterId" TEXT NOT NULL,
    "recipientUserId" TEXT,
    "claimCode" TEXT NOT NULL,
    "months" INTEGER NOT NULL,
    "monthsRemaining" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "status" "PlusGrantStatus" NOT NULL DEFAULT 'PENDING',
    "message" TEXT,
    "hideGranter" BOOLEAN NOT NULL DEFAULT false,
    "stripeSessionId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "nextDropAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlusGrant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlusGrant_claimCode_key" ON "PlusGrant"("claimCode");
-- The webhook idempotency guard: a Stripe retry (or a double Apple verify,
-- which stores `apple_<transactionId>`) hits this index and becomes a no-op.
-- Postgres allows many NULLs here, so non-paid rows are unaffected.
CREATE UNIQUE INDEX "PlusGrant_stripeSessionId_key" ON "PlusGrant"("stripeSessionId");
CREATE INDEX "PlusGrant_granterId_idx" ON "PlusGrant"("granterId");
CREATE INDEX "PlusGrant_recipientUserId_idx" ON "PlusGrant"("recipientUserId");
CREATE INDEX "PlusGrant_status_nextDropAt_idx" ON "PlusGrant"("status", "nextDropAt");
CREATE INDEX "PlusGrant_status_expiresAt_idx" ON "PlusGrant"("status", "expiresAt");

-- ─── 2. Sponsor a seat ──────────────────────────────────────────────────
-- Deliberately NOT a FanSubscription row (that table is
-- @@unique([userId, creatorId]) with renewal webhooks keyed on
-- providerSubscriptionId; a gift is not a subscription on the recipient's
-- card). The three entitlement read sites accept either.
CREATE TABLE "FanSubGrant" (
    "id" TEXT NOT NULL,
    "granterId" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "tierName" "CreatorTierName" NOT NULL,
    "months" INTEGER NOT NULL,
    "monthsRemaining" INTEGER NOT NULL,
    "currentPeriodEnd" TIMESTAMP(3) NOT NULL,
    "status" "FanSubGrantStatus" NOT NULL DEFAULT 'ACTIVE',
    "stripeSessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FanSubGrant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FanSubGrant_stripeSessionId_key" ON "FanSubGrant"("stripeSessionId");
CREATE INDEX "FanSubGrant_recipientUserId_creatorId_idx" ON "FanSubGrant"("recipientUserId", "creatorId");
CREATE INDEX "FanSubGrant_creatorId_idx" ON "FanSubGrant"("creatorId");
CREATE INDEX "FanSubGrant_status_currentPeriodEnd_idx" ON "FanSubGrant"("status", "currentPeriodEnd");

-- ─── 3. Club pools ("send as club") ─────────────────────────────────────
CREATE TABLE "GiftPool" (
    "id" TEXT NOT NULL,
    "streamId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "openerId" TEXT NOT NULL,
    "giftType" TEXT NOT NULL,
    "target" INTEGER NOT NULL,
    "raised" INTEGER NOT NULL DEFAULT 0,
    "status" "GiftPoolStatus" NOT NULL DEFAULT 'OPEN',
    "sendPartial" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GiftPool_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GiftPool_streamId_status_idx" ON "GiftPool"("streamId", "status");
-- The boot recovery query (`status = OPEN`) and the expiry sweep read this.
CREATE INDEX "GiftPool_status_expiresAt_idx" ON "GiftPool"("status", "expiresAt");
CREATE INDEX "GiftPool_creatorId_idx" ON "GiftPool"("creatorId");

CREATE TABLE "GiftPoolContribution" (
    "id" TEXT NOT NULL,
    "poolId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "threads" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GiftPoolContribution_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GiftPoolContribution_poolId_idx" ON "GiftPoolContribution"("poolId");
CREATE INDEX "GiftPoolContribution_userId_idx" ON "GiftPoolContribution"("userId");

ALTER TABLE "GiftPoolContribution"
  ADD CONSTRAINT "GiftPoolContribution_poolId_fkey"
  FOREIGN KEY ("poolId") REFERENCES "GiftPool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 4. Chat pin (Plus perk P5: 1/day, 60 s) ────────────────────────────
CREATE TABLE "ChatPin" (
    "id" TEXT NOT NULL,
    "streamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatPin_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ChatPin_streamId_idx" ON "ChatPin"("streamId");
-- The per-UTC-day quota count.
CREATE INDEX "ChatPin_userId_createdAt_idx" ON "ChatPin"("userId", "createdAt");

-- ─── 5. Replay views (Plus perk P6) ─────────────────────────────────────
CREATE TABLE "ReplayView" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "streamId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReplayView_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReplayView_userId_streamId_key" ON "ReplayView"("userId", "streamId");
CREATE INDEX "ReplayView_userId_createdAt_idx" ON "ReplayView"("userId", "createdAt");
CREATE INDEX "ReplayView_streamId_idx" ON "ReplayView"("streamId");
