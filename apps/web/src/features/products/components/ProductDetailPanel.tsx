import { useState } from 'react';
import type { ProductDetailState, ProductMutationError, ProductSkuInput, ProductSkuPatch } from '../types';
import { ProductDetailStateView } from './ProductStateView';
import { ProductSkuManager } from './ProductSkuManager';

export function ProductDetailPanel({ state, onClose, onRetry, onEdit, onArchive, onDelete, onRestore, actionPending, onCreateSku, onUpdateSku, onArchiveSku, skuError }: {
  state: ProductDetailState;
  onClose: () => void;
  onRetry: () => void;
  onEdit?: (product: NonNullable<ProductDetailState['data']>) => void;
  /** Stage 4 (D-08): archive / soft-delete / restore for the open product. */
  onArchive?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean>;
  onDelete?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean>;
  onRestore?: (product: NonNullable<ProductDetailState['data']>) => Promise<boolean>;
  actionPending?: boolean;
  /** Stage 4 (D-09): SKU management callbacks. */
  onCreateSku?: (product: NonNullable<ProductDetailState['data']>, input: ProductSkuInput) => Promise<boolean>;
  onUpdateSku?: (product: NonNullable<ProductDetailState['data']>, skuId: string, patch: ProductSkuPatch) => Promise<boolean>;
  onArchiveSku?: (product: NonNullable<ProductDetailState['data']>, skuId: string) => Promise<boolean>;
  skuError?: ProductMutationError | null;
}) {
  const [armed, setArmed] = useState<'archive' | 'delete' | null>(null);
  if (state.phase === 'idle') return null;
  const product = state.data;
  return <div className="products-detail-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><aside className="products-detail-panel" role="dialog" aria-modal="true" aria-label="商品详情"><header><div><p className="eyebrow">Product Detail</p><h2>{product?.title ?? '商品详情'}</h2></div><div className="products-detail-header-actions">{product && product.status === 'draft' && <button className="btn ghost" type="button" onClick={() => onEdit?.(product)}>编辑草稿</button>}{product && product.status === 'archived' && <button className="btn ghost" type="button" disabled={actionPending} data-testid="product-detail-restore" onClick={() => void onRestore?.(product)}>恢复</button>}<button className="icon-button" type="button" aria-label="关闭商品详情" onClick={onClose}>×</button></div></header><ProductDetailStateView state={state} onRetry={onRetry}/>{product && <div className="products-detail-body"><dl><div><dt>商品编号</dt><dd>{product.externalProductRef ?? product.id}</dd></div><div><dt>所属账号</dt><dd>{product.accountId}</dd></div><div><dt>状态</dt><dd>{product.status}{product.status === 'archived' && product.archivedFromStatus ? `（归档前：${product.archivedFromStatus}）` : ''}</dd></div><div><dt>价格</dt><dd>{product.priceMinor === undefined ? '—' : `¥${(product.priceMinor / 100).toFixed(2)}`}</dd></div><div><dt>配置版本</dt><dd>{product.configVersion}</dd></div><div><dt>SKU / 素材</dt><dd>{product.skuCount} / {product.assetCount}</dd></div></dl><section><h3>描述</h3><p>{product.description || '暂无商品描述'}</p></section>
    {product.status === 'published' && <section className="products-delist-note" aria-label="下架说明"><h3>下架</h3><p>平台暂未接通闲鱼下架接口（已核实：候选接口未经真机验证，见 docs/operations/product-delist-spike-stage4.md），请在闲鱼 App 内下架该商品；本地可先归档隐藏。</p></section>}
    {onCreateSku && onUpdateSku && onArchiveSku && <ProductSkuManager product={product} saving={actionPending} error={skuError} onCreate={(input) => onCreateSku(product, input)} onUpdate={(skuId, patch) => onUpdateSku(product, skuId, patch)} onArchive={(skuId) => onArchiveSku(product, skuId)} />}
    <section className="products-detail-manage" aria-label="商品管理">
      <h3>管理</h3>
      {armed === 'archive' && <div className="products-row-confirm" role="group" aria-label="确认归档"><span>归档后从列表隐藏，可恢复。确认？</span><button className="btn danger btn-small" type="button" disabled={actionPending} data-testid="product-detail-archive-confirm" onClick={() => { setArmed(null); void onArchive?.(product); }}>确认归档</button><button className="btn ghost btn-small" type="button" onClick={() => setArmed(null)}>返回</button></div>}
      {armed === 'delete' && <div className="products-row-confirm" role="group" aria-label="确认删除"><span>删除仅移入回收站，不动闲鱼上的商品，可恢复。确认？</span><button className="btn danger btn-small" type="button" disabled={actionPending} data-testid="product-detail-delete-confirm" onClick={() => { setArmed(null); void onDelete?.(product); }}>确认删除</button><button className="btn ghost btn-small" type="button" onClick={() => setArmed(null)}>返回</button></div>}
      {!armed && <>
        {product.status !== 'archived' && <button className="btn ghost btn-small" type="button" disabled={actionPending || !onArchive} data-testid="product-detail-archive" onClick={() => setArmed('archive')}>归档</button>}
        <button className="btn ghost btn-small" type="button" disabled={actionPending || !onDelete} data-testid="product-detail-delete" onClick={() => setArmed('delete')}>删除</button>
      </>}
    </section>
  </div>}</aside></div>;
}
