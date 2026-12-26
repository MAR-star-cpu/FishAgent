-- Stage 5 M1 (OVERALL_PLAN D-12/D-13/D-15, AUTO_LISTING_DESIGN §5):
-- auto-listing drafts. One generation = one draft row; a draft is only
-- published after a human confirms it on the draft page (M1 never
-- auto-publishes). Migration number 086: stage 4 used 085 (D-17: new
-- migrations start at 084 and count up from the largest existing number).
--
-- source is limited to 'own' | 'ai' | 'reference' by CHECK. Reference
-- images are reference-only: they are never stored with a storage_key
-- that the publish path can read, and publish() only ever takes
-- source IN ('own','ai') rows (see auto-listing.ts); a publish request
-- naming a 'reference' image is refused with REFERENCE_IMAGE_BLOCKED.
-- In M1 no reference image rows are created at all (D-13 downgrade:
-- reference search is manual links + manual reference price, see
-- docs/operations/reference-search-spike-stage5.md); the column exists
-- so the hard block is enforceable if a reference row ever appears.

CREATE TABLE IF NOT EXISTS products.listing_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL,
  account_id text NOT NULL,
  prompt jsonb NOT NULL,
  title text,
  selling_points jsonb,
  description text,
  price_minor integer,
  original_price_minor integer,
  price_reason text,
  category_code text,
  reference_summary jsonb,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'generating'
    CHECK (status IN ('generating','draft','ready','publishing','published','failed','archived')),
  publish_product_id uuid,
  external_product_ref text,
  published_at timestamptz,
  error_code text,
  error_message text,
  generation_version integer NOT NULL DEFAULT 1,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listing_drafts_account_status_idx
  ON products.listing_drafts (account_id, status, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS listing_drafts_admin_account_idx
  ON products.listing_drafts (admin_id, account_id, created_at DESC, id);

CREATE TABLE IF NOT EXISTS products.listing_draft_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_id uuid NOT NULL REFERENCES products.listing_drafts(id) ON DELETE CASCADE,
  storage_key text,
  source text NOT NULL CHECK (source IN ('own','ai','reference')),
  is_cover boolean NOT NULL DEFAULT false,
  source_url text,
  source_seller text,
  generation_prompt text,
  checksum text,
  mime_type text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT listing_draft_images_storage_key_required_for_publishable
    CHECK (source = 'reference' OR storage_key IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS listing_draft_images_draft_idx
  ON products.listing_draft_images (draft_id, sort_order, id);
