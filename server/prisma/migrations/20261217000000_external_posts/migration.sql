-- Additive: posts imported from a creator's other platforms (links only).
CREATE TABLE "ExternalPost" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalPost_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ExternalPost_platform_externalId_key" ON "ExternalPost"("platform", "externalId");
CREATE INDEX "ExternalPost_creatorId_publishedAt_idx" ON "ExternalPost"("creatorId", "publishedAt");

ALTER TABLE "ExternalPost" ADD CONSTRAINT "ExternalPost_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "CreatorProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
