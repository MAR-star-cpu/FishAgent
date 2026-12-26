BEGIN;

UPDATE coupons.coupon_batches
SET status = 'active', version = version + 1, updated_at = now()
WHERE status = 'exhausted';

UPDATE coupons.coupon_items
SET status = 'available', reserved_until = NULL, consumed_at = NULL
-- Before 084 this was a one-time conversion. The migration runner replays
-- every file, so never release a one-use coupon with the new ledger installed.
WHERE status = 'consumed' AND NOT EXISTS (
  SELECT 1 FROM information_schema.columns
  WHERE table_schema='coupons' AND table_name='coupon_batches' AND column_name='reusable'
);

ALTER TABLE coupons.coupon_batches
  DROP CONSTRAINT IF EXISTS coupon_batches_status_check;

ALTER TABLE coupons.coupon_batches
  ADD CONSTRAINT coupon_batches_status_check
  CHECK (status IN ('draft', 'active', 'paused', 'closed', 'voided'));

COMMIT;
