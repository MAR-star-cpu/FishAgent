import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { OrderDeliveryService } from '../src/order-delivery.js';
import type { OrderService } from '../src/services.js';
import type { ProductAutomationService } from '../src/product-automation.js';
import type { AutomationExecutionPort } from '../src/product-automation.js';

async function fixture() {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: `stage3-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 3' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage3-${Date.now()}-${Math.random()}` });
  return { store, admin, account };
}

async function proveSend(fixtureValue: Awaited<ReturnType<typeof fixture>>, executionKey: string, orderNo: string): Promise<void> {
  const step = { adminId: fixtureValue.admin.id, accountId: fixtureValue.account.id, orderNo, executionKey, stepKey: 'card:text:0' };
  assert.equal((await fixtureValue.store.beginDeliverySendStep(step)).status, 'ready');
  assert.equal(await fixtureValue.store.completeDeliverySendStep({ ...step, externalRef: 'message-1' }), true);
}

test('stage3: one-time commit consumes the item and a second reservation is refused', async () => {
  const value = await fixture();
  const batch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: 'One-time', purpose: 'text' });
  await value.store.importCouponItems({ adminId: value.admin.id, batchId: batch.id, contents: ['CODE-1'] });
  const key = `paid_auto_delivery:${value.account.id}:order-1`;
  const reserved = await value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch.id], quantity: 1, executionKey: key, purpose: 'delivery' });
  await proveSend(value, key, 'order-1');
  const committed = await value.store.commitCouponReservation({ adminId: value.admin.id, reservationId: reserved.reservationId, executionKey: key });
  assert.equal(committed.status, 'committed');
  const after = await value.store.getCouponBatch(value.admin.id, batch.id);
  assert.equal(after?.availableCount, 0);
  assert.equal(after?.consumedCount, 1);
  assert.equal(after?.items?.[0]?.status, 'consumed');
  assert.equal(after?.items?.[0]?.consumedByReservationId, reserved.reservationId);
  assert.equal(after?.items?.[0]?.consumedByOrderNo, 'order-1');
  assert.ok(after?.items?.[0]?.consumedAt);
  await assert.rejects(
    () => value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch.id], quantity: 1, executionKey: `paid_auto_delivery:${value.account.id}:order-2`, purpose: 'delivery' }),
    /COUPON_DELIVERY_ITEM_UNAVAILABLE/,
  );
});

test('stage3: reusable batch commit returns the item to available', async () => {
  const value = await fixture();
  const batch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: 'Shared link', purpose: 'text', reusable: true });
  assert.equal(batch.reusable, true);
  await value.store.importCouponItems({ adminId: value.admin.id, batchId: batch.id, contents: ['SHARED-LINK'] });
  const key = `paid_auto_delivery:${value.account.id}:order-1`;
  const reserved = await value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch.id], quantity: 1, executionKey: key, purpose: 'delivery' });
  await proveSend(value, key, 'order-1');
  await value.store.commitCouponReservation({ adminId: value.admin.id, reservationId: reserved.reservationId, executionKey: key });
  const after = await value.store.getCouponBatch(value.admin.id, batch.id);
  assert.equal(after?.availableCount, 1);
  assert.equal(after?.consumedCount, 0);
  assert.equal(after?.items?.[0]?.status, 'available');
  const again = await value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch.id], quantity: 1, executionKey: `paid_auto_delivery:${value.account.id}:order-2`, purpose: 'delivery' });
  assert.equal(again.items[0]?.content, 'SHARED-LINK');
});

