import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OrderRowCancelButton, OrderTable } from './OrderTable';
import type { OrderVM } from '../types';

const order = {
  orderNo: 'O-1', accountId: 'A', buyerId: 'buyer-1', buyerNickname: '买家昵称', buyerName: '买家姓名', buyerAvatarUrl: 'https://img.example/avatar.png', itemId: 'I-1', itemTitle: '测试商品', itemImageUrl: 'https://img.example/product.png', amountMinor: 1990,
  paymentStatus: 'paid', orderStatus: 'open', deliveryStatus: 'delivered', afterSalesStatus: 'none', deliveryType: 'manual', createdAt: '2026-09-20T09:00:00Z', configVersion: 1,
} as OrderVM & { buyerAvatarUrl?: string };

describe('OrderTable', () => {
  it('renders the requested columns while keeping the detail action', () => {
    const html = renderToStaticMarkup(createElement(OrderTable, { orders: [order], page: 1, totalPages: 1, total: 1, onPageChange: vi.fn(), onOpen: vi.fn() }));
    expect(html).toContain('订单号');
    expect(html).toContain('买家昵称');
    expect(html).toContain('商品名称');
    expect(html).toContain('金额');
    expect(html).toContain('下单时间');
    expect(html).toContain('当前状态');
    expect(html).toContain('操作');
    expect(html).toContain('查看详情');
    expect(html).toContain('title="买家姓名：买家姓名"');
    expect(html).toContain('<strong>买家昵称</strong>');
    expect(html).toContain('<span class="orders-product-thumb"><img src="https://img.example/product.png" alt=""/></span><strong>测试商品</strong>');
    expect(html).toContain('<span class="orders-avatar"><img src="https://img.example/avatar.png" alt=""/></span>');
    expect(html).not.toContain('<small>buyer-1</small>');
    expect(html).not.toContain('<small>I-1</small>');
    expect(html).toContain('待收货');
    expect(html).not.toContain('支付状态');
    expect(html).not.toContain('发货状态');
    expect(html).not.toContain('售后');
    expect(html).not.toContain('账号');
  });

  it('does not substitute the buyer name or item id for missing display fields', () => {
    const html = renderToStaticMarkup(createElement(OrderTable, { orders: [{ ...order, buyerNickname: undefined, itemTitle: 'I-1' }], page: 1, totalPages: 1, total: 1, onPageChange: vi.fn(), onOpen: vi.fn() }));
    expect(html).toContain('<strong class="orders-product-missing">商品已删除</strong>');
    expect(html).toContain('title="商品已删除或暂无本地商品信息"');
    expect(html).not.toContain('<strong>买家姓名</strong>');
    expect(html).not.toContain('<strong>I-1</strong>');
    expect(html).not.toContain('<small>buyer-1</small>');
    expect(html).not.toContain('<small>I-1</small>');
  });

  it('keeps an empty avatar circle when no buyer avatar is available', () => {
    const html = renderToStaticMarkup(createElement(OrderTable, { orders: [{ ...order, buyerAvatarUrl: undefined }], page: 1, totalPages: 1, total: 1, onPageChange: vi.fn(), onOpen: vi.fn() }));
    expect(html).toContain('<span class="orders-avatar"></span>');
    expect(html).not.toContain('<span class="orders-avatar">买</span>');
  });

  it('shows coupon delivery mode, completed status, and failed auto-delivery status accurately', () => {
    const html = renderToStaticMarkup(createElement(OrderTable, {
      orders: [
        { ...order, orderNo: 'O-DONE', orderStatus: 'completed', deliveryStatus: 'delivered', deliveryType: 'coupon_only' },
        { ...order, orderNo: 'O-FAIL', orderStatus: 'open', deliveryStatus: 'pending', deliveryType: 'coupon_only', deliveryFailReason: 'DELIVERY_SEND_RESULT_UNKNOWN' },
      ],
      page: 1,
      totalPages: 1,
      total: 2,
      onPageChange: vi.fn(),
      onOpen: vi.fn(),
    }));
    expect(html).toContain('<small>卡券交付</small>');
    expect(html).toContain('已完成');
    expect(html).toContain('发货失败');
    expect(html).not.toContain('待评价');
  });

  it('renders the retry delivery button only for failed orders and shows loading text while retrying', () => {
    const html = renderToStaticMarkup(createElement(OrderTable, {
      orders: [
        { ...order, orderNo: 'O-DONE', orderStatus: 'completed', deliveryStatus: 'delivered', deliveryType: 'coupon_only' },
        { ...order, orderNo: 'O-PENDING', orderStatus: 'open', deliveryStatus: 'pending', deliveryType: 'coupon_only', deliveryFailReason: undefined },
        { ...order, orderNo: 'O-FAIL-REASON', orderStatus: 'open', deliveryStatus: 'pending', deliveryType: 'coupon_only', deliveryFailReason: 'coupon_delivery_item_unavailable' },
        { ...order, orderNo: 'O-FAIL-RETRYING', orderStatus: 'failed', deliveryStatus: 'failed', deliveryType: 'coupon_only', deliveryFailReason: 'XIANYU_IM_NOT_READY' },
      ],
      page: 1,
      totalPages: 1,
      total: 4,
      onPageChange: vi.fn(),
      onOpen: vi.fn(),
      onRetryDelivery: vi.fn(),
      retryingOrderNos: { 'O-FAIL-RETRYING': true },
    }));
    expect(html).not.toContain('data-testid="order-retry-delivery-O-DONE"');
    expect(html).not.toContain('data-testid="order-retry-delivery-O-PENDING"');
    expect(html).toContain('data-testid="order-retry-delivery-O-FAIL-REASON"');
    expect(html).toContain('>重试发货</button>');
    expect(html).toContain('data-testid="order-retry-delivery-O-FAIL-RETRYING"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('>发货中...</button>');
  });

  it('gates deliver and cancel by delivery status and disables them with a reason (stage 3 D-07)', () => {
    const html = renderToStaticMarkup(createElement(OrderTable, {
      orders: [
        { ...order, orderNo: 'O-PENDING', orderStatus: 'open', deliveryStatus: 'pending', deliveryType: 'coupon_only', deliveryFailReason: undefined },
        { ...order, orderNo: 'O-DELIVERED', orderStatus: 'completed', deliveryStatus: 'delivered', deliveryType: 'coupon_only' },
        { ...order, orderNo: 'O-FAILED', orderStatus: 'failed', deliveryStatus: 'failed', deliveryType: 'coupon_only', deliveryFailReason: 'XIANYU_IM_NOT_READY' },
      ],
      page: 1,
      totalPages: 1,
      total: 3,
      onPageChange: vi.fn(),
      onOpen: vi.fn(),
      onDeliver: vi.fn(),
      onRetryDelivery: vi.fn(),
      onCancelDelivery: vi.fn(),
    }));
    expect(html).toContain('data-testid="order-deliver-O-PENDING"');
    expect(html).toContain('data-testid="order-cancel-delivery-O-PENDING"');
    expect(html).not.toContain('data-testid="order-retry-delivery-O-PENDING"');
    expect(html).toContain('data-testid="order-retry-delivery-O-FAILED"');
    expect(html).toContain('data-testid="order-cancel-delivery-O-FAILED"');
    expect(html).toContain('title="订单已发货"');
    expect(html).toContain('title="订单已发货，不可取消本地发货记录"');
    expect(html).toContain('title="仅取消本地发货记录，不影响闲鱼订单状态"');
    // Stage 3 D-07 / review B-1: the row cancel starts unarmed — no confirm
    // UI is visible until the operator clicks "取消发货" once.
    expect(html).not.toContain('order-cancel-delivery-confirm-');
    expect(html).not.toContain('确认取消');
    // 2 disabled row buttons (deliver + cancel on the delivered order) + 2 disabled pagination buttons on the single page.
    expect((html.match(/disabled=""/g) ?? []).length).toBe(4);
  });

  it('shows delivering text while a deliver is in flight', () => {
    const html = renderToStaticMarkup(createElement(OrderTable, {
      orders: [{ ...order, orderNo: 'O-PENDING', orderStatus: 'open', deliveryStatus: 'pending', deliveryType: 'coupon_only', deliveryFailReason: undefined }],
      page: 1,
      totalPages: 1,
      total: 1,
      onPageChange: vi.fn(),
      onOpen: vi.fn(),
      onDeliver: vi.fn(),
      onCancelDelivery: vi.fn(),
      deliveringOrderNos: { 'O-PENDING': true },
    }));
    expect(html).toContain('data-testid="order-deliver-O-PENDING"');
    expect(html).toContain('>发货中...</button>');
    expect(html).toContain('>取消发货</button>');
    expect(html).toMatch(/disabled="" title="已开始发货，请等待平台回执" data-testid="order-cancel-delivery-O-PENDING"/);
  });

  it('withdraws an armed cancellation when a concurrent dispatch wins', () => {
    const html = renderToStaticMarkup(createElement(OrderRowCancelButton, {
      orderNo: 'started', disabledReason: '已开始发货，请等待平台回执', armed: true,
      onArm: vi.fn(), onConfirm: vi.fn(), onDisarm: vi.fn(),
    }));
    expect(html).not.toContain('确认取消');
    expect(html).toContain('disabled=""');
  });
});

// Stage 3 D-07 / review B-1: the row cancel button needs two clicks — the
// first click only arms the confirm state, the confirm click fires the
// cancel action. This workspace's unit tests run in a node environment with
// no DOM, so clicks are simulated by calling the hook-free presentational
// OrderRowCancelButton directly and invoking the rendered buttons' onClick
// handlers (the same callbacks React wires to the real buttons).
type ButtonElement = ReactElement<{ children?: unknown; onClick: () => void }>;

function collectButtons(element: ReactElement): ButtonElement[] {
  const found: ButtonElement[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const el = node as ReactElement<{ children?: unknown }>;
    if (el.type === 'button') found.push(el as ButtonElement);
    visit(el.props?.children);
  };
  visit(element);
  return found;
}

describe('OrderRowCancelButton (stage 3 D-07, review B-1)', () => {
  it('first click only arms the confirm state and never calls the cancel action; confirm calls it', () => {
    const onArm = vi.fn();
    const onConfirm = vi.fn();
    const onDisarm = vi.fn();

    const unarmed = OrderRowCancelButton({ orderNo: 'O-PENDING', armed: false, onArm, onConfirm, onDisarm });
    const unarmedButtons = collectButtons(unarmed);
    expect(unarmedButtons).toHaveLength(1);
    expect(unarmedButtons[0].props.children).toBe('取消发货');
    unarmedButtons[0].props.onClick();
    expect(onArm).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    const armed = OrderRowCancelButton({ orderNo: 'O-PENDING', armed: true, onArm, onConfirm, onDisarm });
    const armedHtml = renderToStaticMarkup(armed);
    expect(armedHtml).toContain('仅取消本地发货记录，不影响闲鱼订单状态，确认取消？');
    expect(armedHtml).toContain('data-testid="order-cancel-delivery-confirm-O-PENDING"');
    expect(armedHtml).toContain('>确认取消</button>');
    expect(armedHtml).toContain('>返回</button>');
    const armedButtons = collectButtons(armed);
    expect(armedButtons).toHaveLength(2);
    expect(armedButtons[0].props.children).toBe('确认取消');
    armedButtons[0].props.onClick();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(armedButtons[1].props.children).toBe('返回');
    armedButtons[1].props.onClick();
    expect(onDisarm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('shows the cancelling state in both the armed and unarmed forms', () => {
    const unarmed = renderToStaticMarkup(OrderRowCancelButton({ orderNo: 'O-PENDING', cancelling: true, armed: false, onArm: vi.fn(), onConfirm: vi.fn(), onDisarm: vi.fn() }));
    expect(unarmed).toContain('>取消中...</button>');
    const armed = renderToStaticMarkup(OrderRowCancelButton({ orderNo: 'O-PENDING', cancelling: true, armed: true, onArm: vi.fn(), onConfirm: vi.fn(), onDisarm: vi.fn() }));
    expect(armed).toContain('>取消中...</button>');
    expect(armed).toContain('disabled=""');
  });
});
