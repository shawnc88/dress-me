-- Three new, empty tables. No existing table is read, changed or locked.
-- CreateTable
CREATE TABLE "BookedOnce" (
    "userId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "streamId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookedOnce_pkey" PRIMARY KEY ("userId","attemptId")
);

-- CreateTable
CREATE TABLE "HelperUse" (
    "userId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "HelperUse_pkey" PRIMARY KEY ("userId","day")
);

-- CreateTable
CREATE TABLE "HelperSpend" (
    "month" TEXT NOT NULL,
    "microUsd" INTEGER NOT NULL DEFAULT 0,
    "calls" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "HelperSpend_pkey" PRIMARY KEY ("month")
);
