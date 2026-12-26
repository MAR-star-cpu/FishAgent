import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Store } from '../src/domain.js';
import { OrderDeliveryService } from '../src/order-delivery.js';
import { XianyuProductAutomationExecutionAdapter } from '../src/product-automation-xianyu.js';
import { OrderService } from '../src/services.js';
import type { XianyuMtopClient } from '../src/xianyu-mtop.js';

/** Same contract over the two stores. Only the external platforms are synthetic. */
export async function verifyDeliveryRecords(store: Store) {
  const admin = await store.createAdmin({ email: randomUUID() + '@example.test', displayName: 'Test', passwordHash: 'fixture' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: randomUUID() });
  const scope = { adminId: admin.id, accountId: account.id };
  const product = await store.createProduct({ ...scope, externalProductRef: randomUUID(), title: 'Test Product', status: 'published' });
  const chat = await store.createConversation({ ...scope, buyerRef: 'fixture-buyer', buyerDisplayName: 'Test Buyer', externalConversationRef: randomUUID() });
  const create = (orderNo: string) => store.createOrder({ adminId: admin.id, order: {
    orderNo, accountId: account.id, buyerId: 'fixture-buyer', buyerName: 'Test Buyer',
    itemId: product.externalProductRef!, itemTitle: product.title, productId: product.id, conversationId: chat.id,
    amountMinor: 1000, paymentStatus: 'paid', orderStatus: 'open', deliveryStatus: 'pending',
    afterSalesStatus: 'none', deliveryType: 'coupon_only', source: 'xianyu',
  } });
  const facts = (orderNo: string) => ({ orderNo, buyerId: 'fixture-buyer', itemId: product.externalProductRef,
    paymentStatus: 'paid', orderStatus: 'open', deliveryStatus: 'pending', afterSalesStatus: 'none' });
  const mtop = {
    fetchOrderCandidates: async (_admin: string, _account: string, orderNo: string) => ({ success: true, items: [facts(orderNo)] }),
    readOrderDetail: async (_admin: string, _account: string, orderNo: string) => ({ success: true, detail: facts(orderNo) }),
  } as unknown as XianyuMtopClient;
  const audit = async () => 'fixture';
  let sends = 0;
  const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
  const im = { isReady: async () => true, sendText: async () => {
    sends++;
    if (sends === 1) { started.resolve(); await gate.promise; }
    return { externalMessageRef: 'sent-' + sends };
  } };
  const execution = new XianyuProductAutomationExecutionAdapter(store, () => mtop, () => im as never);
  const deps = { store, orders: new OrderService(store, mtop, audit), productAutomation: {} as never, execution, audit };
  const service = new OrderDeliveryService(deps);
  const makeBatch = async (reusable: boolean) => {
    const batch = await store.createCouponBatch({ ...scope, label: randomUUID(), purpose: 'text', reusable });
    await store.importCouponItems({ adminId: admin.id, batchId: batch.id, contents: [randomUUID()] });
    return batch;
  };
  const shared = await makeBatch(true);
  const args = (orderNo: string, batch = shared) => ({ ...scope, orderNo, requestId: randomUUID(),
    traceId: randomUUID(), idempotencyKey: randomUUID(), couponBatchIds: [batch.id] });
  const getOrder = (orderNo: string) => store.getOrder(admin.id, orderNo, account.id);
  const first = args((await create(randomUUID())).orderNo);
  const delivery = service.deliver(first);
  await Promise.race([started.promise, delivery.then(result => { throw new Error('No IM send: ' + result.record.failureCode); })]);
  try {
    assert.equal((await getOrder(first.orderNo))?.deliveryStatus, 'reserving');
    await assert.rejects(service.cancel(first), { code: 'DELIVERY_IN_PROGRESS' });
    await assert.rejects(service.deliver(args(first.orderNo)), { code: 'DELIVERY_NOT_READY' });
    assert.equal((await service.deliver(first)).idempotent, true);
  } finally { gate.resolve(); }
  const completed = await delivery;
  assert.equal(completed.record.status, 'succeeded');
  assert.equal(completed.record.failureCode, undefined);
  assert.equal(completed.order?.deliveryStatus, 'delivered');
  assert.equal(await store.updateDeliveryRecord({ adminId: admin.id, id: completed.record.id, status: 'cancelled', syncOrder: true }), undefined);
  const second = await service.deliver(args((await create(randomUUID())).orderNo));
  assert.equal(second.record.status, 'succeeded');
  assert.ok(completed.record.couponItemId);
  assert.equal(second.record.couponItemId, completed.record.couponItemId);
  assert.equal(sends, 2);

  const createRecord = async () => {
    const order = await create(randomUUID());
    return store.createDeliveryRecord({ ...scope, orderId: order.id, orderNo: order.orderNo, attempt: 1,
      deliveryType: order.deliveryType, idempotencyKey: randomUUID(), idempotencyScope: 'fixture-' + account.id });
  };
  const pending = await createRecord();
  const cancelled = await service.cancel(args(pending.orderNo));
  assert.equal(cancelled.status, 'cancelled');
  for (const status of ['running', 'succeeded', 'unknown'] as const) {
    assert.equal(await store.updateDeliveryRecord({ adminId: admin.id, id: pending.id, status, syncOrder: true }), undefined);
  }
  assert.equal((await getOrder(pending.orderNo))?.deliveryStatus, 'cancelled');
  assert.equal(sends, 2);
  const race = await createRecord();
  const transitions = await Promise.all((['running', 'cancelled'] as const).map(status =>
    store.updateDeliveryRecord({ adminId: admin.id, id: race.id, status, syncOrder: true })));
  assert.equal(transitions.filter(Boolean).length, 1);
  assert.equal((await getOrder(race.orderNo))?.deliveryStatus, transitions[0] ? 'reserving' : 'cancelled');

  const once = await makeBatch(false);
  const last = args((await create(randomUUID())).orderNo, once);
  const auditFailure = new OrderDeliveryService({ ...deps, audit: async () => { throw new Error('audit unavailable'); } });
  await assert.rejects(auditFailure.deliver(last), /audit unavailable/);
  const replay = await service.deliver(last);
  assert.equal(replay.idempotent, true);
  assert.equal(replay.record.status, 'succeeded');
  assert.equal(replay.order?.deliveryStatus, 'delivered');
  assert.equal(sends, 3);
  const consumed = replay.record.couponItemId!;
  assert.equal((await store.getCouponContent(admin.id, consumed))?.item.status, 'consumed');
  const duplicate = await createRecord();
  await assert.rejects(store.updateDeliveryRecord({ adminId: admin.id, id: duplicate.id, status: 'succeeded',
    couponItemId: consumed, syncOrder: true }), /DELIVERY_COUPON_ALREADY_USED|delivery_records_coupon_item_success_uq/);
  assert.equal((await getOrder(duplicate.orderNo))?.deliveryStatus, 'pending');
  const other = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: randomUUID() });
  const otherBatch = await store.createCouponBatch({ adminId: admin.id, accountId: other.id, label: 'Scoped', purpose: 'text' });
  const alien = await store.importCouponItems({ adminId: admin.id, batchId: otherBatch.id, contents: [randomUUID()] });
  await assert.rejects(store.updateDeliveryRecord({ adminId: admin.id, id: duplicate.id, status: 'succeeded',
    couponItemId: alien.items[0]!.id, syncOrder: true }), /DELIVERY_COUPON_SCOPE_MISMATCH/);
  return { ...scope, consumed, reusable: completed.record.couponItemId };
}
