import { useId } from 'react';
import type { ProductFormErrors } from '../validation';
import { inferProductCategory, inferProductSpecs, type ProductPublishFormValues, type ProductPublishSpecOption, type ProductPublishSpecPreview } from '../product-publish';
import type { ProductPublishPreviewVM } from '../api';
import type { PublishAttachment } from '../product-publish';
import { ProductPublishComposer } from './ProductPublishComposer';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';

type FieldKey = keyof ProductPublishFormValues;

export function ProductPublishForm({ values, errors, disabled, optimizing, officialPreview, previewState, onSpecOverrideChange, onChange, onAttachmentsChange, onOptimize }: {
  values: ProductPublishFormValues;
  errors: ProductFormErrors;
  disabled?: boolean;
  optimizing?: boolean;
  officialPreview?: ProductPublishPreviewVM | null;
  previewState?: 'idle' | 'loading' | 'success' | 'error';
  onSpecOverrideChange?: (property: ProductPublishSpecPreview, option: ProductPublishSpecOption) => void;
  onChange: (field: FieldKey, value: string) => void;
  onAttachmentsChange: (attachments: PublishAttachment[]) => void;
  onOptimize: () => void;
}) {
  const errorPrefix = useId();
  const errorId = (key: string) => `${errorPrefix}-${key}-error`;
  const category = inferProductCategory(values.title, values.description);
  const specs = inferProductSpecs(values.title, values.description, values.attachments);
  const postageHint = values.postageMode === 'free' ? '按官方包邮模式发布' : values.postageMode === 'distance' ? '按官方距离计费模板发布' : values.postageMode === 'fixed' ? '买家承担固定邮费，金额必填' : '无需邮寄，仅支持自提类商品';
  const field = (key: FieldKey) => errors[key as keyof typeof errors];
  const optionKey = (option: ProductPublishSpecOption) => [option.valueId, option.valueName, option.channelCatId, option.catId, option.text].map((value) => value ?? '').join('|');
  const selectedOption = (property: ProductPublishSpecPreview) => values.specOverrides?.find((item) => item.propertyId === property.propertyId) ?? property.selected;
  const previewHint = previewState === 'loading' ? '正在同步闲鱼官方识别结果…' : previewState === 'error' ? '官方规格预览暂时失败，发布时会再次校验。' : previewState === 'success' ? '已同步官方规格，可在提交前修正。' : '上传图片并填写标题、描述后自动预览官方规格。';
  // Stage 4 (D-10): no silent fallback to 电子资料 — when the official
  // recommendation yields no category, the user must pick one manually.
  const manualCategory = values.specOverrides?.find((item) => item.propertyId === '-10000');
  const manualCategoryComplete = Boolean(manualCategory?.catId?.trim() && manualCategory?.catName?.trim());
  const setManualCategory = (patch: { catId?: string; catName?: string; channelCatId?: string }) => {
    if (!onSpecOverrideChange) return;
    const catId = patch.catId ?? manualCategory?.catId ?? '';
    const catName = patch.catName ?? manualCategory?.catName ?? '';
    const channelCatId = patch.channelCatId ?? manualCategory?.channelCatId ?? '';
    onSpecOverrideChange(
      { propertyId: '-10000', propertyName: '分类', options: [] },
      { text: catName || catId, catId, catName, channelCatId },
    );
  };
  return <div className="product-publish-form">
    <section className="product-publish-card">
      <div className="product-publish-section-head"><h3>商品信息</h3></div>
      <div className="product-publish-fields">
        <label className="product-publish-field product-publish-field-wide"><span>商品标题 <em>*</em></span><InputField aria-invalid={Boolean(field("title"))} aria-describedby={field("title") ? errorId("title") : undefined} value={values.title} maxLength={60} disabled={disabled} placeholder="输入清晰、可检索的商品标题" onChange={(event) => onChange('title', event.target.value)} />{field('title') ? <small id={errorId("title")} className="product-publish-error ui-field-error">{field('title')}</small> : <small>建议包含品类、核心卖点和使用场景，最多 60 字。</small>}</label>
        <div className="product-publish-field product-publish-field-wide"><span>商品分类与规格</span>{officialPreview ? <div className="product-publish-official-specs" aria-label="闲鱼官方规格预览">{officialPreview.specs.map((property) => { const selected = selectedOption(property); return <div className="product-publish-official-spec" key={property.propertyId}><b>{property.propertyName}</b>{property.options.length > 1 ? <SelectField aria-label={property.propertyName} value={selected ? optionKey(selected) : ''} disabled={disabled} options={property.options.map((option) => ({ value: optionKey(option), label: option.text }))} onChange={(event) => { const option = property.options.find((candidate) => optionKey(candidate) === event.target.value); if (option) onSpecOverrideChange?.(property, option); }} /> : <span className="product-publish-spec-value">{selected?.text ?? property.options[0]?.text ?? '待识别'}</span>}</div>; })}</div> : <div className="product-publish-auto-category"><div><strong>{category.label}</strong><span>{category.hint}</span></div><div className="product-publish-spec-list" aria-label="自动识别规格">{specs.map((spec) => <span className={`product-publish-spec product-publish-spec-${spec.source}`} key={`${spec.label}-${spec.value}`}><b>{spec.label}</b>{spec.value}</span>)}</div></div>}<small>{previewHint}</small></div>
        {officialPreview && officialPreview.category === null && <div className="product-publish-manual-category" role="group" aria-label="手动选择分类" data-testid="manual-category-block">
          <span>手动选择分类 <em>*</em></span>
          <p>闲鱼未能识别商品分类，请手动填写后再发布（不会自动回落到默认分类）。</p>
          <div className="product-publish-manual-category-fields">
            <label><span>分类 ID <em>*</em></span><InputField aria-label="分类 ID" inputMode="numeric" value={manualCategory?.catId ?? ''} disabled={disabled} placeholder="例如：50023914" onChange={(event) => setManualCategory({ catId: event.target.value.replace(/[^0-9]/g, '') })} /></label>
            <label><span>分类名称 <em>*</em></span><InputField aria-label="分类名称" value={manualCategory?.catName ?? ''} disabled={disabled} placeholder="例如：电子资料" onChange={(event) => setManualCategory({ catName: event.target.value })} /></label>
            <label><span>渠道分类 ID</span><InputField aria-label="渠道分类 ID" inputMode="numeric" value={manualCategory?.channelCatId ?? manualCategory?.catId ?? ''} disabled={disabled} placeholder="默认与分类 ID 相同，可改" onChange={(event) => setManualCategory({ channelCatId: event.target.value.replace(/[^0-9]/g, '') })} /><small>留空时使用分类 ID。</small></label>
          </div>
          {field('categoryCode') ? <small id={errorId("categoryCode")} className="product-publish-error ui-field-error">{field('categoryCode')}</small> : !manualCategoryComplete ? <small>分类 ID 和分类名称都填好才能发布。</small> : <small>已填写：{manualCategory?.catName}（{manualCategory?.catId}）。</small>}
        </div>}
        <label className="product-publish-field product-publish-field-wide"><span>商品描述 <em>*</em></span><ProductPublishComposer invalid={Boolean(field("description"))} errorId={field("description") ? errorId("description") : undefined} description={values.description} attachments={values.attachments} disabled={disabled} optimizing={optimizing} onDescriptionChange={(value) => onChange('description', value)} onAttachmentsChange={onAttachmentsChange} onOptimize={onOptimize} />{field('description') && <small id={errorId("description")} className="product-publish-error ui-field-error">{field('description')}</small>}</label>
      </div>
      <div className="product-publish-divider" />
      <div className="product-publish-subhead"><h4>价格与物流</h4></div>
      <div className="product-publish-official-note">库存按闲鱼官方逻辑处理。</div>
      <div className="product-publish-fields">
        <label className="product-publish-field"><span>售价 <em>*</em></span><span className="product-publish-money-input"><b>¥</b><InputField aria-invalid={Boolean(field("priceYuan"))} aria-describedby={field("priceYuan") ? errorId("priceYuan") : undefined} aria-label="售价" inputMode="decimal" value={values.priceYuan} disabled={disabled} placeholder="0.00" onChange={(event) => onChange('priceYuan', event.target.value)} /></span>{field('priceYuan') && <small id={errorId("priceYuan")} className="product-publish-error ui-field-error">{field('priceYuan')}</small>}</label>
        <label className="product-publish-field"><span>原价</span><span className="product-publish-money-input"><b>¥</b><InputField aria-invalid={Boolean(field("originalPriceYuan"))} aria-describedby={field("originalPriceYuan") ? errorId("originalPriceYuan") : undefined} aria-label="原价" inputMode="decimal" value={values.originalPriceYuan} disabled={disabled} placeholder="可选" onChange={(event) => onChange('originalPriceYuan', event.target.value)} /></span>{field('originalPriceYuan') && <small id={errorId("originalPriceYuan")} className="product-publish-error ui-field-error">{field('originalPriceYuan')}</small>}</label>
        <label className="product-publish-field"><span>发货设置 <em>*</em></span><SelectField aria-label="发货设置" value={values.postageMode} disabled={disabled} options={[{ value: 'free', label: '包邮' }, { value: 'distance', label: '按距离计费' }, { value: 'fixed', label: '一口价' }, { value: 'none', label: '无需邮寄' }]} onChange={(event) => onChange('postageMode', event.target.value)} /><small>{postageHint}</small></label>
        <label className="product-publish-field"><span>邮费{values.postageMode === 'fixed' ? <em> *</em> : null}</span><span className="product-publish-money-input"><b>¥</b><InputField aria-invalid={Boolean(field("postageYuan"))} aria-describedby={field("postageYuan") ? errorId("postageYuan") : undefined} aria-label="邮费" inputMode="decimal" value={values.postageYuan} disabled={disabled || values.postageMode !== 'fixed'} placeholder={values.postageMode === 'fixed' ? '必填' : '按官方模式处理'} onChange={(event) => onChange('postageYuan', event.target.value)} /></span>{field('postageYuan') && <small id={errorId("postageYuan")} className="product-publish-error ui-field-error">{field('postageYuan')}</small>}</label>
        <label className="product-publish-field product-publish-field-wide"><span>宝贝所在地</span><InputField aria-label="宝贝所在地" value={values.location} disabled={disabled} placeholder="例如：深圳湾公园" onChange={(event) => onChange('location', event.target.value)} /><small>发布前可直接修改地点名称，提交时同步到闲鱼的所在地字段。</small></label>
      </div>
    </section>
  </div>;
}
