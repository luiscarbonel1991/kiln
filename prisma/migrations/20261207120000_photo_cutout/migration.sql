-- CreateTable
CREATE TABLE "PhotoCutout" (
    "id" TEXT NOT NULL,
    "makerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "photoUrl" TEXT NOT NULL,
    "maskUrl" TEXT,
    "status" TEXT NOT NULL,
    "segmenter" TEXT NOT NULL,
    "error" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMPTZ(3),
    "leaseToken" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "PhotoCutout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PhotoCutout_makerId_idx" ON "PhotoCutout"("makerId");

-- CreateIndex
CREATE INDEX "PhotoCutout_status_createdAt_idx" ON "PhotoCutout"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PhotoCutout_productId_photoUrl_key" ON "PhotoCutout"("productId", "photoUrl");

-- AddForeignKey
ALTER TABLE "PhotoCutout" ADD CONSTRAINT "PhotoCutout_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

