import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Pool } from 'pg';
import { PostgresStore } from '../src/store-postgres.js';
import { verifyDeliveryRecords } from './delivery-record-concurrency.js';

const url = process.env.FISH_FIX_TEST_DATABASE_URL;
if (!url) throw new Error('Set FISH_FIX_TEST_DATABASE_URL to an isolated migrated PostgreSQL database');

test('PostgreSQL serializes competing transitions and preserves consumption on migration replay', { timeout: 35000 }, async t => {
  const store = new PostgresStore(url!);
  const pool = new Pool({ connectionString: url, max: 1 });
  t.after(async () => { await pool.end(); await store.close(); });
  const { consumed, reusable, accountId } = await verifyDeliveryRecords(store);
  const states = () => pool.query('select status, consumed_at from coupons.coupon_items where id=$1', [consumed]);
  const receipt = (await states()).rows[0];
  assert.equal(receipt.status, 'consumed');
  assert.ok(receipt.consumed_at);
  const repeat = async () => {
    for (const file of ['040_reusable_coupons.sql', '047_order_delivery_records.sql', '093_delivery_coupon_receipts.sql']) {
      await pool.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    }
  };
  await repeat();
  assert.deepEqual((await states()).rows[0], receipt);
  // Reproduce a pre-fix replay while the immutable reservation keys still exist.
  await pool.query("update coupons.coupon_items set status='available',consumed_at=null where id=$1", [consumed]);
  await repeat();
  assert.equal((await states()).rows[0].status, 'consumed');
  assert.ok((await states()).rows[0].consumed_at);
  const records = await pool.query(`select coupon_reusable, status from orders.delivery_records
    where account_id=$1 and coupon_item_id=$2`, [accountId, reusable]);
  assert.deepEqual(records.rows, Array(2).fill({ coupon_reusable: true, status: 'succeeded' }));
});
