import { useState } from 'react';
import type { ProductMutationError, ProductVM } from '../types';
import type { ProductSkuInput, ProductSkuPatch } from '../types';
import { formatYuan, yuanToMinor } from '../product-publish';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';

/**
 * Stage 4 (D-09): SKU management only — add/edit/archive/list.
 * Publish stays single-SKU: nothing here is sent to the publish API.
 */
export function ProductSkuManager({ product, saving, error, onCreate, onUpdate, onArchive }: {
  product: ProductVM;
  saving?: boolean;
  error?: ProductMutationError | null;
  onCreate: (input: ProductSkuInput) => Promise<boolean>;
  onUpdate: (skuId: string, patch: ProductSkuPatch) => Promise<boolean>;
  onArchive: (skuId: string) => Promise<boolean>;
}) {
  const skus = [...(product.skus ?? [])].sort((left, right) => left.skuCode.localeCompare(right.skuCode));
  const activeSkus = skus.filter((sku) => sku.status !== 'archived');
  const archivedSkus = skus.filter((sku) => sku.status === 'archived');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const batchOptions = [{ value: '', label: '不绑定卡券' }, ...(product.couponBatches ?? []).map((batch) => ({ value: batch.id, label: batch.label || batch.id }))];

  return <section className="products-sku-manager" aria-label="SKU 管理">
    <div className="products-sku-head">
      <h3>SKU 管理</h3>
      <span className="products-sku-note">只做管理，发布仍按单 SKU 走</span>
      {!showForm && !editingId && <button className="btn ghost btn-small" type="button" data-testid="product-sku-add" onClick={() => { setShowForm(true); setFormError(null); }} disabled={saving}>新增 SKU</button>}
    </div>
    {activeSkus.length === 0 && !showForm
      ? <p className="products-empty-note">暂无 SKU。新增后可以在这里改价格、库存、规格和绑定的卡券批次。</p>
      : <div className="products-sku-table" role="table" aria-label="SKU 列表">
        <div className="products-sku-row products-sku-head-row" role="row"><span>规格</span><span>价格</span><span>库存</span><span>绑定卡券</span><span>操作</span></div>
        {activeSkus.map((sku) => editingId === sku.id
          ? <SkuForm key={sku.id} initial={{ skuCode: sku.skuCode, priceYuan: formatYuan(sku.priceMinor), specName: sku.specName ?? '', specValue: sku.specValue ?? '', stockQuantity: sku.stockQuantity === undefined ? '' : String(sku.stockQuantity), couponBatchId: sku.couponBatchId ?? '' }} batchOptions={batchOptions} saving={saving} error={formError} submitLabel="保存" onCancel={() => { setEditingId(null); setFormError(null); }} onSubmit={async (input) => { if (!toSkuInput(input)) { setFormError('请填写 SKU 编码和有效价格。'); return false; } const ok = await onUpdate(sku.id, toSkuPatch(input)); if (ok) { setEditingId(null); setFormError(null); } else setFormError(error?.message ?? '保存失败，请重试。'); return ok; }} />
          : <div className="products-sku-row" role="row" key={sku.id}>
            <span><strong>{sku.specName && sku.specValue ? `${sku.specName}：${sku.specValue}` : sku.skuCode}</strong><small>{sku.specName && sku.specValue ? sku.skuCode : ''}{sku.externalSkuRef ? ` · ${sku.externalSkuRef}` : ''}</small></span>
            <span>¥{formatYuan(sku.priceMinor) || '0'}</span>
            <span>{sku.stockQuantity === undefined ? '未登记' : sku.stockQuantity}</span>
            <span>{sku.couponBatchId ? (product.couponBatches ?? []).find((batch) => batch.id === sku.couponBatchId)?.label ?? sku.couponBatchId : '—'}</span>
            <span className="products-sku-actions">
              {armedId === sku.id
                ? <span className="products-row-confirm" role="group" aria-label="确认归档 SKU"><span>归档后不再参与管理，可恢复。确认？</span><button className="btn danger btn-small" type="button" disabled={saving} data-testid={`product-sku-archive-confirm-${sku.id}`} onClick={() => { setArmedId(null); void onArchive(sku.id); }}>确认</button><button className="btn ghost btn-small" type="button" onClick={() => setArmedId(null)}>返回</button></span>
                : <><button className="btn ghost btn-small" type="button" data-testid={`product-sku-edit-${sku.id}`} onClick={() => { setEditingId(sku.id); setFormError(null); }} disabled={saving}>编辑</button><button className="btn ghost btn-small" type="button" data-testid={`product-sku-archive-${sku.id}`} onClick={() => setArmedId(sku.id)} disabled={saving}>归档</button></>}
            </span>
          </div>)}
      </div>}
    {showForm && <SkuForm initial={{ skuCode: '', priceYuan: '', specName: '', specValue: '', stockQuantity: '', couponBatchId: '' }} batchOptions={batchOptions} saving={saving} error={formError} submitLabel="新增" onCancel={() => { setShowForm(false); setFormError(null); }} onSubmit={async (input) => { const created = toSkuInput(input); if (!created) { setFormError('请填写 SKU 编码和有效价格。'); return false; } const ok = await onCreate(created); if (ok) { setShowForm(false); setFormError(null); } else setFormError(error?.message ?? '新增失败，请重试。'); return ok; }} />}
    {archivedSkus.length > 0 && <details className="products-sku-archived"><summary>已归档 SKU（{archivedSkus.length}）</summary>
      {archivedSkus.map((sku) => <div className="products-sku-row" key={sku.id}><span><strong>{sku.specName && sku.specValue ? `${sku.specName}：${sku.specValue}` : sku.skuCode}</strong></span><span>¥{formatYuan(sku.priceMinor) || '0'}</span><span>{sku.stockQuantity === undefined ? '未登记' : sku.stockQuantity}</span><span>已归档</span><span><button className="btn ghost btn-small" type="button" data-testid={`product-sku-restore-${sku.id}`} onClick={() => void onUpdate(sku.id, { status: 'active' })} disabled={saving}>恢复</button></span></div>)}
    </details>}
  </section>;
}

