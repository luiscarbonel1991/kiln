-- CreateTable
CREATE TABLE "MountTask" (
    "id" TEXT NOT NULL,
    "makerId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "settingJobId" TEXT NOT NULL,
    "batchId" TEXT,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "reason" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "queuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "MountTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MountTask_settingJobId_key" ON "MountTask"("settingJobId");

-- CreateIndex
CREATE INDEX "MountTask_makerId_idx" ON "MountTask"("makerId");

-- CreateIndex
CREATE INDEX "MountTask_projectId_idx" ON "MountTask"("projectId");

-- CreateIndex
CREATE INDEX "MountTask_batchId_idx" ON "MountTask"("batchId");

-- CreateIndex
CREATE INDEX "MountTask_status_mode_queuedAt_idx" ON "MountTask"("status", "mode", "queuedAt");

-- AddForeignKey
ALTER TABLE "MountTask" ADD CONSTRAINT "MountTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

