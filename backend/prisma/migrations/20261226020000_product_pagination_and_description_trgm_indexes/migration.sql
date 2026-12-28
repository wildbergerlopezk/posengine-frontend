-- 100% additive indexes to accelerate product pagination and ILIKE search
CREATE INDEX IF NOT EXISTS "products_tenantId_createdAt_id_idx"
  ON "products"("tenantId", "createdAt" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "products_tenantId_isActive_createdAt_id_idx"
  ON "products"("tenantId", "isActive", "createdAt" DESC, "id" DESC);

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS "products_description_trgm_idx"
    ON "products" USING GIN ("description" gin_trgm_ops);
EXCEPTION
  WHEN insufficient_privilege OR undefined_file OR feature_not_supported THEN
    RAISE NOTICE 'pg_trgm extension unavailable in this PostgreSQL instance; skipping products_description_trgm_idx.';
END $$;

ANALYZE "products";