test('stage3: delivery commit without send proof is refused', async () => {
  const value = await fixture();
  const batch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: 'Codes', purpose: 'text' });
  await value.store.importCouponItems({ adminId: value.admin.id, batchId: batch.id, contents: ['CODE-1'] });
  const key = `paid_auto_delivery:${value.account.id}:order-1`;
  const reserved = await value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch.id], quantity: 1, executionKey: key, purpose: 'delivery' });
  await assert.rejects(
    () => value.store.commitCouponReservation({ adminId: value.admin.id, reservationId: reserved.reservationId, executionKey: key }),
    /COUPON_COMMIT_WITHOUT_SEND_PROOF/,
  );
  // The guard alone (send started, no acknowledgement) is not proof either.
  const step = { adminId: value.admin.id, accountId: value.account.id, orderNo: 'order-1', executionKey: key, stepKey: 'card:text:0' };
  assert.equal((await value.store.beginDeliverySendStep(step)).status, 'ready');
  await assert.rejects(
    () => value.store.commitCouponReservation({ adminId: value.admin.id, reservationId: reserved.reservationId, executionKey: key }),
    /COUPON_COMMIT_WITHOUT_SEND_PROOF/,
  );
  // A release after the send started is quarantined, not silently freed:
  // the guard says a send may have happened.
  const quarantined = await value.store.releaseCouponReservation({ adminId: value.admin.id, reservationId: reserved.reservationId, executionKey: key, reason: 'send_failed' });
  assert.equal(quarantined.status, 'quarantined');
  // Release with no send started at all still returns the item to available.
  const batch2 = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: 'Codes 2', purpose: 'text' });
  await value.store.importCouponItems({ adminId: value.admin.id, batchId: batch2.id, contents: ['CODE-2'] });
  const key2 = `paid_auto_delivery:${value.account.id}:order-2`;
  const reserved2 = await value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch2.id], quantity: 1, executionKey: key2, purpose: 'delivery' });
  const released = await value.store.releaseCouponReservation({ adminId: value.admin.id, reservationId: reserved2.reservationId, executionKey: key2, reason: 'send_failed' });
  assert.equal(released.status, 'released');
  assert.equal((await value.store.getCouponBatch(value.admin.id, batch2.id))?.availableCount, 1);
});

test('stage3: gift commit needs no send guard (acknowledgement is enforced by the send path)', async () => {
  const value = await fixture();
  const batch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: 'Gift', purpose: 'text' });
  await value.store.importCouponItems({ adminId: value.admin.id, batchId: batch.id, contents: ['GIFT-1'] });
  const key = `review_gift:${value.account.id}:order-9`;
  const reserved = await value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch.id], quantity: 1, executionKey: key, purpose: 'gift' });
  const committed = await value.store.commitCouponReservation({ adminId: value.admin.id, reservationId: reserved.reservationId, executionKey: key });
  assert.equal(committed.status, 'committed');
  const after = await value.store.getCouponBatch(value.admin.id, batch.id);
  assert.equal(after?.items?.[0]?.status, 'consumed');
  assert.equal(after?.items?.[0]?.consumedByOrderNo, 'order-9');
});

test('stage3: reusable flag defaults to false and can be flipped by update', async () => {
  const value = await fixture();
  const batch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: 'Plain', purpose: 'text' });
  assert.equal(batch.reusable, false);
  const updated = await value.store.updateCouponBatch({ adminId: value.admin.id, batchId: batch.id, patch: { reusable: true } });
  assert.equal(updated?.reusable, true);
});

test('stage3: deleted conversations can be listed and manually restored', async () => {
  const value = await fixture();
  const first = await value.store.upsertExternalConversation({ adminId: value.admin.id, accountId: value.account.id, externalConversationRef: 'conv-a', buyerRef: 'buyer-a', buyerDisplayName: 'Buyer A' });
  const second = await value.store.upsertExternalConversation({ adminId: value.admin.id, accountId: value.account.id, externalConversationRef: 'conv-b', buyerRef: 'buyer-b', buyerDisplayName: 'Buyer B' });
  const deleted = await value.store.softDeleteConversation(value.admin.id, first.id, 'user_deleted');
  assert.ok(deleted);
  assert.equal(deleted.event.type, 'chat.conversation.deleted');
  const bin = await value.store.listDeletedConversations(value.admin.id, { accountId: value.account.id });
  assert.deepEqual(bin.items.map((item) => item.id), [first.id]);
  assert.deepEqual((await value.store.listConversations(value.admin.id, { accountId: value.account.id })).items.map((item) => item.id), [second.id]);
  const restored = await value.store.restoreDeletedConversation(value.admin.id, first.id);
  assert.ok(restored);
  assert.equal(restored.event.type, 'chat.conversation.restored');
  assert.equal(restored.conversation.deletedAt, undefined);
  assert.deepEqual((await value.store.listConversations(value.admin.id, { accountId: value.account.id })).items.map((item) => item.id).sort(), [first.id, second.id].sort());
  assert.deepEqual((await value.store.listDeletedConversations(value.admin.id, { accountId: value.account.id })).items, []);
  // Restoring a conversation that is not deleted, or does not exist, is a no-op.
  assert.equal(await value.store.restoreDeletedConversation(value.admin.id, first.id), undefined);
  assert.equal(await value.store.restoreDeletedConversation(value.admin.id, 'missing-id'), undefined);
});

