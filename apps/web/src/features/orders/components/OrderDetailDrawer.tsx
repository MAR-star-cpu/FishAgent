import { useState } from 'react';
import { useEscapeDismiss } from '../../../shared/ui/useEscapeDismiss';
import type { DeliveryRecordVM, OrderVM } from '../types';
import { formatOrderDate } from './order-date';

const labels = {
  paymentStatus: { unpaid: '待付款', paid: '已付款', closed: '已关闭', unknown: '未知' },
  orderStatus: { open: '进行中', cancelling: '取消中', cancelled: '已取消', completed: '已完成', closed: '已关闭', failed: '处理失败' },
  deliveryStatus: { pending: '待发货', reserving: '锁库存', delivered: '已发货', partially_delivered: '部分发货', failed: '发货失败', cancelled: '未发货' },
  afterSalesStatus: { none: '无售后', requested: '售后申请', refunding: '退款中', refunded: '已退款', rejected: '已驳回', closed: '售后关闭' },
  deliveryRecordStatus: { pending: '待发货', running: '发货中', succeeded: '已发货', failed: '发货失败', unknown: '结果未知', cancelled: '已取消' },
} as const;

export interface OrderDeliveriesView {
  phase: 'idle' | 'loading' | 'success' | 'error';
  records: DeliveryRecordVM[];
  error: { message: string } | null;
}

