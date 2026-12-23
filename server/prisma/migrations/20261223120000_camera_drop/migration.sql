-- Only adds: when a host's camera stopped, and whether they turned it off themselves.
ALTER TABLE "Stream" ADD COLUMN "cameraOff" BOOLEAN,
ADD COLUMN "cameraGoneAt" TIMESTAMP(3),
ADD COLUMN "cameraCheckedAt" TIMESTAMP(3),
ADD COLUMN "cameraToldAt" TIMESTAMP(3);
