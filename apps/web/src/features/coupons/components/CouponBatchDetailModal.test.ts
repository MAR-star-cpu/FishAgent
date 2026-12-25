import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CouponBatchDetailModal } from './CouponBatchDetailModal';
import type { CouponBatchVM } from '../types';

const batch: CouponBatchVM = {
  batchId: '1',
  accountId: 'account-001',
  label: '测试卡券',
  purpose: 'text',
  status: 'active',
  version: 3,
  updatedAt: '2026-09-19T16:20:00.000Z',
  bindings: [],
  reusable: false,
  items: [
    { id: 'i-1', batchId: '1', maskedLabel: 'AB-••••-01', status: 'available' },
    { id: 'i-2', batchId: '1', maskedLabel: 'AB-••••-02', status: 'reserved', reservedUntil: '2026-09-20T10:00:00Z' },
    { id: 'i-3', batchId: '1', maskedLabel: 'AB-••••-03', status: 'consumed', consumedAt: '2026-09-20T09:00:00Z', consumedByOrderNo: 'O-9', consumedByReservationId: 'r-1' },
  ],
};

describe('CouponBatchDetailModal (stage 3 D-06)', () => {
  it('shows counts by status and the consumed row with time and order number', () => {
    const html = renderToStaticMarkup(createElement(CouponBatchDetailModal, { batch, onClose: vi.fn() }));
    expect(html).toContain('可用 <b>1</b>');
    expect(html).toContain('已预留 <b>1</b>');
    expect(html).toContain('已核销 <b>1</b>');
    expect(html).toContain('共 <b>3</b> 条');
    expect(html).toContain('一次性批次');
    expect(html).toContain('AB-••••-03');
    expect(html).toContain('已核销');
    expect(html).toContain('核销于 2026-09-20 09:00:00 · 订单 O-9');
    expect(html).toContain('预留至 2026-09-20 10:00:00');
    expect(html).toContain('已核销（1）');
  });

  it('marks reusable batches and shows the empty state for an empty batch', () => {
    const reusable = renderToStaticMarkup(createElement(CouponBatchDetailModal, { batch: { ...batch, reusable: true }, onClose: vi.fn() }));
    expect(reusable).toContain('可复用批次');
    const empty = renderToStaticMarkup(createElement(CouponBatchDetailModal, { batch: { ...batch, items: [] }, onClose: vi.fn() }));
    expect(empty).toContain('该批次暂无条目。');
  });
});
