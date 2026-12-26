import { useState } from 'react';
import type { OrderVM } from '../types';
import { getOrderDisplayStatus, orderDisplayStatusLabel, orderDisplayStatusTone } from '../order-status';
import { formatOrderDate } from './order-date';

export function OrderTable({ orders, page, totalPages, total, onPageChange, onOpen, retryingOrderNos, deliveringOrderNos, cancellingOrderNos, onRetryDelivery, onDeliver, onCancelDelivery }: { orders: OrderVM[]; page: number; totalPages: number; total: number; onPageChange: (page: number) => void; onOpen: (orderNo: string) => void; retryingOrderNos?: Record<string, boolean>; deliveringOrderNos?: Record<string, boolean>; cancellingOrderNos?: Record<string, boolean>; onRetryDelivery?: (order: OrderVM) => void; onDeliver?: (order: OrderVM) => void; onCancelDelivery?: (order: OrderVM) => void }) {
  const allPages = getPageItems(page, totalPages);
  return <div className="orders-table-region">
    <div className="orders-table-scroll">
      <div className="orders-table" role="table" aria-label="订单列表" data-testid="orders-table">
        <div className="orders-row orders-head" role="row"><span>订单号</span><span>买家昵称</span><span>商品名称</span><span>金额</span><span>下单时间</span><span>当前状态</span><span>操作</span></div>
        {orders.map((order) => <OrderRow key={order.orderNo} order={order} retryingOrderNos={retryingOrderNos} deliveringOrderNos={deliveringOrderNos} cancellingOrderNos={cancellingOrderNos} onRetryDelivery={onRetryDelivery} onDeliver={onDeliver} onCancelDelivery={onCancelDelivery} onOpen={onOpen} />)}
      </div>
    </div>
    <nav className="orders-pagination" aria-label="订单列表分页" data-testid="orders-pagination"><span>共 {total} 单</span><div>{<button className="orders-page-button" type="button" onClick={() => onPageChange(page - 1)} disabled={page <= 1}>上一页</button>}{allPages.map((item, index) => item === 'ellipsis' ? <span className="orders-page-ellipsis" key={`ellipsis-${index}`}>…</span> : <button className={`orders-page-button${item === page ? ' active' : ''}`} type="button" key={item} aria-current={item === page ? 'page' : undefined} data-testid={`orders-page-${item}`} onClick={() => onPageChange(item)}>{item}</button>)}<button className="orders-page-button" type="button" onClick={() => onPageChange(page + 1)} disabled={page >= totalPages}>下一页</button></div><span>第 {page} / {totalPages} 页</span></nav>
  </div>;
}

// Stage 3 D-07 / review B-1: the row cancel button uses the same two-step
// confirm as the detail drawer (OrderDetailDrawer cancelArmed) — the first
// click only arms, the confirm click fires the cancel action. Each row owns
// its own armed state so arming one row never arms another.
export function OrderRowCancelButton({ orderNo, cancelling, disabledReason, armed, onArm, onConfirm, onDisarm }: { orderNo: string; cancelling?: boolean; disabledReason?: string; armed: boolean; onArm: () => void; onConfirm: () => void; onDisarm: () => void }) {
  if (armed && !disabledReason) {
    return <span className="orders-cancel-confirm"><span>仅取消本地发货记录，不影响闲鱼订单状态，确认取消？</span><button className="btn danger btn-small" type="button" disabled={cancelling} data-testid={`order-cancel-delivery-confirm-${orderNo}`} onClick={onConfirm}>{cancelling ? '取消中...' : '确认取消'}</button><button className="btn ghost btn-small" type="button" onClick={onDisarm}>返回</button></span>;
  }
  return <button className="btn ghost btn-small orders-cancel-btn" type="button" disabled={cancelling || Boolean(disabledReason)} title={disabledReason ?? '仅取消本地发货记录，不影响闲鱼订单状态'} data-testid={`order-cancel-delivery-${orderNo}`} onClick={onArm}>{cancelling ? '取消中...' : '取消发货'}</button>;
}

