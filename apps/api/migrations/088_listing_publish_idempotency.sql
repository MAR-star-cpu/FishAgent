-- Stage 7 N-1 (OVERALL_PLAN D-06 leftover, M3 prerequisite): publish
-- idempotency keys. One row per (draft_id, idempotency_key), mirroring the
-- (idempotency_scope, idempotency_key) pattern of orders.delivery_records.
-- A publish claims its key in `in_progress` before any guard runs; the row
-- becomes `completed` (with the stored result JSON) only after Xianyu
-- accepted the publish, and `failed` when a guard rejected the request
-- before any MTOP call. Same key + same request fingerprint replays the
-- stored result instead of publishing twice; same key + different
-- fingerprint is a 409 conflict. expires_at is the replay TTL for completed
-- rows (24h) and the reclaim lease for in_progress rows (5 min) — see
-- publish-idempotency.ts. The store claim decides replay / in-progress /
-- conflict / reclaim under a row lock; no application code may invent a
-- second key table for publish.
CREATE TABLE IF NOT EXISTS products.listing_publish_idempotency (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL,
  draft_id uuid NOT NULL REFERENCES products.listing_drafts(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  request_fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress','completed','failed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT listing_publish_idempotency_draft_key_unique UNIQUE (draft_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS listing_publish_idempotency_expires_idx
  ON products.listing_publish_idempotency (expires_at, id);
CREATE INDEX IF NOT EXISTS listing_publish_idempotency_draft_idx
  ON products.listing_publish_idempotency (draft_id, updated_at DESC, id);
