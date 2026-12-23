-- AlterTable
ALTER TABLE "GiftPool" ADD COLUMN     "attemptId" TEXT;

-- AlterTable
ALTER TABLE "GiftPoolContribution" ADD COLUMN     "attemptId" TEXT,
ADD COLUMN     "requested" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "GiftPool_openerId_attemptId_key" ON "GiftPool"("openerId", "attemptId");

-- CreateIndex
CREATE UNIQUE INDEX "GiftPoolContribution_userId_attemptId_key" ON "GiftPoolContribution"("userId", "attemptId");
