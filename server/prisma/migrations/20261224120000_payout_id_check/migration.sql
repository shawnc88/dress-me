-- Two new, empty tables. No existing table is read, changed or locked.
-- CreateTable
CREATE TABLE "PayoutIdCheck" (
    "creatorId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'new',
    "reason" TEXT,
    "sessionId" TEXT,
    "sessionNo" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "attemptOpen" BOOLEAN NOT NULL DEFAULT false,
    "reportId" TEXT,
    "month" TEXT,
    "ageRead" BOOLEAN NOT NULL DEFAULT false,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "ownersToldAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayoutIdCheck_pkey" PRIMARY KEY ("creatorId")
);

-- CreateTable
CREATE TABLE "PayoutIdMonth" (
    "month" TEXT NOT NULL,
    "people" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PayoutIdMonth_pkey" PRIMARY KEY ("month")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayoutIdCheck_sessionId_key" ON "PayoutIdCheck"("sessionId");
