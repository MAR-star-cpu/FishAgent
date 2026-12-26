BEGIN;

-- Old replays of 040 reset status/consumed_at, but retained both ledger keys.
-- Restore only available items with an actual consumption record. In-flight
-- reservations need individual reconciliation, not a destructive rewrite.
UPDATE coupons.coupon_items i
SET status='consumed', reserved_until=NULL,
    consumed_at=COALESCE(i.consumed_at, (
      SELECT r.finalized_at FROM coupons.coupon_reservations r
      WHERE r.id=i.consumed_by_reservation_id AND r.status='committed'
    ))
WHERE i.status='available'
  AND (i.consumed_by_reservation_id IS NOT NULL OR i.consumed_by_order_no IS NOT NULL);

ALTER TABLE coupons.coupon_reservation_items
  ADD COLUMN IF NOT EXISTS reusable_at_commit boolean;
ALTER TABLE orders.delivery_records
  ADD COLUMN IF NOT EXISTS coupon_reusable boolean NOT NULL DEFAULT false;

-- Read the settlement decision, not a mutable batch flag supplied by a caller.
-- Pre-upgrade reusable receipts can be identified during the one-time backfill.
DO $upgrade$
BEGIN
  IF EXISTS (SELECT FROM pg_indexes WHERE schemaname='orders'
    AND indexname='delivery_records_coupon_item_success_uq'
    AND indexdef NOT LIKE '%coupon_reusable%') THEN
    UPDATE orders.delivery_records d SET coupon_reusable=true
    FROM coupons.coupon_items i JOIN coupons.coupon_batches b ON b.id=i.batch_id
    WHERE i.id=d.coupon_item_id AND d.account_id=b.account_id AND b.reusable
      AND d.status='succeeded' AND i.consumed_by_reservation_id IS NULL AND i.consumed_by_order_no IS NULL;
    DROP INDEX orders.delivery_records_coupon_item_success_uq;
  END IF;
END $upgrade$;
CREATE UNIQUE INDEX IF NOT EXISTS delivery_records_coupon_item_success_uq
  ON orders.delivery_records (coupon_item_id)
  WHERE coupon_item_id IS NOT NULL AND status='succeeded' AND NOT coupon_reusable;

CREATE OR REPLACE FUNCTION orders.capture_delivery_coupon_usage()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.coupon_reusable := false;
  IF NEW.coupon_item_id IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT FROM coupons.coupon_items i JOIN coupons.coupon_batches b ON b.id=i.batch_id
      WHERE i.id=NEW.coupon_item_id AND b.account_id=NEW.account_id) THEN
    RAISE EXCEPTION 'DELIVERY_COUPON_SCOPE_MISMATCH';
  END IF;
  IF NEW.status='succeeded' THEN
    IF TG_OP='UPDATE' AND OLD.status='succeeded'
      AND OLD.coupon_item_id=NEW.coupon_item_id AND OLD.order_no=NEW.order_no AND OLD.account_id=NEW.account_id THEN
      NEW.coupon_reusable := OLD.coupon_reusable;
    ELSE
      NEW.coupon_reusable := EXISTS (
        SELECT FROM coupons.coupon_reservations r
        JOIN coupons.coupon_reservation_items ri ON ri.reservation_id=r.id
        WHERE r.account_id=NEW.account_id AND ri.item_id=NEW.coupon_item_id
          AND r.execution_key='manual-delivery:'||NEW.account_id::text||':'||NEW.order_no
          AND r.purpose='delivery' AND r.status='committed' AND ri.reusable_at_commit
      );
    END IF;
  END IF;
  RETURN NEW;
END $fn$;

DROP TRIGGER IF EXISTS delivery_coupon_usage ON orders.delivery_records;
CREATE TRIGGER delivery_coupon_usage BEFORE INSERT OR UPDATE OF status,coupon_item_id,coupon_reusable,account_id,order_no
  ON orders.delivery_records FOR EACH ROW EXECUTE FUNCTION orders.capture_delivery_coupon_usage();

COMMIT;
