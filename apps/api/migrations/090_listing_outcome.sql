-- Pause ambiguous sends across restarts and idempotency-key expiry.
ALTER TABLE products.listing_drafts DROP CONSTRAINT IF EXISTS listing_drafts_status_check;
ALTER TABLE products.listing_drafts ADD CONSTRAINT listing_drafts_status_check CHECK (
  status IN ('generating','draft','ready','publishing','publish_unknown','published','failed','archived')
);
-- Older code restored the editable state even when the publish request
-- might already have reached the platform. Quarantine those attempts too.
UPDATE products.listing_drafts d
SET status='publish_unknown', error_code='PUBLISH_OUTCOME_UNKNOWN', error_message='旧版发布结果待核对，请先在闲鱼核对商品'
WHERE d.status IN ('draft','ready') AND EXISTS (
  SELECT 1 FROM products.listing_publish_idempotency p
  WHERE p.draft_id=d.id AND p.status='in_progress'
) AND coalesce(d.error_code,'') NOT IN ('CATEGORY_REQUIRED','VALIDATION_FAILED','PRICE_DEVIATION_BLOCKED','REFERENCE_IMAGE_BLOCKED','DAILY_LIMIT_REACHED','PUBLISH_TOO_SOON');
