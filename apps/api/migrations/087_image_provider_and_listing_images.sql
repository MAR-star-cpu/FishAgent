-- Stage 6 M2 (OVERALL_PLAN D-11/D-12, AUTO_LISTING_DESIGN §3.3): AI image
-- generation provider config + per-draft image generation budget.
--
-- 1. Widen the credential_refs purpose CHECK so one image-provider config
--    can live beside the text model_client configs, reusing the same
--    encrypted credential store (ApiKeyCredentialService + credential-crypto,
--    no new key management). One active image config per account is enforced
--    in ImageProviderSettingsService — the DB-level UNIQUE on
--    (account_id, kind, purpose) was dropped by 024 for primary/backup, so
--    the service owns the one-per-account check for both purposes.
-- 2. image_generation_count on listing_drafts: counts every image
--    generation attempt (initial generation + regenerate-image), successful
--    or not, so the per-draft cap of 6 (AUTO_LISTING_DESIGN §7.2, "含重试")
--    is enforceable and auditable. Only successful generations produce
--    image rows; a failed attempt still consumes one unit of budget.
ALTER TABLE accounts.credential_refs
  DROP CONSTRAINT IF EXISTS credential_refs_purpose_check;
ALTER TABLE accounts.credential_refs
  ADD CONSTRAINT credential_refs_purpose_check
  CHECK (purpose IN ('model_client', 'image_model_client'));

ALTER TABLE products.listing_drafts
  ADD COLUMN IF NOT EXISTS image_generation_count integer NOT NULL DEFAULT 0;
