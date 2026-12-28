-- 100% additive, v1.1.4-upgrade-safe migration: product_requests table
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ProductRequestStatus') THEN
    CREATE TYPE "ProductRequestStatus" AS ENUM ('PENDING', 'PURCHASED', 'DISMISSED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "product_requests" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "notes" TEXT,
  "requestCount" INTEGER NOT NULL DEFAULT 1,
  "status" "ProductRequestStatus" NOT NULL DEFAULT 'PENDING',
  "lastRequestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdByUserId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "product_requests_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_requests_tenantId_fkey') THEN
    ALTER TABLE "product_requests"
      ADD CONSTRAINT "product_requests_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_requests_createdByUserId_fkey') THEN
    ALTER TABLE "product_requests"
      ADD CONSTRAINT "product_requests_createdByUserId_fkey"
      FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "product_requests_tenant_status_count_idx"
  ON "product_requests"("tenantId", "status", "requestCount" DESC, "lastRequestedAt" DESC);

CREATE INDEX IF NOT EXISTS "product_requests_tenant_normalized_name_idx"
  ON "product_requests"("tenantId", "normalizedName");
