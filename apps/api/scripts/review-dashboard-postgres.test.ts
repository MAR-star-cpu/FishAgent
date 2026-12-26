import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { Pool } from 'pg';
import { DashboardService } from '../src/dashboard.js';
import { PostgresStore } from '../src/store-postgres.js';
import { verifyCatalogVisibility } from './review-catalog-visibility.js';

const url = process.env.FISH_FIX_TEST_DATABASE_URL;
if (!url) throw new Error('Set FISH_FIX_TEST_DATABASE_URL to an isolated migrated PostgreSQL database');

async function setup(t: TestContext) {
  const store = new PostgresStore(url!);
  const db = new Pool({ connectionString: url });
  t.after(async () => { await db.end(); await store.close(); });
  const admin = await store.createAdmin({ email: randomUUID() + '@example.test', passwordHash: 'fixture', displayName: 'Test' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: randomUUID() });
  return { store, db, adminId: admin.id, accountId: account.id };
}

test('PostgreSQL catalog keeps local visibility and alias gates through remote synchronization', async t => {
  const { store, adminId, accountId } = await setup(t);
  await verifyCatalogVisibility(store, adminId, accountId);
});

test('PostgreSQL counts all paid orders, ranks all products and needs actual automation evidence', async t => {
  const { store, db, adminId, accountId } = await setup(t);
  const service = new DashboardService(store);
  const now = new Date('2026-12-25T12:00:00.000Z');
  const product = await store.createProduct({ adminId, accountId, title: 'Ranked', status: 'published' });
  await db.query(`insert into products.products (account_id,title,status)
    select $1, 'Product ' || i, 'published' from generate_series(1,1001) i`, [accountId]);
  await db.query(`insert into orders.orders(order_no,account_id,buyer_id,buyer_name,item_id,item_title,product_id,amount_minor,
      payment_status,order_status,delivery_status,after_sales_status,delivery_type,created_at)
    select 'fixture-'||i, $1, 'test','Test Buyer','sku','Ranked',$2,1000,'paid','open','delivered','none','manual',$3
    from generate_series(1,1001) i`, [accountId, product.id, now]);
  const query = () => service.getSnapshot(adminId, now, { accountId, range: 'today' });
  const manual = await query();
  assert.equal(manual.totalSales, 10010);
  assert.equal(manual.todayOrderAmount, 10010);
  assert.equal(manual.selectedRangeSales, 10010);
  assert.equal(manual.trend[12]?.salesAmount, 10010);
  assert.equal(manual.productRank[0]?.title, 'Ranked');
  assert.equal(manual.productRank[0]?.orders, '1001');
  assert.equal(manual.autoDeliveryAttempts, 0);
  assert.equal(manual.autoProcessRate, 0);
  for (const [i, status] of ['succeeded', 'manual_review', 'failed', 'unknown', 'skipped'].entries()) {
    const executionKey = `paid_auto_delivery:${accountId}:fixture-${i + 1}`;
    await store.claimAutomationExecution({ executionKey, fingerprint: 'test', ownerToken: 'fixture', leaseUntil: new Date(Date.now()+60_000).toISOString() });
    await store.completeAutomationExecution({ executionKey, ownerToken: 'fixture', result: { status }, retryable: false });
  }
  const automated = await query();
  assert.equal(automated.autoDeliveryAttempts, 4);
  assert.equal(automated.autoDeliverySuccesses, 1);
  assert.equal(automated.autoProcessRate, 25);
  assert.equal(automated.trend[12]?.autoProcessRate, 25);
  const other = await service.getSnapshot(adminId, now, { accountId, range: 'custom', from: '2026-12-26', to: '2026-12-26' });
  assert.equal(other.selectedRangeSales, 0);
  assert.equal(other.totalSales, 10010);
  await assert.rejects(service.getSnapshot(randomUUID(), now, { accountId }), { code: 'FORBIDDEN' });
});
