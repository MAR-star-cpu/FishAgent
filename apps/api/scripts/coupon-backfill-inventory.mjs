/**
 * Read-only census for the stage 3 (D-06) coupon backfill.
 *
 * Prints, per batch and in total, the three classes of available items:
 *   committed_available    — linked to a `committed` reservation, still `available`
 *                            (these are the items the backfill will consume,
 *                            except image batches, which become reusable)
 *   released_available     — linked only to `released`/`expired` reservations
 *                            (never sent; the backfill leaves them alone)
 *   never_reserved_available — no reservation record at all (untouched stock)
 * plus the already-consumed / currently-reserved context.
 *
 * Writes nothing. Run this before deciding whether to run
 * coupon-backfill-consume.mjs --execute.
 *
 * Usage:
 *   DATABASE_URL=postgres://... node apps/api/scripts/coupon-backfill-inventory.mjs [--json]
 */
import pg from 'pg';
import { INVENTORY_SQL, summarizeInventory } from './coupon-backfill.mjs';

function main() {
  const json = process.argv.slice(2).includes('--json');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required (read-only connection is enough).');
    process.exitCode = 2;
    return;
  }
  const pool = new pg.Pool({ connectionString: databaseUrl });
  return pool.query(INVENTORY_SQL).then((result) => {
    const summary = summarizeInventory(result.rows.map((row) => ({
      batchId: row.batch_id,
      batchPurpose: row.batch_purpose,
      batchReusable: row.batch_reusable,
      committedAvailable: Number(row.committed_available ?? 0),
      releasedAvailable: Number(row.released_available ?? 0),
      neverReservedAvailable: Number(row.never_reserved_available ?? 0),
      consumed: Number(row.consumed ?? 0),
      reserved: Number(row.reserved ?? 0),
    })));
    if (json) {
      console.info(JSON.stringify(summary, null, 2));
      return;
    }
    console.info('Coupon backfill inventory (read-only)');
    console.info(`  committed + still available : ${summary.totals.committedAvailable}  <- backfill candidates (image batches excluded at apply time)`);
    console.info(`  released/expired + available: ${summary.totals.releasedAvailable}  <- left alone (never sent)`);
    console.info(`  never reserved + available  : ${summary.totals.neverReservedAvailable}  <- untouched stock`);
    console.info(`  already consumed            : ${summary.totals.consumed}`);
    console.info(`  currently reserved          : ${summary.totals.reserved}`);
    for (const batch of summary.batches) {
      if (batch.committedAvailable === 0 && batch.releasedAvailable === 0 && batch.neverReservedAvailable === 0) continue;
      console.info(`  batch ${batch.batchId} purpose=${batch.batchPurpose} reusable=${batch.batchReusable} committed_available=${batch.committedAvailable} released_available=${batch.releasedAvailable} never_reserved_available=${batch.neverReservedAvailable} consumed=${batch.consumed} reserved=${batch.reserved}`);
    }
  }).catch((error) => {
    console.error(JSON.stringify({ event: 'coupon_backfill_inventory_failed', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }).finally(() => pool.end());
}

await main();
