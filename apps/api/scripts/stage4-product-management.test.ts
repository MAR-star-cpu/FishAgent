import { verifyCatalogVisibility } from './review-catalog-visibility.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { ProductService, ServiceError } from '../src/services.js';

function rejectsWithCode(promise: Promise<unknown>, code: string) {
  return assert.rejects(promise, (error: unknown) => error instanceof ServiceError && error.code === code);
}

async function fixture() {
  const store = new MemoryStore();
  const service = new ProductService(store, async () => 'audit-id');
  const admin = await store.createAdmin({ email: `stage4-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 4' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage4-${Date.now()}-${Math.random()}` });
  const otherAccount = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage4-other-${Date.now()}-${Math.random()}` });
  return { store, service, admin, account, otherAccount };
}

async function createPublished(fixtureValue: Awaited<ReturnType<typeof fixture>>, title: string) {
  return fixtureValue.service.create({ adminId: fixtureValue.admin.id, accountId: fixtureValue.account.id, title, status: 'published', requestId: 'stage4', traceId: 'stage4' });
}

function req(fixtureValue: Awaited<ReturnType<typeof fixture>>) {
  return { adminId: fixtureValue.admin.id, requestId: 'stage4', traceId: 'stage4' };
}

test('stage4: archive records the pre-archive status and restore returns to it', async () => {
  const value = await fixture();
  const product = await createPublished(value, '归档恢复');
  const archived = await value.service.update({ ...req(value), productId: product.id, expectedConfigVersion: product.configVersion, patch: { status: 'archived' } });
  assert.equal(archived.status, 'archived');
  assert.equal(archived.archivedFromStatus, 'published');
  assert.ok(archived.archivedAt);
  // The default list hides archived products; an explicit status filter shows them.
  const listed = await value.service.list(value.admin.id, { accountId: value.account.id, page: 1, pageSize: 20 });
  assert.equal(listed.items.some((item) => item.id === product.id), false);
  const archivedList = await value.service.list(value.admin.id, { accountId: value.account.id, status: 'archived', page: 1, pageSize: 20 });
  assert.equal(archivedList.items.some((item) => item.id === product.id), true);
  // Restore ignores the requested status and returns to the pre-archive one.
  const restored = await value.service.update({ ...req(value), productId: product.id, expectedConfigVersion: archived.configVersion, patch: { status: 'draft' } });
  assert.equal(restored.status, 'published');
  assert.equal(restored.archivedAt, undefined);
  assert.equal(restored.archivedFromStatus, undefined);
});

test('stage4: archive of an archived product and other status writes are refused', async () => {
  const value = await fixture();
  const product = await createPublished(value, '重复归档');
  const archived = await value.service.update({ ...req(value), productId: product.id, expectedConfigVersion: product.configVersion, patch: { status: 'archived' } });
  await rejectsWithCode(
    value.service.update({ ...req(value), productId: product.id, expectedConfigVersion: archived.configVersion, patch: { status: 'archived' } }),
    'INVALID_PRODUCT_STATUS_TRANSITION',
  );
  const draft = await value.service.create({ adminId: value.admin.id, accountId: value.account.id, title: '草稿改状态', requestId: 'stage4', traceId: 'stage4' });
  await rejectsWithCode(
    value.service.update({ ...req(value), productId: draft.id, expectedConfigVersion: draft.configVersion, patch: { status: 'published' } }),
    'INVALID_PRODUCT_STATUS_TRANSITION',
  );
});

test('stage4: soft delete hides the product everywhere and the recycle bin restores it', async () => {
  const value = await fixture();
  const product = await createPublished(value, '软删除');
  const deleted = await value.service.deleteProduct({ ...req(value), productId: product.id, reason: 'test' });
  assert.equal(deleted.deletedReason, 'test');
  assert.ok(deleted.deletedAt);
  await rejectsWithCode(value.service.get(value.admin.id, product.id), 'NOT_FOUND');
  const listed = await value.service.list(value.admin.id, { accountId: value.account.id, page: 1, pageSize: 20 });
  assert.equal(listed.items.some((item) => item.id === product.id), false);
  const bin = await value.service.listDeleted(value.admin.id, { accountId: value.account.id, page: 1, pageSize: 20 });
  assert.equal(bin.items.some((item) => item.id === product.id), true);
  await rejectsWithCode(value.service.deleteProduct({ ...req(value), productId: product.id }), 'NOT_FOUND');
  const restored = await value.service.restoreDeletedProduct({ ...req(value), productId: product.id });
  assert.equal(restored.status, 'published');
  assert.equal(restored.deletedAt, undefined);
  const found = await value.service.get(value.admin.id, product.id);
  assert.equal(found.id, product.id);
});

test('stage4 B-1: PATCH on a soft-deleted product is refused and restore keeps the original title', async () => {
  const value = await fixture();
  const product = await createPublished(value, '删后改标题');
  const deleted = await value.service.deleteProduct({ ...req(value), productId: product.id });
  assert.ok(deleted.deletedAt);
  await rejectsWithCode(
    value.service.update({ ...req(value), productId: product.id, expectedConfigVersion: deleted.configVersion, patch: { title: 'MUTATED-AFTER-DELETE' } }),
    'NOT_FOUND',
  );
  const restored = await value.service.restoreDeletedProduct({ ...req(value), productId: product.id });
  assert.equal(restored.title, '删后改标题');
});

test('stage4: sync never resurrects a soft-deleted product', async () => {
  const value = await fixture();
  const product = await value.store.createProduct({ adminId: value.admin.id, accountId: value.account.id, externalProductRef: 'XY-DEL-1', title: '同步跳过', status: 'published' });
  await value.service.deleteProduct({ ...req(value), productId: product.id });
  const result = await value.store.upsertExternalProduct({
    adminId: value.admin.id,
    accountId: value.account.id,
    syncedAt: '2026-12-25T00:00:00.000Z',
    item: { externalProductRef: 'XY-DEL-1', title: '同步跳过', priceMinor: 100, sourcePayloadDigest: 'digest' },
  });
  assert.equal(result.action, 'skipped_deleted');
  await rejectsWithCode(value.service.get(value.admin.id, product.id), 'NOT_FOUND');
});

test('stage4: SKU create/list/update/archive with duplicate-code and coupon-batch guards', async () => {
  const value = await fixture();
  const product = await createPublished(value, 'SKU 管理');
  const batch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: '卡券', purpose: 'text' });
  const otherBatch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.otherAccount.id, label: '别人的卡券', purpose: 'text' });
  const sku = await value.service.createSku({ ...req(value), productId: product.id, sku: { skuCode: 'BLACK-M', priceMinor: 1990, specName: '颜色', specValue: '黑色', stockQuantity: 5, couponBatchId: batch.id } });
  assert.equal(sku.specName, '颜色');
  assert.equal(sku.stockQuantity, 5);
  assert.equal(sku.couponBatchId, batch.id);
  await rejectsWithCode(
    value.service.createSku({ ...req(value), productId: product.id, sku: { skuCode: 'BLACK-M', priceMinor: 100 } }),
    'PRODUCT_SKU_DUPLICATE',
  );
  await rejectsWithCode(
    value.service.createSku({ ...req(value), productId: product.id, sku: { skuCode: 'OTHER', priceMinor: 100, couponBatchId: otherBatch.id } }),
    'VALIDATION_FAILED',
  );
  await rejectsWithCode(
    value.service.createSku({ ...req(value), productId: product.id, sku: { skuCode: 'VOID', priceMinor: 100, couponBatchId: '00000000-0000-4000-8000-000000000000' } }),
    'VALIDATION_FAILED',
  );
  const updated = await value.service.updateSku({ ...req(value), productId: product.id, skuId: sku.id, patch: { stockQuantity: 3, specValue: '纯黑' } });
  assert.equal(updated.stockQuantity, 3);
  assert.equal(updated.specValue, '纯黑');
  const archived = await value.service.archiveSku({ ...req(value), productId: product.id, skuId: sku.id });
  assert.equal(archived.status, 'archived');
  assert.deepEqual((await value.service.listSkus(value.admin.id, product.id)).map((item) => item.id), []);
  assert.deepEqual((await value.service.listSkus(value.admin.id, product.id, true)).map((item) => item.id), [sku.id]);
  const restored = await value.service.updateSku({ ...req(value), productId: product.id, skuId: sku.id, patch: { status: 'active' } });
  assert.equal(restored.status, 'active');
});

test('memory catalog respects archive, aliases and deletion until explicit restoration', async () => {
  const { store, admin, account } = await fixture();
  await verifyCatalogVisibility(store, admin.id, account.id);
});