test('stage3: delivery records list returns attempts with the consumed coupon item', async () => {
  const value = await fixture();
  const batch = await value.store.createCouponBatch({ adminId: value.admin.id, accountId: value.account.id, label: 'Delivery codes', purpose: 'text' });
  await value.store.importCouponItems({ adminId: value.admin.id, batchId: batch.id, contents: ['DELIVER-1'] });
  const order = await value.store.createOrder({ adminId: value.admin.id, order: { accountId: value.account.id, orderNo: 'order-7', buyerId: 'buyer-7', buyerName: 'Buyer', itemId: 'item-7', itemTitle: 'Item 7', amountMinor: 1000, paymentStatus: 'paid', orderStatus: 'open', deliveryStatus: 'pending', afterSalesStatus: 'none', deliveryType: 'coupon_only' } });
  const key = `manual-delivery:${value.account.id}:order-7`;
  const reserved = await value.store.reserveCoupon({ adminId: value.admin.id, accountId: value.account.id, batchIds: [batch.id], quantity: 1, executionKey: key, purpose: 'delivery' });
  await proveSend(value, key, 'order-7');
  await value.store.commitCouponReservation({ adminId: value.admin.id, reservationId: reserved.reservationId, executionKey: key });
  const itemId = reserved.items[0]?.itemId;
  assert.ok(itemId);
  const record = await value.store.createDeliveryRecord({ adminId: value.admin.id, orderId: order.id, orderNo: 'order-7', accountId: value.account.id, deliveryType: 'coupon_only', idempotencyScope: 'scope', idempotencyKey: 'key-1', attempt: 1 });
  const succeeded = await value.store.updateDeliveryRecord({ adminId: value.admin.id, id: record.id, status: 'succeeded', externalOutcome: 'known_success', externalRef: 'message-1', couponItemId: itemId, deliveredAt: new Date().toISOString() });
  assert.ok(succeeded);
  const service = new OrderDeliveryService({
    store: value.store,
    orders: { get: async () => order } as unknown as OrderService,
    productAutomation: {} as unknown as ProductAutomationService,
    execution: {} as unknown as AutomationExecutionPort,
    audit: async () => 'audit-1',
  });
  const listed = await service.listDeliveries({ adminId: value.admin.id, accountId: value.account.id, orderNo: 'order-7' });
  assert.equal(listed.records.length, 1);
  assert.equal(listed.records[0]?.status, 'succeeded');
  assert.equal(listed.records[0]?.couponItem?.itemId, itemId);
  assert.equal(listed.records[0]?.couponItem?.batchLabel, 'Delivery codes');
  assert.ok(listed.records[0]?.couponItem?.consumedAt);
  assert.equal(listed.records[0]?.couponItem?.consumedByOrderNo, 'order-7');
  // No attempts yet: an empty list, not an error.
  const other = await value.store.createOrder({ adminId: value.admin.id, order: { accountId: value.account.id, orderNo: 'order-8', buyerId: 'buyer-8', buyerName: 'Buyer', itemId: 'item-8', itemTitle: 'Item 8', amountMinor: 1000, paymentStatus: 'paid', orderStatus: 'open', deliveryStatus: 'pending', afterSalesStatus: 'none', deliveryType: 'manual' } });
  const serviceForOther = new OrderDeliveryService({
    store: value.store,
    orders: { get: async () => other } as unknown as OrderService,
    productAutomation: {} as unknown as ProductAutomationService,
    execution: {} as unknown as AutomationExecutionPort,
    audit: async () => 'audit-1',
  });
  assert.deepEqual((await serviceForOther.listDeliveries({ adminId: value.admin.id, accountId: value.account.id, orderNo: 'order-8' })).records, []);
});

test('delivery dispatch, cancellation and coupon receipts have mutually exclusive outcomes', { timeout: 15000 }, async () => {
  const { verifyDeliveryRecords } = await import('./delivery-record-concurrency.js');
  await verifyDeliveryRecords(new MemoryStore());
});
