-- 100% additive, v1.1.4-upgrade-safe migration:
--   1. RBAC: add CASHIER role to UserRole
--   2. Soft delete for suppliers + partial unique indexes for active customers/suppliers
--   3. Traceability createdByUserId columns + FKs on sales, purchases, customer_payments, stock_movements
--   4. Mixed sale payments (sale_payments) + audited sale discounts (discountAmount, discountReason)
--   5. Composite operational indexes to avoid Seq Scan + Sort
--   6. Safe pg_trgm extension + GIN trigram indexes for ILIKE search acceleration
--   7. Non-breaking CHECK (...) NOT VALID constraints for ongoing write integrity

-- 1. RBAC role
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'CASHIER';

-- 2. Supplier soft delete & partial unique indexes for active customers/suppliers
ALTER TABLE "suppliers" ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true;

DROP INDEX IF EXISTS "customers_documentNumber_tenantId_key";
DROP INDEX IF EXISTS "customers_taxId_tenantId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "customers_active_document_number_tenant_idx"
  ON "customers"("documentNumber", "tenantId")
  WHERE "isActive" = true AND "documentNumber" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "customers_active_tax_id_tenant_idx"
  ON "customers"("taxId", "tenantId")
  WHERE "isActive" = true AND "taxId" IS NOT NULL;

DROP INDEX IF EXISTS "suppliers_name_tenantId_key";
CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_active_name_tenant_idx"
  ON "suppliers"("name", "tenantId")
  WHERE "isActive" = true;

-- 3. Actor traceability (createdByUserId) + Sale discount fields
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "createdByUserId" TEXT;
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "discountAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "discountReason" TEXT;

ALTER TABLE "purchases" ADD COLUMN IF NOT EXISTS "createdByUserId" TEXT;
ALTER TABLE "customer_payments" ADD COLUMN IF NOT EXISTS "createdByUserId" TEXT;
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "createdByUserId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_createdByUserId_fkey') THEN
    ALTER TABLE "sales"
      ADD CONSTRAINT "sales_createdByUserId_fkey"
      FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchases_createdByUserId_fkey') THEN
    ALTER TABLE "purchases"
      ADD CONSTRAINT "purchases_createdByUserId_fkey"
      FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_payments_createdByUserId_fkey') THEN
    ALTER TABLE "customer_payments"
      ADD CONSTRAINT "customer_payments_createdByUserId_fkey"
      FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_createdByUserId_fkey') THEN
    ALTER TABLE "stock_movements"
      ADD CONSTRAINT "stock_movements_createdByUserId_fkey"
      FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. Mixed sale payments table (1:N)
CREATE TABLE IF NOT EXISTS "sale_payments" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "receivedAmount" DECIMAL(12,2),
  "changeAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "reference" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sale_payments_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_payments_tenantId_fkey') THEN
    ALTER TABLE "sale_payments"
      ADD CONSTRAINT "sale_payments_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_payments_saleId_fkey') THEN
    ALTER TABLE "sale_payments"
      ADD CONSTRAINT "sale_payments_saleId_fkey"
      FOREIGN KEY ("saleId") REFERENCES "sales"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "sale_payments_tenantId_idx" ON "sale_payments"("tenantId");
CREATE INDEX IF NOT EXISTS "sale_payments_saleId_idx" ON "sale_payments"("saleId");

-- 5. Composite operational & traceability indexes
CREATE INDEX IF NOT EXISTS "sales_tenantId_saleDate_idx" ON "sales"("tenantId", "saleDate" DESC);
CREATE INDEX IF NOT EXISTS "sales_tenantId_status_idx" ON "sales"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "sales_createdByUserId_idx" ON "sales"("createdByUserId");

CREATE INDEX IF NOT EXISTS "purchases_tenantId_purchaseDate_idx" ON "purchases"("tenantId", "purchaseDate" DESC);
CREATE INDEX IF NOT EXISTS "purchases_tenantId_status_idx" ON "purchases"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "purchases_createdByUserId_idx" ON "purchases"("createdByUserId");

CREATE INDEX IF NOT EXISTS "customer_payments_tenantId_paymentDate_idx" ON "customer_payments"("tenantId", "paymentDate" DESC);
CREATE INDEX IF NOT EXISTS "customer_payments_createdByUserId_idx" ON "customer_payments"("createdByUserId");

CREATE INDEX IF NOT EXISTS "stock_movements_tenantId_createdAt_idx" ON "stock_movements"("tenantId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "stock_movements_createdByUserId_idx" ON "stock_movements"("createdByUserId");

CREATE INDEX IF NOT EXISTS "products_tenantId_isActive_name_idx" ON "products"("tenantId", "isActive", "name");
CREATE INDEX IF NOT EXISTS "customers_tenantId_isActive_name_idx" ON "customers"("tenantId", "isActive", "name");
CREATE INDEX IF NOT EXISTS "suppliers_tenantId_isActive_name_idx" ON "suppliers"("tenantId", "isActive", "name");

-- 6. Safe pg_trgm extension + GIN trigram indexes for ILIKE searches
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS "products_name_trgm_idx" ON "products" USING GIN ("name" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "products_sku_trgm_idx" ON "products" USING GIN ("sku" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "products_barcode_trgm_idx" ON "products" USING GIN ("barcode" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "customers_name_trgm_idx" ON "customers" USING GIN ("name" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "customers_document_number_trgm_idx" ON "customers" USING GIN ("documentNumber" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "customers_tax_id_trgm_idx" ON "customers" USING GIN ("taxId" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "customers_phone_trgm_idx" ON "customers" USING GIN ("phone" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "suppliers_name_trgm_idx" ON "suppliers" USING GIN ("name" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS "suppliers_ruc_trgm_idx" ON "suppliers" USING GIN ("RUC" gin_trgm_ops);
EXCEPTION
  WHEN insufficient_privilege OR undefined_file OR feature_not_supported THEN
    RAISE NOTICE 'pg_trgm extension unavailable in this PostgreSQL instance; skipping trigram indexes.';
END $$;

-- 7. Non-breaking CHECK (...) NOT VALID constraints (enforced on new writes without breaking v1.1.4 upgrades)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_stock_non_negative_chk') THEN
    ALTER TABLE "products" ADD CONSTRAINT "products_stock_non_negative_chk" CHECK ("stock" >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_total_non_negative_chk') THEN
    ALTER TABLE "sales" ADD CONSTRAINT "sales_total_non_negative_chk" CHECK ("total" >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_remaining_balance_non_negative_chk') THEN
    ALTER TABLE "sales" ADD CONSTRAINT "sales_remaining_balance_non_negative_chk" CHECK ("remainingBalance" >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_discount_non_negative_chk') THEN
    ALTER TABLE "sales" ADD CONSTRAINT "sales_discount_non_negative_chk" CHECK ("discountAmount" >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customers_current_debt_non_negative_chk') THEN
    ALTER TABLE "customers" ADD CONSTRAINT "customers_current_debt_non_negative_chk" CHECK ("currentDebt" >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_debts_balance_non_negative_chk') THEN
    ALTER TABLE "purchase_debts" ADD CONSTRAINT "purchase_debts_balance_non_negative_chk" CHECK ("balance" >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_items_quantity_positive_chk') THEN
    ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_quantity_positive_chk" CHECK ("quantity" > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_items_quantity_positive_chk') THEN
    ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_quantity_positive_chk" CHECK ("quantity" > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sale_payments_amount_positive_chk') THEN
    ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_amount_positive_chk" CHECK ("amount" > 0) NOT VALID;
  END IF;
END $$;
