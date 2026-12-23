-- Only adds: since when a show whose host is there has had no recorder.
ALTER TABLE "Stream" ADD COLUMN "recorderDownAt" TIMESTAMP(3);