function OrderRow({ order, retryingOrderNos, deliveringOrderNos, cancellingOrderNos, onRetryDelivery, onDeliver, onCancelDelivery, onOpen }: { order: OrderVM; retryingOrderNos?: Record<string, boolean>; deliveringOrderNos?: Record<string, boolean>; cancellingOrderNos?: Record<string, boolean>; onRetryDelivery?: (order: OrderVM) => void; onDeliver?: (order: OrderVM) => void; onCancelDelivery?: (order: OrderVM) => void; onOpen: (orderNo: string) => void }) {
  const [cancelArmed, setCancelArmed] = useState(false);
          const buyerNickname = order.buyerNickname?.trim() ?? '';
          const buyerName = order.buyerName?.trim() ?? '';
          const buyerAvatarUrl = normalizeImageUrl(order.buyerAvatarUrl);
          const itemTitle = order.itemTitle?.trim() && order.itemTitle.trim() !== order.itemId.trim() ? order.itemTitle.trim() : '';
          const itemUnavailable = !itemTitle;
          const itemImageUrl = normalizeImageUrl(order.itemImageUrl);
          const status = getOrderDisplayStatus(order);
          const showRetryDelivery = status === 'failed' && Boolean(onRetryDelivery);
          const isRetrying = Boolean(retryingOrderNos?.[order.orderNo]);
          const isDelivering = Boolean(deliveringOrderNos?.[order.orderNo]);
          const isCancelling = Boolean(cancellingOrderNos?.[order.orderNo]);
          // Stage 3 D-07: deliver is a backend-gated action (preview blocks
          // delivered/cancelled orders); the row disables it with the reason
          // instead of letting the click fail silently.
          const deliverDisabledReason = order.deliveryStatus === 'delivered'
            ? '订单已发货'
            : order.deliveryStatus === 'cancelled'
              ? '订单发货已取消'
              : order.deliveryStatus === 'reserving'
                ? '发货进行中，请稍候'
                : order.deliveryStatus === 'partially_delivered'
                  ? '订单已部分发货，请在详情页确认后再发货'
                  : undefined;
          const cancelDisabledReason = isDelivering || isRetrying || order.deliveryStatus === 'reserving'
            ? '已开始发货，请等待平台回执'
            : ['pending', 'failed'].includes(order.deliveryStatus)
            ? undefined
            : order.deliveryStatus === 'delivered'
              ? '订单已发货，不可取消本地发货记录'
              : '当前发货状态不可取消';
          return <div className="orders-row" role="row" data-order-no={order.orderNo}>
          <button className="orders-order-link" type="button" onClick={() => onOpen(order.orderNo)}><strong>{order.orderNo}</strong><small>{order.deliveryType === 'coupon_only' ? '卡券交付' : order.deliveryType === 'no_logistics' ? '免物流' : order.deliveryType === 'mixed' ? '混合交付' : '人工发货'}</small></button>
          <div className="orders-buyer"><span className="orders-avatar">{buyerAvatarUrl ? <img src={buyerAvatarUrl} alt="" onError={(event) => { event.currentTarget.style.display = 'none'; }} /> : null}</span><span title={`买家姓名：${buyerName}`} aria-label={`买家昵称，悬浮查看买家姓名：${buyerName}`}><strong>{buyerNickname}</strong></span></div>
          <div className="orders-product" title={itemUnavailable ? '商品已删除或暂无本地商品信息' : itemTitle}><span className="orders-product-thumb">{itemImageUrl ? <img src={itemImageUrl} alt="" onError={(event) => { event.currentTarget.style.display = 'none'; }} /> : null}</span><strong className={itemUnavailable ? 'orders-product-missing' : undefined}>{itemUnavailable ? '商品已删除' : itemTitle}</strong></div>
          <span className="orders-amount">¥{(order.amountMinor / 100).toFixed(2)}</span>
          <time className="orders-time" dateTime={order.createdAt}>{formatOrderDate(order.createdAt)}</time>
          <StatusPill tone={orderDisplayStatusTone(status)}>{orderDisplayStatusLabel(status)}</StatusPill>
          <span className="orders-row-actions">
            {onDeliver && <button className="btn primary btn-small orders-deliver-btn" type="button" disabled={isDelivering || Boolean(deliverDisabledReason)} title={deliverDisabledReason ?? '手动发货'} data-testid={`order-deliver-${order.orderNo}`} onClick={() => onDeliver?.(order)}>{isDelivering ? '发货中...' : '发货'}</button>}
            {showRetryDelivery && <button className="btn primary btn-small orders-retry-btn" type="button" disabled={isRetrying} title="仅当最新一次发货失败时可重试；结果未知时需先在闲鱼 App 核对" data-testid={`order-retry-delivery-${order.orderNo}`} onClick={() => onRetryDelivery?.(order)}>{isRetrying ? '发货中...' : '重试发货'}</button>}
            {onCancelDelivery && <OrderRowCancelButton orderNo={order.orderNo} cancelling={isCancelling} disabledReason={cancelDisabledReason} armed={cancelArmed} onArm={() => setCancelArmed(true)} onConfirm={() => { setCancelArmed(false); onCancelDelivery(order); }} onDisarm={() => setCancelArmed(false)} />}
            <button className="btn ghost btn-small" type="button" onClick={() => onOpen(order.orderNo)}>查看详情</button>
          </span>
        </div>;
}

function StatusPill({ tone, children }: { tone: 'success' | 'warn' | 'danger' | 'neutral' | 'info'; children: string }) { return <b className={`orders-status orders-status-${tone}`}>{children}</b>; }
function normalizeImageUrl(value?: string): string | undefined {
  const normalized = value?.trim();
  if (!normalized) return undefined;
  return normalized.startsWith('//') ? `https:${normalized}` : normalized;
}
function getPageItems(page: number, totalPages: number): Array<number | 'ellipsis'> { if (totalPages <= 5) return Array.from({ length: totalPages }, (_, index) => index + 1); if (page <= 3) return [1, 2, 3, 4, 'ellipsis', totalPages]; if (page >= totalPages - 2) return [1, 'ellipsis', totalPages - 3, totalPages - 2, totalPages - 1, totalPages]; return [1, 'ellipsis', page - 1, page, page + 1, 'ellipsis', totalPages]; }
