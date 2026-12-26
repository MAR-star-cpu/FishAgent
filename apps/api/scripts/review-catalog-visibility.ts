import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Store } from '../src/domain.js';
import { ProductService } from '../src/services.js';
import { ProductAutomationService } from '../src/product-automation.js';

export async function verifyCatalogVisibility(store: Store, adminId: string, accountId: string) {
  const service = new ProductService(store, async () => randomUUID());
  const configs = new ProductAutomationService(store, async () => randomUUID());
  const ref = randomUUID(), alias = randomUUID();
  const sync = (externalProductRef: string, externalProductRefs?: string[]) => store.upsertExternalProduct({
    adminId, accountId, item: { externalProductRef, externalProductRefs, title: '精确筛选商品', priceMinor: 2890,
      attributes: {}, sourcePayloadDigest: 'test' }, syncedAt: new Date().toISOString(),
  });
  const { product } = await sync(ref, [alias]);
  const req = { adminId, productId: product.id, requestId: randomUUID(), traceId: randomUUID() };
  const list = () => service.list(adminId, { accountId, page: 1, pageSize: 20 });
  const check = async (visible: boolean) => {
    assert.equal((await list()).items.some(item => item.id === product.id), visible);
    for (const itemRef of [ref, alias, product.id]) {
      assert.equal((await store.findProductAutoReplyEnabled(adminId, accountId, itemRef)).enabled, visible);
    }
    for (const lookup of [{ productId: product.id }, { title: product.title }]) {
      assert.equal(!!await store.getAutoReplyProduct(adminId, { ...lookup, accountId }), visible);
    }
    for (const query of [{}, { keyword: '精确' }, { keywords: ['筛选'] }]) {
      assert.equal((await store.listAutoReplyProducts(adminId, { accountId, ...query })).items.some(p => p.id === product.id), visible);
    }
  };
  await check(true);
  const archived = await service.update({ ...req, expectedConfigVersion: product.configVersion, patch: { status: 'archived' } });
  await check(false);
  const updated = await sync(alias);
  assert.equal(updated.product.id, product.id);
  assert.equal(updated.product.status, 'archived');
  assert.equal(updated.product.archivedAt, archived.archivedAt);
  await check(false);
  await assert.rejects(configs.get(adminId, product.id, { forExecution: true }), { code: 'PRODUCT_ARCHIVED' });
  await service.deleteProduct(req);
  assert.equal((await sync(ref)).action, 'skipped_deleted');
  const later = randomUUID();
  const newShape = await store.upsertExternalProduct({ adminId, accountId, syncedAt: new Date().toISOString(),
    item: { externalProductRef: later, externalProductRefs: [later, alias], title: 'Do not import', priceMinor: 999, sourcePayloadDigest: 'test' } });
  assert.equal(newShape.action, 'skipped_deleted');
  assert.equal(newShape.product.title, product.title);
  assert.equal(newShape.product.priceMinor, product.priceMinor);
  assert.equal((await store.findProductAutoReplyEnabled(adminId, accountId, later)).enabled, false);
  assert.equal((await sync(later)).action, 'skipped_deleted');
  assert.equal((await list()).total, 0);
  await check(false);
  const recycled = await store.restoreDeletedProduct(adminId, product.id);
  assert.equal(recycled?.status, 'archived');
  await check(false);
  const restored = await service.update({ ...req, expectedConfigVersion: recycled!.configVersion, patch: { status: 'published' } });
  assert.equal(restored.status, 'published');
  assert.ok(restored.autoReplyEnabledAt && restored.autoReplyEnabledAt >= archived.archivedAt!);
  await check(true);
}
