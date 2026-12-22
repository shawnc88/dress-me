-- AlterTable
ALTER TABLE "Gift" ADD COLUMN     "attemptId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Gift_senderId_attemptId_key" ON "Gift"("senderId", "attemptId");
