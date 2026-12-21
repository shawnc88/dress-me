-- Additive: person-to-person calls, a per-account switch to turn them off,
-- and a type on direct messages so call log lines and the welcome message
-- can be told apart from typed text.
ALTER TABLE "User" ADD COLUMN "allowCalls" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "DirectMessage" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'text';

CREATE TABLE "Call" (
    "id" TEXT NOT NULL,
    "callerId" TEXT NOT NULL,
    "calleeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RINGING',
    "roomName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "Call_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Call_roomName_key" ON "Call"("roomName");
CREATE INDEX "Call_callerId_status_idx" ON "Call"("callerId", "status");
CREATE INDEX "Call_calleeId_status_idx" ON "Call"("calleeId", "status");
