import { createHash, randomUUID } from 'node:crypto';
import type { ClaimPublishIdempotencyResult, PublishIdempotencyRecord } from './domain.js';
import { ServiceError } from './services.js';

export type { ClaimPublishIdempotencyResult, PublishIdempotencyRecord };

/**
 * Stage 7 N-1 — publish idempotency keys (OVERALL_PLAN D-06 leftover N-1,
 * M3 prerequisite). The draft-level status guards in auto-listing.ts
 * (DRAFT_ALREADY_PUBLISHED / DRAFT_PUBLISHING, claimListingDraftForPublish)
 * stop a second publish from starting, but they cannot answer a client
 * that retries after a lost response: "did my first publish go through?"
 * An idempotency key can. Same key + same publish parameters -> the first
 * result is returned again (replayed: true), no second item is published.
 *
 * Key source (first one wins): the `Idempotency-Key` request header (the
 * web auto-listing client already sends one per publish call), the
 * `idempotencyKey` body field, otherwise the server generates a UUID and
 * returns it in the publish result so the client can reuse it on retry.
 *
 * Storage: `products.listing_publish_idempotency` (migration 088), one row
 * per (draft_id, idempotency_key) — the same (scope, key) + ON CONFLICT
 * pattern as `orders.delivery_records` (see order-delivery.ts). A row is
 * claimed in `in_progress` before any guard runs; it becomes `completed`
 * (with the stored result) only after Xianyu accepted the publish, and
 * `failed` when a guard rejected the request before any MTOP call.
 *
 * Expiry / conflict (all decided in the store claim, under a row lock):
 * - same key + same fingerprint + completed + inside TTL -> replay.
 * - same key + same fingerprint + in_progress + inside lease -> 409
 *   IDEMPOTENCY_IN_PROGRESS (a duplicate is already running; retry later).
 * - same key + same fingerprint + failed, or any status past expiry ->
 *   reclaim the key and run again (a failed or stale attempt never blocks
 *   a retry forever).
 * - same key + different fingerprint + inside TTL/lease -> 409
 *   IDEMPOTENCY_CONFLICT (one key is one request; a changed request needs
 *   a new key).
 *
 * Known residual risk (documented, not hidden): when `publisher.publish()`
 * itself throws, the outcome on Xianyu is unknown — the network may have
 * dropped the response after the item was created. The key is deliberately
 * left `in_progress` in that case (NOT marked failed), so a retry inside
 * the lease is refused and a retry after the lease reclaims the key and
 * re-publishes; that reclaim can duplicate the listing exactly the way a
 * plain retry does today. The key removes the concurrent-double-submit
 * and the replay-after-known-success cases; it cannot turn an unknown
 * MTOP outcome into a known one. The draft stays editable after such a
 * failure, and the operator can check the Xianyu app before retrying.
 *
 * Second residual (review R2, 2026-12-26): once `publisher.publish()` has
 * succeeded, the audit write and the `complete` that stores the result
 * are best-effort — their failure is logged and the success is still
 * returned. If `complete` failed, the key stays `in_progress` until its
 * lease expires; a retry after the lease reclaims the key but then hits
 * `DRAFT_ALREADY_PUBLISHED` (the draft is already published) instead of
 * replaying the first result. The client already holds the first result
 * from the successful call, so this only affects a client that lost the
 * first response AND the `complete` write failed.
 */

/** Completed keys stay replayable for 24h; after that a retry is a new execution. */
export const PUBLISH_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** An in-progress key blocks duplicates for 5 minutes; after that it can be reclaimed. */
export const PUBLISH_IDEMPOTENCY_LEASE_MS = 5 * 60 * 1000;
export const PUBLISH_IDEMPOTENCY_KEY_MAX_LENGTH = 128;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;

/**
 * Validate a client-supplied key, or generate one when the client sent
 * none. A generated key is returned to the caller in the publish result.
 * Keys are opaque client-chosen strings; the only rules are length and a
 * URL/header-safe alphabet (the web client sends `auto-listing-publish-<uuid>`).
 */
export function normalizePublishIdempotencyKey(value: string | undefined): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return `auto-listing-publish-${randomUUID()}`;
  if (trimmed.length > PUBLISH_IDEMPOTENCY_KEY_MAX_LENGTH || !IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'idempotencyKey must be 1–128 chars of letters, digits, "-", "_", "." or "~"');
  }
  return trimmed;
}

/**
 * Canonical fingerprint of one publish request. Two requests with the same
 * key but different parameters are a conflict, not a replay: the image
 * selection, price confirmation, category, spec overrides, postage and
 * location all change what would be published, so they all enter the hash.
 * The fingerprint never contains image bytes — only the selected image ids.
 *
 * Callers must pass the EFFECTIVE values (auto-listing.ts resolves the
 * draft / prompt defaults first): `categoryCode`, `postageMode`,
 * `postageMinor` and `location` fall back to the draft when omitted, so
 * fingerprinting the raw input would make "omitted" and "explicitly the
 * same value" hash differently and falsely conflict (review N-2).
 * `imageIds` / `specOverrides` / `confirmPriceDeviation` have no draft
 * default, so they fingerprint exactly as supplied — an explicit full
 * image list and an omitted list still hash differently (safe direction:
 * a false conflict, never a missed one).
 */
export function publishRequestFingerprint(input: {
  imageIds?: string[];
  confirmPriceDeviation?: boolean;
  categoryCode?: string;
  specOverrides?: Array<{ propertyId: string; propertyName: string; text: string }>;
  postageMode?: string;
  postageMinor?: number;
  location?: string;
}): string {
  const canonical = JSON.stringify({
    imageIds: [...(input.imageIds ?? [])].sort(),
    confirmPriceDeviation: Boolean(input.confirmPriceDeviation),
    categoryCode: input.categoryCode ?? null,
    specOverrides: [...(input.specOverrides ?? [])]
      .map((item) => ({ propertyId: item.propertyId, propertyName: item.propertyName, text: item.text }))
      .sort((a, b) => a.propertyId.localeCompare(b.propertyId) || a.propertyName.localeCompare(b.propertyName)),
    postageMode: input.postageMode ?? null,
    postageMinor: input.postageMinor ?? null,
    location: input.location ?? null,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
