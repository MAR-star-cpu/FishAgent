/**
 * Shared, database-free logic for the stage 3 (D-06) coupon backfill.
 *
 * The one-time backfill repairs history written before commit=consume
 * existed: items that were sent (their reservation is `committed`) but
 * are still `available` must become `consumed`, except for `image`
 * batches, which are shared payloads and are marked reusable instead.
 *
 * The two CLIs that use this module talk to PostgreSQL directly:
 * - coupon-backfill-inventory.mjs (read-only census, three classes)
 * - coupon-backfill-consume.mjs (dry-run by default, --execute applies)
 *
 * Keeping the classification here (pure functions over rows) lets the
 * counting rules be unit-tested without a database; the SQL in the CLIs
 * implements exactly these rules.
 */

/** Rows the inventory census returns, one per batch. */
export const INVENTORY_SQL = `
select b.id as batch_id, b.label as batch_label, b.purpose as batch_purpose,
  coalesce(b.reusable, false) as batch_reusable,
  count(*) filter (
    where i.status = 'available'
      and exists (
        select 1 from coupons.coupon_reservation_items ri
        join coupons.coupon_reservations r on r.id = ri.reservation_id
        where ri.item_id = i.id and r.status = 'committed'
      )
  ) as committed_available,
  count(*) filter (
    where i.status = 'available'
      and not exists (
        select 1 from coupons.coupon_reservation_items ri
        join coupons.coupon_reservations r on r.id = ri.reservation_id
        where ri.item_id = i.id and r.status = 'committed'
      )
      and exists (
        select 1 from coupons.coupon_reservation_items ri
        join coupons.coupon_reservations r on r.id = ri.reservation_id
        where ri.item_id = i.id and r.status in ('released', 'expired')
      )
  ) as released_available,
  count(*) filter (
    where i.status = 'available'
      and not exists (
        select 1 from coupons.coupon_reservation_items ri where ri.item_id = i.id
      )
  ) as never_reserved_available,
  count(*) filter (where i.status = 'consumed') as consumed,
  count(*) filter (where i.status = 'reserved') as reserved,
  count(*) as total
from coupons.coupon_batches b
left join coupons.coupon_items i on i.batch_id = b.id
group by b.id, b.label, b.purpose, b.reusable
order by b.created_at, b.id
`;

/**
 * Candidate rows for the consume backfill: every still-available item
 * linked to a committed reservation, with the linked reservation that
 * finalized last (an item can be linked to several reservations across
 * retries; the latest committed one is the send that counts).
 */
export const BACKFILL_CANDIDATES_SQL = `
select i.id as item_id, i.batch_id, b.purpose as batch_purpose,
  coalesce(b.reusable, false) as batch_reusable,
  r.id as reservation_id, r.finalized_at as reservation_finalized_at,
  r.updated_at as reservation_updated_at,
  r.execution_key as reservation_execution_key
from coupons.coupon_items i
join coupons.coupon_batches b on b.id = i.batch_id
join coupons.coupon_reservation_items ri on ri.item_id = i.id
join coupons.coupon_reservations r on r.id = ri.reservation_id and r.status = 'committed'
where i.status = 'available'
order by i.batch_id, i.id, r.finalized_at desc nulls last, r.id
`;

/**
 * Decide what the backfill does with one candidate row.
 *
 * - `consume`: one-time item that was sent; mark `consumed` with
 *   consumed_at = the linked reservation's finalized_at.
 * - `mark_reusable`: `purpose='image'` batches are shared payloads, never
 *   one-time codes; the batch becomes reusable and its items stay
 *   available (their behaviour is preserved, not silently changed).
 * - `skip`: the batch is already reusable, so a previous backfill (or an
 *   explicit marking) already handled it; nothing to do.
 *
 * @param {{ batchPurpose: string, batchReusable: boolean }} candidate
 */
export function classifyBackfillCandidate(candidate) {
  if (candidate.batchPurpose === 'image') return 'mark_reusable';
  if (candidate.batchReusable === true) return 'skip';
  return 'consume';
}

/**
 * Collapse candidate rows (one per item x linked committed reservation)
 * to one plan entry per item, keeping the latest-finalized linked
 * reservation, then classify each entry.
 *
 * @param {Array<{ itemId: string, batchId: string, batchPurpose: string, batchReusable: boolean, reservationId: string, reservationFinalizedAt: string | null, reservationUpdatedAt?: string | null, reservationExecutionKey: string }>} rows
 * @returns {{ entries: Array<{ itemId: string, batchId: string, batchPurpose: string, action: 'consume' | 'mark_reusable' | 'skip', reservationId: string, reservationFinalizedAt: string | null, reservationExecutionKey: string }>, counts: { consume: number, markReusable: number, skip: number }, batches: Record<string, { consume: number, markReusable: number, skip: number }> }}
 */
