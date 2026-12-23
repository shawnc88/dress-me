-- Two new, empty tables. No existing table is read, changed or locked.
-- CreateTable
CREATE TABLE "AgeCheck" (
    "userId" TEXT NOT NULL,
    "birthDate" DATE NOT NULL,
    "timeZone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correctedById" TEXT,
    "correctedAt" TIMESTAMP(3),

    CONSTRAINT "AgeCheck_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "HeldShow" (
    "streamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "closed" BOOLEAN NOT NULL DEFAULT true,
    "assetIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HeldShow_pkey" PRIMARY KEY ("streamId")
);

-- CreateIndex
CREATE INDEX "HeldShow_userId_idx" ON "HeldShow"("userId");
