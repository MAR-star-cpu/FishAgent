-- 084: coupon consume-on-commit (stage 3, D-06)
--
-- Adds the fields the commit=consume change needs. All statements are
-- idempotent (IF NOT EXISTS) so the full-replay migrator can re-run this
-- file safely.
--
-- * coupons.coupon_batches.reusable: a batch explicitly marked reusable
--   (shared link / shared passphrase) returns its items to `available`
--   on commit; every other batch consumes its items on commit.
--   Default false: one-time codes.
-- * coupons.coupon_items.consumed_by_reservation_id /
--   consumed_by_order_no: the reconciliation ledger for a consumed item —
--   which reservation consumed it, for which order.
--
-- Rollback: keep the columns (audit trail). Reverting the application to
-- the pre-stage-3 commit behaviour (commit returns items to `available`)
-- does not need the columns removed.

BEGIN;

ALTER TABLE coupons.coupon_batches
  ADD COLUMN IF NOT EXISTS reusable boolean NOT NULL DEFAULT false;

ALTER TABLE coupons.coupon_items
  ADD COLUMN IF NOT EXISTS consumed_by_reservation_id uuid
    REFERENCES coupons.coupon_reservations(id) ON DELETE SET NULL;

ALTER TABLE coupons.coupon_items
  ADD COLUMN IF NOT EXISTS consumed_by_order_no text;

CREATE INDEX IF NOT EXISTS coupon_items_consumed_order_idx
  ON coupons.coupon_items (consumed_by_order_no)
  WHERE consumed_by_order_no IS NOT NULL;

COMMIT;