export function planBackfill(rows) {
  const byItem = new Map();
  for (const row of rows) {
    const finalizedAt = row.reservationFinalizedAt ?? row.reservationUpdatedAt ?? null;
    const candidate = { ...row, reservationFinalizedAt: finalizedAt };
    const existing = byItem.get(row.itemId);
    if (!existing) { byItem.set(row.itemId, candidate); continue; }
    const nextTime = candidate.reservationFinalizedAt ? Date.parse(candidate.reservationFinalizedAt) : Number.NaN;
    const prevTime = existing.reservationFinalizedAt ? Date.parse(existing.reservationFinalizedAt) : Number.NaN;
    if (!Number.isNaN(nextTime) && (Number.isNaN(prevTime) || nextTime > prevTime)) byItem.set(row.itemId, candidate);
  }
  const entries = [];
  const counts = { consume: 0, markReusable: 0, skip: 0 };
  const batches = {};
  for (const row of byItem.values()) {
    const action = classifyBackfillCandidate({ batchPurpose: row.batchPurpose, batchReusable: row.batchReusable });
    entries.push({
      itemId: row.itemId,
      batchId: row.batchId,
      batchPurpose: row.batchPurpose,
      action,
      reservationId: row.reservationId,
      reservationFinalizedAt: row.reservationFinalizedAt,
      reservationExecutionKey: row.reservationExecutionKey,
    });
    if (action === 'consume') counts.consume += 1;
    else if (action === 'mark_reusable') counts.markReusable += 1;
    else counts.skip += 1;
    const summary = batches[row.batchId] ?? { consume: 0, markReusable: 0, skip: 0 };
    if (action === 'consume') summary.consume += 1;
    else if (action === 'mark_reusable') summary.markReusable += 1;
    else summary.skip += 1;
    batches[row.batchId] = summary;
  }
  return { entries, counts, batches };
}

/**
 * Summarize inventory census rows into the three classes of D-06 plus
 * the already-consumed context, both totals and per-batch.
 *
 * @param {Array<{ batchId: string, batchPurpose: string, batchReusable: boolean, committedAvailable: number, releasedAvailable: number, neverReservedAvailable: number, consumed: number, reserved: number }>} rows
 */
export function summarizeInventory(rows) {
  const totals = { committedAvailable: 0, releasedAvailable: 0, neverReservedAvailable: 0, consumed: 0, reserved: 0 };
  const batches = rows.map((row) => {
    const entry = {
      batchId: String(row.batchId),
      batchPurpose: String(row.batchPurpose),
      batchReusable: Boolean(row.batchReusable),
      committedAvailable: Number(row.committedAvailable ?? 0),
      releasedAvailable: Number(row.releasedAvailable ?? 0),
      neverReservedAvailable: Number(row.neverReservedAvailable ?? 0),
      consumed: Number(row.consumed ?? 0),
      reserved: Number(row.reserved ?? 0),
    };
    totals.committedAvailable += entry.committedAvailable;
    totals.releasedAvailable += entry.releasedAvailable;
    totals.neverReservedAvailable += entry.neverReservedAvailable;
    totals.consumed += entry.consumed;
    totals.reserved += entry.reserved;
    return entry;
  });
  return { totals, batches };
}

/**
 * Best-effort order number for a coupon execution key, mirroring
 * orderNoFromCouponExecutionKey in src/coupon-reservation.ts.
 * Production keys are `{prefix}:{accountId}:{orderNo}`.
 */
export function orderNoFromExecutionKey(executionKey) {
  if (typeof executionKey !== 'string') return undefined;
  const parts = executionKey.split(':');
  if (parts.length < 3) return undefined;
  const orderNo = parts[parts.length - 1]?.trim();
  return orderNo ? orderNo : undefined;
}

export function parseBackfillArgs(argv) {
  const args = { execute: false, json: false, batchId: undefined, help: false };
  for (const arg of argv) {
    if (arg === '--execute') args.execute = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--batch-id=')) args.batchId = arg.slice('--batch-id='.length) || undefined;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return args;
}
