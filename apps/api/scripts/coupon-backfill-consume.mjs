/**
 * One-time backfill for the stage 3 (D-06) coupon commit=consume change.
 *
 * Before stage 3, commit returned items to `available`, so items that were
 * actually sent are still marked available and could be reserved again.
 * This script repairs that history:
 *
 * - one-time items linked to a `committed` reservation and still
 *   `available` become `consumed`, with consumed_at taken from the linked
 *   reservation's finalized_at and consumed_by_reservation_id /
 *   consumed_by_order_no stamped for reconciliation;
 * - `purpose='image'` batches are shared payloads, not one-time codes:
 *   they are marked reusable=true and their items stay available;
 * - items linked only to `released`/`expired` reservations, and items
 *   with no reservation at all, are never touched.
 *
 * DRY-RUN IS THE DEFAULT. The script only writes when invoked with
 * --execute, after a human has reviewed the dry-run output. Re-running
 * is safe (idempotent): consumed items are no longer candidates, and
 * marking an already-reusable batch reusable is a no-op.
 *
 * Audit: every applied batch writes one `coupon.backfill.consumed` audit
 * row (per-batch counts) plus one `coupon.backfill.completed` run row,
 * so the backfill is reviewable per batch afterwards.
 *
 * Usage:
 *   DATABASE_URL=postgres://... node apps/api/scripts/coupon-backfill-consume.mjs [--json] [--batch-id=<uuid>]
 *   DATABASE_URL=postgres://... node apps/api/scripts/coupon-backfill-consume.mjs --execute [--batch-id=<uuid>]
 */
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { BACKFILL_CANDIDATES_SQL, orderNoFromExecutionKey, parseBackfillArgs, planBackfill } from './coupon-backfill.mjs';

const HELP = `coupon-backfill-consume: one-time stage 3 coupon consume backfill (dry-run by default).
Usage: DATABASE_URL=... node apps/api/scripts/coupon-backfill-consume.mjs [--execute] [--batch-id=<uuid>] [--json]
  --execute    apply the backfill; without it, only print the plan and write nothing.
  --batch-id   limit the backfill to one batch (dry-run or execute).
  --json       print the plan/result as JSON.`;

