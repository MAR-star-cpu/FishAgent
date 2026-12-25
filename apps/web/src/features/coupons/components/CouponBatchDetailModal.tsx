import { useMemo, useState } from 'react';
import type { CouponBatchVM, CouponItemStatus } from '../types';

const statusLabels: Record<CouponItemStatus, string> = { available: '可用', reserved: '已预留', consumed: '已核销' };
type ItemFilter = 'all' | CouponItemStatus;

const filterLabels: Array<{ value: ItemFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'available', label: '可用' },
  { value: 'reserved', label: '已预留' },
  { value: 'consumed', label: '已核销' },
];

function formatDate(value?: string) {
  if (!value) return '—';
  return value.replace('T', ' ').replace(/\.\d{3}Z$/, '').replace('Z', '');
}

/**
 * Batch item / settlement view (stage 3 D-06): counts by item status plus a
 * filterable item list. Consumed rows show when the item was consumed and
 * which order it was consumed for — the settlement ledger the order detail
 * page reads from the same data.
 */
export function CouponBatchDetailModal({ batch, onClose }: { batch: CouponBatchVM; onClose: () => void }) {
  const [filter, setFilter] = useState<ItemFilter>('all');
  const items = batch.items ?? [];
  const counts = useMemo(() => ({
    available: batch.availableCount ?? items.filter((item) => item.status === 'available').length,
    reserved: batch.reservedCount ?? items.filter((item) => item.status === 'reserved').length,
    consumed: batch.consumedCount ?? items.filter((item) => item.status === 'consumed').length,
  }), [batch.availableCount, batch.reservedCount, batch.consumedCount, items]);
  const visible = filter === 'all' ? items : items.filter((item) => item.status === filter);
  return <div className="coupons-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}>
    <section className="coupons-modal card coupons-detail-modal" role="dialog" aria-modal="true" aria-label={`卡券条目：${batch.label}`}>
      <header className="coupons-modal-header"><div><p className="eyebrow">Coupon Items</p><h2>{batch.label || '未命名卡券'}</h2><p>批次 {batch.batchId}{batch.reusable ? ' · 可复用批次' : ' · 一次性批次'}</p></div><button className="icon-button" type="button" onClick={onClose} aria-label="关闭">×</button></header>
      <div className="coupons-detail-counts" role="status">
        <span>可用 <b>{counts.available}</b></span>
        <span>已预留 <b>{counts.reserved}</b></span>
        <span>已核销 <b>{counts.consumed}</b></span>
        <span>共 <b>{items.length}</b> 条</span>
      </div>
      <div className="coupons-detail-filters" role="group" aria-label="按条目状态筛选">
        {filterLabels.map((option) => <button key={option.value} type="button" className={filter === option.value ? 'active' : undefined} aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>{option.label}{option.value !== 'all' ? `（${counts[option.value]}）` : ''}</button>)}
      </div>
      {visible.length === 0
        ? <p className="coupons-detail-empty">{items.length === 0 ? '该批次暂无条目。' : '该状态下暂无条目。'}</p>
        : <ol className="coupons-detail-list">
          {visible.map((item) => <li key={item.id} className="coupons-detail-item" data-testid={`coupon-item-${item.id}`}>
            <span className="coupons-detail-label">{item.maskedLabel ?? item.id}</span>
            <b className={`coupons-item-status coupons-item-status-${item.status}`}>{statusLabels[item.status]}</b>
            {item.status === 'consumed' && <span className="coupons-detail-meta">核销于 {formatDate(item.consumedAt)}{item.consumedByOrderNo ? ` · 订单 ${item.consumedByOrderNo}` : ''}</span>}
            {item.status === 'reserved' && item.reservedUntil && <span className="coupons-detail-meta">预留至 {formatDate(item.reservedUntil)}</span>}
          </li>)}
        </ol>}
      <footer className="coupons-modal-footer"><button className="btn ghost" type="button" onClick={onClose}>关闭</button></footer>
    </section>
  </div>;
}
