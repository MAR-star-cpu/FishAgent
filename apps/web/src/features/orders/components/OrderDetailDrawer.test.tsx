import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OrderDetailDrawer } from './OrderDetailDrawer';
import type { OrderVM } from '../types';

const baseOrder: OrderVM = {
  orderNo: 'O-SKU-1',
  accountId: 'A',
  accountName: '测试账号',
  buyerId: 'buyer-1',
  buyerName: '买家姓名',
  itemId: 'item-1',
  itemTitle: '测试商品',
  amountMinor: 1990,
  paymentStatus: 'paid',
  orderStatus: 'open',
  deliveryStatus: 'pending',
  afterSalesStatus: 'none',
  deliveryType: 'coupon_only',
  createdAt: '2026-09-20T09:00:00Z',
  conversationId: 'cid/123 456',
  configVersion: 1,
};

describe('OrderDetailDrawer', () => {
  it('renders order skuSpec when present', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: { ...baseOrder, skuSpec: '规格:120 点' },
      phase: 'success',
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
    }));
    expect(html).toContain('<dt>商品规格</dt><dd>规格:120 点</dd>');
  });

  it('renders a clear fallback when order skuSpec is missing', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: baseOrder,
      phase: 'success',
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
    }));
    expect(html).toContain('<dt>商品规格</dt><dd>暂无规格信息</dd>');
  });

  it('keeps an accessible href for middle-click and new-tab navigation', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: baseOrder,
      phase: 'success',
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onOpenConversation: vi.fn(),
    }));
    expect(html).toContain('href="/messages?conversationId=cid%2F123%20456"');
    expect(html).toContain('打开聊天会话');
  });

  it('renders fallback text when the order has no linked conversation', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: { ...baseOrder, conversationId: undefined },
      phase: 'success',
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
    }));
    expect(html).toContain('暂无关联会话');
  });

  it('shows the three delivery actions with the local-only cancel copy (stage 3 D-07)', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: baseOrder,
      phase: 'success',
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
      deliveries: { phase: 'success', records: [], error: null },
      onDeliver: vi.fn(),
      onRetryDelivery: vi.fn(),
      onCancelDelivery: vi.fn(),
    }));
    expect(html).toContain('data-testid="order-deliver-O-SKU-1"');
    expect(html).toContain('>发货</button>');
    expect(html).toContain('data-testid="order-retry-delivery-O-SKU-1"');
    expect(html).toContain('title="暂无交付记录，请先发货"');
    expect(html).toContain('data-testid="order-cancel-delivery-O-SKU-1"');
    expect(html).toContain('title="仅取消本地发货记录，不影响闲鱼订单状态"');
    expect(html).not.toContain('后续交付切片');
  });

  it('disables cancellation once a dispatch is underway', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: { ...baseOrder, deliveryStatus: 'reserving' }, phase: 'success', error: null,
      onClose: vi.fn(), onRetry: vi.fn(), onCancelDelivery: vi.fn(),
    }));
    expect(html).toMatch(/disabled="" title="已开始发货，请等待平台回执" data-testid="order-cancel-delivery-O-SKU-1"/);
  });

  it('renders the deliveries tab with the consumed coupon item (stage 3 D-06)', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: baseOrder,
      phase: 'success',
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
      initialTab: 'deliveries',
      deliveries: {
        phase: 'success',
        records: [{ id: 'd-1', orderNo: 'O-SKU-1', deliveryType: 'coupon_only', status: 'succeeded', attempt: 1, deliveredAt: '2026-09-20T10:00:00Z', externalOutcome: 'known_success', createdAt: '2026-09-20T09:30:00Z', updatedAt: '2026-09-20T10:00:00Z', couponItem: { itemId: 'i-3', batchId: 'B-1', batchLabel: '测试卡券', consumedAt: '2026-09-20T10:00:00Z', consumedByOrderNo: 'O-SKU-1' } }],
        error: null,
      },
    }));
    expect(html).toContain('交付记录（1）');
    expect(html).toContain('已发货');
    expect(html).toContain('测试卡券');
    const instant = new Date('2026-09-20T10:00:00Z');
    const two = (n: number) => String(n).padStart(2, '0');
    expect(html).toContain(`核销于 ${instant.getFullYear()}-${two(instant.getMonth() + 1)}-${two(instant.getDate())} ${two(instant.getHours())}:${two(instant.getMinutes())}`);
    expect(html).toContain('第 1 次尝试');
  });

  it('renders the empty deliveries state when the order has no attempts', () => {
    const html = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: baseOrder,
      phase: 'success',
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
      initialTab: 'deliveries',
      deliveries: { phase: 'success', records: [], error: null },
    }));
    expect(html).toContain('暂无交付记录，该订单还没有发起过发货。');
  });

  it('renders the deliveries loading and error states', () => {
    const loading = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: baseOrder, phase: 'success', error: null, onClose: vi.fn(), onRetry: vi.fn(),
      initialTab: 'deliveries', deliveries: { phase: 'loading', records: [], error: null },
    }));
    expect(loading).toContain('正在加载交付记录…');
    const failed = renderToStaticMarkup(createElement(OrderDetailDrawer, {
      order: baseOrder, phase: 'success', error: null, onClose: vi.fn(), onRetry: vi.fn(),
      initialTab: 'deliveries', deliveries: { phase: 'error', records: [], error: { message: '交付记录加载失败，请稍后重试。' } }, onReloadDeliveries: vi.fn(),
    }));
    expect(failed).toContain('交付记录加载失败');
    expect(failed).toContain('重新加载');
  });
});