export function OrderDetailDrawer({ order, phase, error, onClose, onRetry, onOpenConversation, deliveries, delivering, retrying, cancelling, onDeliver, onRetryDelivery, onCancelDelivery, onReloadDeliveries, initialTab }: {
  order: OrderVM | null;
  phase: 'idle' | 'loading' | 'success' | 'error' | 'forbidden';
  error: { message: string } | null;
  onClose: () => void;
  onRetry: () => void;
  onOpenConversation?: (conversationId: string) => void;
  deliveries?: OrderDeliveriesView;
  delivering?: boolean;
  retrying?: boolean;
  cancelling?: boolean;
  onDeliver?: () => void;
  onRetryDelivery?: () => void;
  onCancelDelivery?: () => void;
  onReloadDeliveries?: () => void;
  initialTab?: 'info' | 'deliveries';
}) {
  useEscapeDismiss(phase !== 'idle', onClose);
  const [tab, setTab] = useState<'info' | 'deliveries'>(initialTab ?? 'info');
  const [cancelArmed, setCancelArmed] = useState(false);
  if (phase === 'idle') return null;
  const latestRecord = deliveries?.records[0];
  const deliverDisabledReason = !order
    ? undefined
    : latestRecord?.status === 'unknown'
      ? '发货结果未知，请先核对闲鱼订单'
    : order.deliveryStatus === 'delivered'
      ? '订单已发货'
      : order.deliveryStatus === 'cancelled'
        ? '订单发货已取消'
        : order.deliveryStatus === 'reserving'
          ? '发货进行中，请稍候'
          : undefined;
  const retryDisabledReason = !latestRecord
    ? '暂无交付记录，请先发货'
    : latestRecord.status === 'unknown'
      ? '最新一次发货结果未知，请先在闲鱼 App 核对发货状态，确认后再重试'
      : latestRecord.status === 'succeeded'
        ? '最新一次发货已成功，无需重试'
        : latestRecord.status !== 'failed'
          ? '仅当最新一次发货失败时可重试'
          : undefined;
  const cancelDisabledReason = !order
    ? undefined
    : delivering || retrying || order.deliveryStatus === 'reserving' || latestRecord?.status === 'running'
      ? '已开始发货，请等待平台回执'
    : latestRecord?.status === 'unknown'
      ? '发货结果未知，请先核对闲鱼订单'
    : ['pending', 'failed'].includes(order.deliveryStatus)
      ? undefined
      : order.deliveryStatus === 'delivered'
        ? '订单已发货，不可取消本地发货记录'
        : '当前发货状态不可取消';
  return <div className="orders-drawer-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <aside className="orders-drawer" role="dialog" aria-modal="true" aria-label="订单详情">
      <div className="orders-drawer-head"><div><p className="eyebrow">Order Detail</p><h2>{order?.orderNo ?? '订单详情'}</h2><p>{order ? `${order.buyerName} · ${order.itemTitle}` : '正在读取订单信息'}</p></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭订单详情">×</button></div>
      {phase === 'loading' && <div className="orders-drawer-state"><span className="orders-spinner" />正在加载订单详情…</div>}
      {(phase === 'error' || phase === 'forbidden') && <div className="orders-drawer-state orders-state-error" role="alert"><strong>{phase === 'forbidden' ? '无权查看订单' : '订单详情加载失败'}</strong><span>{error?.message ?? '订单不存在或已失效。'}</span>{phase === 'error' && <button type="button" className="btn ghost" onClick={onRetry}>重新加载</button>}</div>}
      {phase === 'success' && order && <div className="orders-drawer-body">
        <section className="orders-detail-summary"><div className="orders-detail-price">¥{(order.amountMinor / 100).toFixed(2)}</div><span className="orders-detail-muted">下单于 {formatOrderDate(order.createdAt)}</span><span className="orders-detail-muted">交付方式：{deliveryModeLabel(order.deliveryType)}</span></section>
        {(onDeliver || onRetryDelivery || onCancelDelivery) && <section className="orders-detail-actions" aria-label="发货操作">
          {onDeliver && <button className="btn primary btn-small" type="button" disabled={delivering || Boolean(deliverDisabledReason)} title={deliverDisabledReason ?? '手动发货'} data-testid={`order-deliver-${order.orderNo}`} onClick={() => onDeliver()}>{delivering ? '发货中...' : '发货'}</button>}
          {onRetryDelivery && <button className="btn primary btn-small" type="button" disabled={retrying || Boolean(retryDisabledReason)} title={retryDisabledReason ?? '仅当最新一次发货失败时可重试'} data-testid={`order-retry-delivery-${order.orderNo}`} onClick={() => onRetryDelivery()}>{retrying ? '发货中...' : '重试发货'}</button>}
          {onCancelDelivery && (cancelArmed && !cancelDisabledReason
            ? <span className="orders-cancel-confirm"><span>仅取消本地发货记录，不影响闲鱼订单状态，确认取消？</span><button className="btn danger btn-small" type="button" disabled={cancelling} data-testid={`order-cancel-delivery-confirm-${order.orderNo}`} onClick={() => { setCancelArmed(false); onCancelDelivery(); }}>{cancelling ? '取消中...' : '确认取消'}</button><button className="btn ghost btn-small" type="button" onClick={() => setCancelArmed(false)}>返回</button></span>
            : <button className="btn ghost btn-small" type="button" disabled={cancelling || Boolean(cancelDisabledReason)} title={cancelDisabledReason ?? '仅取消本地发货记录，不影响闲鱼订单状态'} data-testid={`order-cancel-delivery-${order.orderNo}`} onClick={() => setCancelArmed(true)}>取消发货</button>)}
        </section>}
        <div className="orders-detail-tabs" role="tablist" aria-label="订单详情页签">
          <button type="button" role="tab" aria-selected={tab === 'info'} className={tab === 'info' ? 'active' : undefined} onClick={() => setTab('info')}>订单信息</button>
          <button type="button" role="tab" aria-selected={tab === 'deliveries'} className={tab === 'deliveries' ? 'active' : undefined} onClick={() => setTab('deliveries')}>交付记录{deliveries?.records ? `（${deliveries.records.length}）` : ''}</button>
        </div>
        {tab === 'info' && <>
          <section><h3>状态矩阵</h3><div className="orders-status-matrix"><StatusCell label="支付状态" value={labels.paymentStatus[order.paymentStatus]} tone={order.paymentStatus === 'paid' ? 'success' : order.paymentStatus === 'unknown' ? 'danger' : 'warn'} /><StatusCell label="订单状态" value={labels.orderStatus[order.orderStatus]} tone={order.orderStatus === 'completed' ? 'success' : order.orderStatus === 'failed' ? 'danger' : 'info'} /><StatusCell label="发货状态" value={order.deliveryStatus === 'pending' && order.deliveryFailReason ? labels.deliveryStatus.failed : labels.deliveryStatus[order.deliveryStatus]} tone={order.deliveryStatus === 'delivered' ? 'success' : order.deliveryStatus === 'failed' || (order.deliveryStatus === 'pending' && order.deliveryFailReason) ? 'danger' : 'warn'} /><StatusCell label="售后状态" value={labels.afterSalesStatus[order.afterSalesStatus]} tone={order.afterSalesStatus === 'none' ? 'neutral' : 'warn'} /></div></section>
          <section><h3>订单信息</h3><dl className="orders-detail-list"><div><dt>买家</dt><dd>{order.buyerName}<small>{order.buyerId}</small></dd></div><div><dt>商品</dt><dd>{order.itemTitle}<small>{order.itemId}</small></dd></div><div><dt>商品规格</dt><dd>{order.skuSpec?.trim() || '暂无规格信息'}</dd></div><div><dt>所属账号</dt><dd>{order.accountName ?? order.accountId}</dd></div><div><dt>会话关联</dt><dd>{order.conversationId ? <a href={`/messages?conversationId=${encodeURIComponent(order.conversationId)}`} onClick={(event) => { if (!onOpenConversation || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return; event.preventDefault(); onOpenConversation(order.conversationId!); }}>打开聊天会话</a> : '暂无关联会话'}</dd></div></dl></section>
          {order.deliveryFailReason && <section className="orders-risk-note"><span className="orders-risk-dot" /><div><strong>发货异常</strong><p>{order.deliveryFailReason}</p></div></section>}
          <section><h3>审计摘要</h3><div className="orders-audit-line"><span>配置版本 v{order.configVersion}</span><span>最后更新 {formatOrderDate(order.updatedAt ?? order.createdAt)}</span><span>敏感交付内容未在列表与详情中返回</span></div></section>
        </>}
        {tab === 'deliveries' && <section aria-label="交付记录">
          <h3>交付记录</h3>
          {!deliveries || deliveries.phase === 'loading' ? <div className="orders-drawer-state"><span className="orders-spinner" />正在加载交付记录…</div>
            : deliveries.phase === 'error' ? <div className="orders-drawer-state orders-state-error" role="alert"><strong>交付记录加载失败</strong><span>{deliveries.error?.message ?? '请稍后重试。'}</span>{onReloadDeliveries && <button type="button" className="btn ghost" onClick={onReloadDeliveries}>重新加载</button>}</div>
            : deliveries.records.length === 0 ? <p className="orders-detail-muted">暂无交付记录，该订单还没有发起过发货。</p>
            : <ol className="orders-delivery-list">
              {deliveries.records.map((record) => <li key={record.id} className="orders-delivery-record" data-testid={`order-delivery-${record.id}`}>
                <div className="orders-delivery-head"><b>{labels.deliveryRecordStatus[record.status]}</b><span>第 {record.attempt} 次尝试</span><time dateTime={record.createdAt}>{formatOrderDate(record.createdAt)}</time></div>
                <dl className="orders-detail-list">
                  <div><dt>交付方式</dt><dd>{deliveryModeLabel(record.deliveryType)}</dd></div>
                  {record.trackingRef && <div><dt>物流单号/引用</dt><dd>{record.trackingRef}</dd></div>}
                  {record.failureCode && <div><dt>失败原因</dt><dd>{record.failureMessage || record.failureCode}<small>{record.failureCode}</small></dd></div>}
                  {record.externalRef && <div><dt>外部回执</dt><dd>{record.externalRef}{record.externalOutcome ? <small>{record.externalOutcome === 'known_success' ? '已确认成功' : record.externalOutcome === 'known_failure' ? '已确认失败' : '结果未知'}</small> : null}</dd></div>}
                  {record.deliveredAt && <div><dt>交付完成</dt><dd>{formatOrderDate(record.deliveredAt)}</dd></div>}
                  {record.couponItem && <div><dt>核销卡密</dt><dd>{record.couponItem.batchLabel ?? record.couponItem.batchId}<small>批次 {record.couponItem.batchId}{record.couponItem.consumedAt ? ` · 核销于 ${formatOrderDate(record.couponItem.consumedAt)}` : ''}</small></dd></div>}
                </dl>
              </li>)}
            </ol>}
        </section>}
      </div>}
    </aside>
  </div>;
}

function StatusCell({ label, value, tone }: { label: string; value: string; tone: 'success' | 'warn' | 'danger' | 'neutral' | 'info' }) { return <div className="orders-status-cell"><span>{label}</span><b className={`orders-status orders-status-${tone}`}>{value}</b></div>; }
function deliveryModeLabel(value: OrderVM['deliveryType']) { return value === 'coupon_only' ? '只发卡券' : value === 'no_logistics' ? '免物流发货' : value === 'mixed' ? '混合交付' : '人工发货'; }
