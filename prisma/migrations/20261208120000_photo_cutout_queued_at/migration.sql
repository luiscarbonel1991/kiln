-- When a cut-out last joined the queue. The claim takes the oldest by this,
-- so a cut-out tried again waits behind what was queued meanwhile; createdAt
-- keeps meaning "created".

-- AlterTable
ALTER TABLE "PhotoCutout" ADD COLUMN     "queuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- The rows there already joined the queue when they were created.
UPDATE "PhotoCutout" SET "queuedAt" = "createdAt";

-- DropIndex
DROP INDEX "PhotoCutout_status_createdAt_idx";

-- CreateIndex
CREATE INDEX "PhotoCutout_status_queuedAt_idx" ON "PhotoCutout"("status", "queuedAt");
