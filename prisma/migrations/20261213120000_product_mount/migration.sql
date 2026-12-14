-- CreateTable
CREATE TABLE "ProductMount" (
    "id" TEXT NOT NULL,
    "makerId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "settingJobId" TEXT NOT NULL,
    "cutoutId" TEXT NOT NULL,
    "outputUrl" TEXT NOT NULL,
    "record" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductMount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductMount_outputUrl_key" ON "ProductMount"("outputUrl");

-- CreateIndex
CREATE INDEX "ProductMount_makerId_idx" ON "ProductMount"("makerId");

-- CreateIndex
CREATE INDEX "ProductMount_projectId_cardId_idx" ON "ProductMount"("projectId", "cardId");

-- AddForeignKey
ALTER TABLE "ProductMount" ADD CONSTRAINT "ProductMount_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

