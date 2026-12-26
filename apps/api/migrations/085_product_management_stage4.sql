-- 085: product management stage 4 (OVERALL_PLAN stage 4, D-08/D-09)
--
-- Adds the fields the product archive/delete/SKU work needs. All statements
-- are idempotent (IF NOT EXISTS) so the full-replay migrator can re-run this
-- file safely.
--
-- * products.products.deleted_at / deleted_reason: soft delete (D-08).
--   A soft-deleted product is hidden from list/get and from Xianyu sync
--   upsert (sync must never resurrect it); it can be restored from the
--   recycle bin. Nothing is hard-deleted.
-- * products.products.archived_at / archived_from_status: archive (D-08).
--   Archiving records the previous status so restore returns the product to
--   exactly the status it had before archiving.
-- * products.product_skus.spec_name / spec_value / stock_quantity /
--   coupon_batch_id: SKU management fields (D-09). Publish stays single-SKU;
--   these fields are management-only and are never sent to the publish API.
--
-- Rollback: keep the columns (audit trail). Reverting the application to the
-- pre-stage-4 behaviour only needs the new routes/UI hidden; the columns
-- stay harmless on old rows (all NULL / unset).

BEGIN;

ALTER TABLE products.products
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

ALTER TABLE products.products
  ADD COLUMN IF NOT EXISTS deleted_reason text;

ALTER TABLE products.products
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

ALTER TABLE products.products
  ADD COLUMN IF NOT EXISTS archived_from_status text
    CHECK (archived_from_status IS NULL OR archived_from_status IN ('draft', 'ready', 'publishing', 'published', 'failed', 'archived'));

CREATE INDEX IF NOT EXISTS products_deleted_idx
  ON products.products (account_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

ALTER TABLE products.product_skus
  ADD COLUMN IF NOT EXISTS spec_name text;

ALTER TABLE products.product_skus
  ADD COLUMN IF NOT EXISTS spec_value text;

ALTER TABLE products.product_skus
  ADD COLUMN IF NOT EXISTS stock_quantity bigint CHECK (stock_quantity IS NULL OR stock_quantity >= 0);

ALTER TABLE products.product_skus
  ADD COLUMN IF NOT EXISTS coupon_batch_id uuid
    REFERENCES coupons.coupon_batches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS product_skus_coupon_batch_idx
  ON products.product_skus (coupon_batch_id)
  WHERE coupon_batch_id IS NOT NULL;

COMMIT;