interface SkuFormValues { skuCode: string; priceYuan: string; specName: string; specValue: string; stockQuantity: string; couponBatchId: string }

function toSkuInput(values: SkuFormValues): ProductSkuInput | null {
  const priceMinor = yuanToMinor(values.priceYuan);
  if (!values.skuCode.trim() || priceMinor === undefined) return null;
  return {
    skuCode: values.skuCode.trim(),
    priceMinor,
    specName: values.specName.trim() || undefined,
    specValue: values.specValue.trim() || undefined,
    stockQuantity: values.stockQuantity.trim() === '' ? null : Number(values.stockQuantity.trim()),
    couponBatchId: values.couponBatchId || null,
  };
}

function toSkuPatch(values: SkuFormValues): ProductSkuPatch {
  const input = toSkuInput(values);
  if (!input) return {};
  return { skuCode: input.skuCode, priceMinor: input.priceMinor, specName: input.specName ?? null, specValue: input.specValue ?? null, stockQuantity: input.stockQuantity ?? null, couponBatchId: input.couponBatchId ?? null };
}

function SkuForm({ initial, batchOptions, saving, error, submitLabel, onCancel, onSubmit }: {
  initial: SkuFormValues;
  batchOptions: Array<{ value: string; label: string }>;
  saving?: boolean;
  error?: string | null;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (values: SkuFormValues) => Promise<boolean>;
}) {
  const [values, setValues] = useState<SkuFormValues>(initial);
  const update = (field: keyof SkuFormValues, value: string) => setValues((previous) => ({ ...previous, [field]: value }));
  return <form className="products-sku-form" onSubmit={(event) => { event.preventDefault(); void onSubmit(values); }}>
    <label><span>SKU 编码 <em>*</em></span><InputField aria-label="SKU 编码" value={values.skuCode} maxLength={64} disabled={saving} placeholder="例如：BLACK-M" onChange={(event) => update('skuCode', event.target.value)} /></label>
    <label><span>价格（元） <em>*</em></span><InputField aria-label="SKU 价格" inputMode="decimal" value={values.priceYuan} disabled={saving} placeholder="0.00" onChange={(event) => update('priceYuan', event.target.value)} /></label>
    <label><span>规格名</span><InputField aria-label="规格名" value={values.specName} maxLength={100} disabled={saving} placeholder="例如：颜色" onChange={(event) => update('specName', event.target.value)} /></label>
    <label><span>规格值</span><InputField aria-label="规格值" value={values.specValue} maxLength={100} disabled={saving} placeholder="例如：黑色" onChange={(event) => update('specValue', event.target.value)} /></label>
    <label><span>库存</span><InputField aria-label="库存" inputMode="numeric" value={values.stockQuantity} disabled={saving} placeholder="留空为不登记" onChange={(event) => update('stockQuantity', event.target.value.replace(/[^0-9]/g, ''))} /></label>
    <label><span>绑定卡券批次</span><SelectField aria-label="绑定卡券批次" value={values.couponBatchId} disabled={saving} options={batchOptions} onChange={(event) => update('couponBatchId', event.target.value)} /></label>
    {error && <small className="product-publish-error ui-field-error" role="alert">{error}</small>}
    <div className="products-sku-form-actions">
      <button className="btn primary btn-small" type="submit" disabled={saving}>{saving ? '保存中…' : submitLabel}</button>
      <button className="btn ghost btn-small" type="button" onClick={onCancel} disabled={saving}>取消</button>
    </div>
  </form>;
}
