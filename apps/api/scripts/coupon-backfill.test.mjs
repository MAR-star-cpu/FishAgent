import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BACKFILL_CANDIDATES_SQL,
  INVENTORY_SQL,
  classifyBackfillCandidate,
  orderNoFromExecutionKey,
  parseBackfillArgs,
  planBackfill,
  summarizeInventory,
} from './coupon-backfill.mjs';

test('classifyBackfillCandidate consumes one-time items and skips reusable/image batches', () => {
  assert.equal(classifyBackfillCandidate({ batchPurpose: 'text', batchReusable: false }), 'consume');
  assert.equal(classifyBackfillCandidate({ batchPurpose: 'data', batchReusable: false }), 'consume');
  assert.equal(classifyBackfillCandidate({ batchPurpose: 'text', batchReusable: true }), 'skip');
  assert.equal(classifyBackfillCandidate({ batchPurpose: 'image', batchReusable: false }), 'mark_reusable');
  assert.equal(classifyBackfillCandidate({ batchPurpose: 'image', batchReusable: true }), 'mark_reusable');
});

test('planBackfill keeps the latest committed reservation per item and counts by action', () => {
  const plan = planBackfill([
    { itemId: 'item-1', batchId: 'batch-text', batchPurpose: 'text', batchReusable: false, reservationId: 'res-old', reservationFinalizedAt: '2026-12-20T10:00:00.000Z', reservationExecutionKey: 'paid_auto_delivery:account-1:order-1' },
    { itemId: 'item-1', batchId: 'batch-text', batchPurpose: 'text', batchReusable: false, reservationId: 'res-new', reservationFinalizedAt: '2026-12-21T10:00:00.000Z', reservationExecutionKey: 'paid_auto_delivery:account-1:order-2' },
    { itemId: 'item-2', batchId: 'batch-text', batchPurpose: 'text', batchReusable: false, reservationId: 'res-2', reservationFinalizedAt: null, reservationUpdatedAt: '2026-12-22T10:00:00.000Z', reservationExecutionKey: 'manual-delivery:account-1:order-3' },
    { itemId: 'item-3', batchId: 'batch-image', batchPurpose: 'image', batchReusable: false, reservationId: 'res-3', reservationFinalizedAt: '2026-12-22T10:00:00.000Z', reservationExecutionKey: 'paid_auto_delivery:account-1:order-4' },
    { itemId: 'item-4', batchId: 'batch-reusable', batchPurpose: 'text', batchReusable: true, reservationId: 'res-4', reservationFinalizedAt: '2026-12-22T10:00:00.000Z', reservationExecutionKey: 'paid_auto_delivery:account-1:order-5' },
  ]);
  assert.equal(plan.entries.length, 4);
  const first = plan.entries.find((entry) => entry.itemId === 'item-1');
  assert.equal(first?.reservationId, 'res-new');
  assert.equal(first?.reservationFinalizedAt, '2026-12-21T10:00:00.000Z');
  const second = plan.entries.find((entry) => entry.itemId === 'item-2');
  assert.equal(second?.reservationFinalizedAt, '2026-12-22T10:00:00.000Z');
  assert.deepEqual(plan.counts, { consume: 2, markReusable: 1, skip: 1 });
  assert.deepEqual(plan.batches['batch-text'], { consume: 2, markReusable: 0, skip: 0 });
  assert.deepEqual(plan.batches['batch-image'], { consume: 0, markReusable: 1, skip: 0 });
  assert.deepEqual(plan.batches['batch-reusable'], { consume: 0, markReusable: 0, skip: 1 });
});

test('summarizeInventory totals the three D-06 classes', () => {
  const summary = summarizeInventory([
    { batchId: 'b1', batchPurpose: 'text', batchReusable: false, committedAvailable: 3, releasedAvailable: 1, neverReservedAvailable: 5, consumed: 2, reserved: 1 },
    { batchId: 'b2', batchPurpose: 'image', batchReusable: false, committedAvailable: 4, releasedAvailable: 0, neverReservedAvailable: 0, consumed: 0, reserved: 0 },
  ]);
  assert.deepEqual(summary.totals, { committedAvailable: 7, releasedAvailable: 1, neverReservedAvailable: 5, consumed: 2, reserved: 1 });
  assert.equal(summary.batches[1]?.batchPurpose, 'image');
});

test('orderNoFromExecutionKey reads the order number from production keys only', () => {
  assert.equal(orderNoFromExecutionKey('paid_auto_delivery:account-1:order-9'), 'order-9');
  assert.equal(orderNoFromExecutionKey('manual-delivery:account-1:order-9'), 'order-9');
  assert.equal(orderNoFromExecutionKey('review_gift:account-1:order-9'), 'order-9');
  assert.equal(orderNoFromExecutionKey('commit-key'), undefined);
  assert.equal(orderNoFromExecutionKey(''), undefined);
});

test('parseBackfillArgs requires explicit flags and rejects unknown ones', () => {
  assert.deepEqual(parseBackfillArgs([]), { execute: false, json: false, batchId: undefined, help: false });
  assert.equal(parseBackfillArgs(['--execute']).execute, true);
  assert.equal(parseBackfillArgs(['--batch-id=abc']).batchId, 'abc');
  assert.throws(() => parseBackfillArgs(['--apply']), /unknown argument/);
});

test('backfill SQL implements the D-06 class rules', () => {
  assert.match(INVENTORY_SQL, /r\.status = 'committed'/);
  assert.match(INVENTORY_SQL, /r\.status in \('released', 'expired'\)/);
  assert.match(INVENTORY_SQL, /not exists \(\s*select 1 from coupons\.coupon_reservation_items ri where ri\.item_id = i\.id\s*\)/);
  assert.match(BACKFILL_CANDIDATES_SQL, /r\.status = 'committed'/);
  assert.match(BACKFILL_CANDIDATES_SQL, /where i\.status = 'available'/);
});