async function main() {
  let args;
  try {
    args = parseBackfillArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(HELP);
    process.exitCode = 2;
    return;
  }
  if (args.help) { console.info(HELP); return; }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required.');
    process.exitCode = 2;
    return;
  }
  const runId = randomUUID();
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    const candidates = await pool.query(BACKFILL_CANDIDATES_SQL);
    const rows = candidates.rows
      .filter((row) => !args.batchId || String(row.batch_id) === args.batchId)
      .map((row) => ({
        itemId: String(row.item_id),
        batchId: String(row.batch_id),
        batchPurpose: String(row.batch_purpose),
        batchReusable: Boolean(row.batch_reusable),
        reservationId: String(row.reservation_id),
        reservationFinalizedAt: row.reservation_finalized_at ? new Date(String(row.reservation_finalized_at)).toISOString() : null,
        reservationUpdatedAt: row.reservation_updated_at ? new Date(String(row.reservation_updated_at)).toISOString() : null,
        reservationExecutionKey: String(row.reservation_execution_key),
      }));
    const plan = planBackfill(rows);
    if (!args.execute) {
      const output = { mode: 'dry-run', runId, counts: plan.counts, batches: plan.batches };
      if (args.json) console.info(JSON.stringify(output, null, 2));
      else {
        console.info('Coupon backfill plan (DRY-RUN — nothing was written)');
        console.info(`  to consume      : ${plan.counts.consume}`);
        console.info(`  image -> reusable: ${plan.counts.markReusable}`);
        console.info(`  already reusable : ${plan.counts.skip}`);
        for (const [batchId, summary] of Object.entries(plan.batches)) {
          console.info(`  batch ${batchId} consume=${summary.consume} mark_reusable=${summary.markReusable} skip=${summary.skip}`);
        }
        console.info('Review the plan, then re-run with --execute to apply it.');
      }
      return;
    }
    const client = await pool.connect();
    try {
      await client.query('begin');
      const consumedByBatch = new Map();
      const reusableBatches = new Set();
      let consumed = 0;
      let conflicts = 0;
      for (const entry of plan.entries) {
        if (entry.action === 'mark_reusable') { reusableBatches.add(entry.batchId); continue; }
        if (entry.action !== 'consume') continue;
        const updated = await client.query(
          `update coupons.coupon_items set status='consumed', reserved_until=null,
             consumed_at=$3::timestamptz, consumed_by_reservation_id=$2::uuid, consumed_by_order_no=$4
           where id=$1::uuid and status='available' returning id`,
          [entry.itemId, entry.reservationId, entry.reservationFinalizedAt ?? new Date().toISOString(), orderNoFromExecutionKey(entry.reservationExecutionKey) ?? null],
        );
        if ((updated.rowCount ?? 0) !== 1) { conflicts += 1; continue; }
        consumed += 1;
        consumedByBatch.set(entry.batchId, (consumedByBatch.get(entry.batchId) ?? 0) + 1);
      }
      let markedReusable = 0;
      for (const batchId of reusableBatches) {
        const updated = await client.query(
          "update coupons.coupon_batches set reusable=true, version=version+1, updated_at=now() where id=$1::uuid and reusable=false returning id",
          [batchId],
        );
        if ((updated.rowCount ?? 0) === 1) markedReusable += 1;
      }
      const batchIds = [...new Set([...consumedByBatch.keys(), ...reusableBatches])];
      const accounts = batchIds.length > 0
        ? await client.query('select id, account_id from coupons.coupon_batches where id = any($1::uuid[])', [batchIds])
        : { rows: [] };
      const accountByBatch = new Map(accounts.rows.map((row) => [String(row.id), String(row.account_id)]));
      const auditDigest = (payload) => createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      for (const [batchId, count] of consumedByBatch) {
        await client.query(
          `insert into observability.audit_events(id, actor_type, account_id, action, target_ref, request_id, trace_id, payload_digest, reason)
           values (gen_random_uuid(), 'system', $1, 'coupon.backfill.consumed', $2, $3, $3, $4, 'stage3-backfill')`,
          [accountByBatch.get(batchId) ?? null, batchId, `coupon-backfill:${runId}`, auditDigest({ batchId, consumed: count, runId })],
        );
      }
      for (const batchId of reusableBatches) {
        await client.query(
          `insert into observability.audit_events(id, actor_type, account_id, action, target_ref, request_id, trace_id, payload_digest, reason)
           values (gen_random_uuid(), 'system', $1, 'coupon.backfill.reusable', $2, $3, $3, $4, 'stage3-backfill')`,
          [accountByBatch.get(batchId) ?? null, batchId, `coupon-backfill:${runId}`, auditDigest({ batchId, runId })],
        );
      }
      await client.query(
        `insert into observability.audit_events(id, actor_type, account_id, action, target_ref, request_id, trace_id, payload_digest, reason)
         values (gen_random_uuid(), 'system', null, 'coupon.backfill.completed', 'coupon-backfill', $1, $1, $2, 'stage3-backfill')`,
        [`coupon-backfill:${runId}`, auditDigest({ runId, consumed, markedReusable, conflicts, batchId: args.batchId ?? null })],
      );
      await client.query('commit');
      const output = { mode: 'executed', runId, consumed, markedReusable, conflicts, batches: plan.batches };
      if (args.json) console.info(JSON.stringify(output, null, 2));
      else {
        console.info('Coupon backfill applied');
        console.info(`  consumed        : ${consumed}`);
        console.info(`  image -> reusable: ${markedReusable}`);
        if (conflicts > 0) console.info(`  skipped (changed concurrently): ${conflicts}`);
        console.info(`  audit run id    : coupon-backfill:${runId}`);
      }
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error(JSON.stringify({ event: 'coupon_backfill_failed', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

await main();
