import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../shared/ui/Button';
import { InputField } from '../../../shared/ui/InputField';
import { SelectField } from '../../../shared/ui/SelectField';
import { TextAreaField } from '../../../shared/ui/TextAreaField';
import { useEscapeDismiss } from '../../../shared/ui/useEscapeDismiss';
import { useAutoListingController } from './controller';
import type { AutoListingApi } from './api';
import type { ListingDraftGenerateInput, ListingDraftPatch } from './types';
import { RecentDrafts } from './RecentDrafts';
import './auto-listing.css';

const CONDITION_OPTIONS = [
  { value: '', label: '不指定（以实物为准）' },
  { value: '全新未拆封', label: '全新未拆封' },
  { value: '全新仅拆封', label: '全新仅拆封' },
  { value: '9成新', label: '9成新' },
  { value: '8成新', label: '8成新' },
  { value: '二手', label: '二手' },
];

function yuanToMinor(value: string): number | undefined {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return undefined;
  const yuan = Number(trimmed);
  if (!Number.isFinite(yuan) || yuan <= 0) return undefined;
  const minor = Math.round(yuan * 100);
  return Number.isSafeInteger(minor) && minor <= 2147483647 ? minor : undefined;
}

function minorToYuan(minor: number | undefined): string {
  if (minor === undefined) return '';
  return (minor / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

function readFilesAsDataUrls(files: FileList | File[]): Promise<Array<{ filename: string; contentType: string; dataUrl: string }>> {
  const list = Array.from(files);
  return Promise.all(list.map((file) => new Promise<{ filename: string; contentType: string; dataUrl: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ filename: file.name, contentType: file.type || 'image/jpeg', dataUrl: String(reader.result ?? '') });
    reader.onerror = () => reject(new Error(`读取图片失败：${file.name}`));
    reader.readAsDataURL(file);
  })));
}

export function AutoListingWizard({ api, accountId, onClose, onPublished }: { api: AutoListingApi; accountId: string; onClose: () => void; onPublished?: (itemUrl: string) => void }) {
  const controller = useAutoListingController({ api, accountId });
  const { draft, step, error, busy, regeneratingImageId, publishResult, imageDataUrls } = controller;
  useEscapeDismiss(true, onClose);

  const [promptText, setPromptText] = useState('');
  const [condition, setCondition] = useState('');
  const [priceMin, setPriceMin] = useState('');
  const [priceMax, setPriceMax] = useState('');
  const [referenceLinks, setReferenceLinks] = useState('');
  const [referencePrice, setReferencePrice] = useState('');
  const [images, setImages] = useState<Array<{ filename: string; contentType: string; dataUrl: string }>>([]);
  const [imageMode, setImageMode] = useState<'own' | 'ai' | 'mixed'>('own');
  const [formError, setFormError] = useState<string | undefined>();
  const [title, setTitle] = useState('');
  const [sellingPoints, setSellingPoints] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [originalPrice, setOriginalPrice] = useState('');
  const [confirmPriceDeviation, setConfirmPriceDeviation] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | undefined>();
  const [categoryId, setCategoryId] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [channelId, setChannelId] = useState('');
  const needsCategory = draft?.errorCode === 'CATEGORY_REQUIRED' || error?.code === 'CATEGORY_REQUIRED';
  const locked = busy || regeneratingImageId !== undefined;
  const initializedDraftId = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!draft || step !== 'review') {
      initializedDraftId.current = undefined;
      return;
    }
    if (initializedDraftId.current === draft.id && error?.code !== 'REVIEW_SAVED_DRAFT') return;
    setConfirmPriceDeviation(false);
    setCategoryId('');
    setCategoryName('');
    setChannelId('');
    initializedDraftId.current = draft.id;
    setTitle(draft.title ?? '');
    setSellingPoints((draft.sellingPoints ?? []).join('\n'));
    setDescription(draft.description ?? '');
    setPrice(minorToYuan(draft.priceMinor));
    setOriginalPrice(minorToYuan(draft.originalPriceMinor));
  }, [draft, step, error?.code]);

  const median = draft?.referenceSummary?.medianMinor;
  const editedPrice = yuanToMinor(price);
  const priceDeviationBlocked = Boolean(median && editedPrice && Math.abs(editedPrice - median) > median * 0.5);
  const publishableImages = useMemo(
    () => (draft?.images ?? []).filter((image) => image.source === 'own' || image.source === 'ai'),
    [draft],
  );
  const coverImage = publishableImages.find((image) => image.isCover) ?? publishableImages[0];

  async function handleGenerate() {
    setFormError(undefined);
    if (!promptText.trim()) { setFormError('请先写一句商品提示，例如“9成新索尼 WH-1000XM5 黑色，带原装盒，无维修，急出”。'); return; }
    const links = referenceLinks.split('\n').map((link) => link.trim()).filter(Boolean);
    if (links.length > 3) { setFormError('参考链接最多 3 条。'); return; }
    if (images.length > 9) { setFormError('自有图最多 9 张。'); return; }
    const input: Omit<ListingDraftGenerateInput, 'accountId'> = {
      promptText: promptText.trim(),
      ...(condition ? { condition } : {}),
      priceRangeMinMinor: yuanToMinor(priceMin),
      priceRangeMaxMinor: yuanToMinor(priceMax),
      imageMode,
      ...(links.length ? { referenceLinks: links } : {}),
      referencePriceMinor: yuanToMinor(referencePrice),
      images,
    };
    try {
      await controller.generate(input);
    } catch {
      // The controller already surfaces the mapped error.
    }
  }

  function readEdits(): ListingDraftPatch | undefined {
    if (!title.trim() || !description.trim()) { setFormError('请填写标题和商品描述。'); return; }
    if (!editedPrice) { setFormError('请填写大于零的售价，最多两位小数。'); return; }
    const original = yuanToMinor(originalPrice);
    if (originalPrice.trim() && !original) { setFormError('请检查原价，最多两位小数，或留空。'); return; }
    return {
      title: title.trim(), description: description.trim(), priceMinor: editedPrice,
      sellingPoints: sellingPoints.split('\n').map(point => point.trim()).filter(Boolean),
      originalPriceMinor: original ?? null,
    };
  }

  async function handleSave(coverId?: string) {
    if (!draft || locked) return;
    setFormError(undefined);
    setSaveNotice(undefined);
    const edits = readEdits();
    if (!edits) return;
    setSaving(true);
    try {
      const saved = await controller.saveDraft({ ...edits, ...(coverId ? { imagePatch: { imageId: coverId, isCover: true } } : {}) });
      if (!saved) return;
      setTitle(saved.title ?? '');
      setDescription(saved.description ?? '');
      setSellingPoints((saved.sellingPoints ?? []).join('\n'));
      setSaveNotice(coverId ? '草稿和主图已保存。' : '草稿已保存。');
    } catch {
      // The controller displays the error without replacing local edits.
    } finally { setSaving(false); }
  }

  async function handlePublish() {
    if (!draft || locked) return;
    setFormError(undefined);
    setSaveNotice(undefined);
    const edits = readEdits();
    if (!edits) return;
    if (!publishableImages.length) { setFormError('发布前至少需要一张实拍图或 AI 图。'); return; }
    if (priceDeviationBlocked && !confirmPriceDeviation) { setFormError('定价偏离参考价超过 ±50%，请勾选二次确认后再发布。'); return; }
    if (needsCategory && (!categoryId || !categoryName.trim())) { setFormError('请填写闲鱼分类 ID 和分类名称。'); return; }
    const dirty = edits.title !== draft.title || edits.description !== draft.description || edits.priceMinor !== draft.priceMinor
      || edits.originalPriceMinor !== (draft.originalPriceMinor ?? null) || JSON.stringify(edits.sellingPoints) !== JSON.stringify(draft.sellingPoints ?? []);
    try {
      const result = await controller.publish({
        confirmPriceDeviation: priceDeviationBlocked || undefined,
        ...(needsCategory ? { categoryCode: categoryId, specOverrides: [{ propertyId: '-10000', propertyName: '分类',
          catId: categoryId, catName: categoryName.trim(), text: categoryName.trim(), channelCatId: channelId || categoryId }] } : {}),
      }, dirty ? edits : undefined);
      if (result?.itemUrl) onPublished?.(result.itemUrl);
    } catch {
      // A failed save never falls through to publish.
    }
  }

  return <div className="auto-listing-overlay" role="dialog" aria-modal="true" aria-label="自动上架">
    <div className="auto-listing-sheet">
      <div className="auto-listing-head">
        <div>
          <h2>自动上架</h2>
          <p>核对草稿后由你确认发布。参考图只用于比价。</p>
        </div>
        <Button variant="ghost" type="button" data-testid="auto-listing-close" onClick={onClose}>关闭</Button>
      </div>

      <ol className="auto-listing-steps" aria-label="步骤">
        <li data-active={step === 'prompt'} data-done={step !== 'prompt'}>1 写提示</li>
        <li data-active={step === 'generating'} data-done={step === 'review' || step === 'published'}>2 生成草稿</li>
        <li data-active={step === 'review'} data-done={step === 'published'}>3 确认草稿</li>
        <li data-active={step === 'published'}>4 发布</li>
      </ol>

      {error && <p className="auto-listing-error" role="alert">{error.message}{error.code === 'MODEL_PROVIDER_NOT_CONFIGURED' ? '（设置 → 模型配置）' : ''}</p>}
      {formError && <p className="auto-listing-error" role="alert">{formError}</p>}
      {saveNotice && <p className="auto-listing-notice" role="status">{saveNotice}</p>}

      {step === 'prompt' && <section className="auto-listing-panel" aria-label="写提示">
        <RecentDrafts api={api} accountId={accountId} busy={busy} resume={controller.resume} />
        <TextAreaField label="商品提示" required value={promptText} onChange={(event) => setPromptText(event.target.value)} rows={3} maxLength={1000} placeholder="例如：9成新索尼 WH-1000XM5 黑色，带原装盒，无维修，急出" hint="只写事实，不确定的写“以实物为准”。AI 不虚构品牌、型号、参数与成色。" />
        <div className="auto-listing-grid">
          <SelectField label="成色" value={condition} onChange={(event) => setCondition(event.target.value)} options={CONDITION_OPTIONS} />
          <InputField label="心理价下限（元）" type="number" min="0" step="0.01" inputMode="decimal" value={priceMin} onChange={(event) => setPriceMin(event.target.value)} placeholder="留空则用参考价建议" />
          <InputField label="心理价上限（元）" type="number" min="0" step="0.01" inputMode="decimal" value={priceMax} onChange={(event) => setPriceMax(event.target.value)} placeholder="留空则用参考价建议" />
        </div>
        <div className="auto-listing-field">
          <span className="ui-field-label">自有图（首选，1–9 张）</span>
          <label className="auto-listing-upload">
            <input type="file" accept="image/jpeg,image/png,image/gif,image/webp" multiple onChange={async (event) => {
              if (!event.target.files?.length) return;
              try {
                const loaded = await readFilesAsDataUrls(event.target.files);
                setImages((previous) => [...previous, ...loaded].slice(0, 9));
              } catch (caught) {
                setFormError(caught instanceof Error ? caught.message : '读取图片失败');
              }
              event.target.value = '';
            }} />
            <span>选择实拍图…</span>
          </label>
          {images.length > 0 && <div className="auto-listing-thumbs">
            {images.map((image, index) => <figure key={`${image.filename}-${index}`}>
              <img src={image.dataUrl} alt={image.filename} />
              <figcaption>{index === 0 ? '主图 · ' : ''}{image.filename}</figcaption>
              <button type="button" onClick={() => setImages((previous) => previous.filter((_, candidate) => candidate !== index))}>移除</button>
            </figure>)}
          </div>}
          <span className="ui-field-hint">没图也能生成草稿，但发布前必须有图。二手、带瑕疵的商品请用实拍图，不要用 AI 图掩盖瑕疵。</span>
        </div>
        <SelectField label="图片模式" value={imageMode} onChange={(event) => setImageMode(event.target.value as 'own' | 'ai' | 'mixed')} options={[
          { value: 'own', label: '自有图' },
          { value: 'ai', label: 'AI 生成图' },
          { value: 'mixed', label: '混合（自有图 + AI 图）' },
        ]} hint="AI 图由云端图片模型生成（设置 → 图片模型），仅适用于全新、标准化的商品；二手、带瑕疵的商品请用实拍图。未配置图片模型时，生成后会提示去设置页配置，也可直接上传实拍图。" />
        <TextAreaField label="类似商品链接（手动参考，最多 3 条）" value={referenceLinks} onChange={(event) => setReferenceLinks(event.target.value)} rows={2} placeholder={'每行一条，例如：https://www.goofish.com/item?id=1082899415753'} hint="粘贴类似商品链接，参考价需手动填写。" />
        <InputField label="参考价（元）" type="number" min="0" step="0.01" inputMode="decimal" value={referencePrice} onChange={(event) => setReferencePrice(event.target.value)} placeholder="类似商品的中位价，留空则定价无对照" hint="定价偏离参考价 ±30% 警告、±50% 发布时硬拦（须二次确认）。" />
        <div className="auto-listing-actions">
          <Button variant="primary" type="button" data-testid="auto-listing-generate" onClick={() => void handleGenerate()} disabled={busy || !promptText.trim()}>{busy ? '正在创建草稿…' : '生成草稿'}</Button>
        </div>
      </section>}

      {step === 'publish_unknown' && draft && <section className="auto-listing-panel" aria-label="发布待核对">
        <h3>发布结果待核对</h3>
        <p>{draft.title} · ¥{minorToYuan(draft.priceMinor)}</p>
        <p>闲鱼可能已经收到发布请求。请查看闲鱼在售商品，再回到商品管理同步。此草稿已锁定，避免重复上架。</p>
        <Button variant="primary" type="button" onClick={onClose}>返回商品目录</Button>
      </section>}
      {step === 'generating' && draft?.status === 'publishing' && <p role="status">正在核对发布结果，请勿重复提交。</p>}
      {step === 'generating' && draft?.status !== 'publishing' && <section className="auto-listing-panel" aria-label="生成中">
        <p>正在生成草稿…文案、定价与参考摘要并行生成{draft?.imageMode !== 'own' ? '，AI 图片随后生成' : '，图片沿用你上传的自有图'}。</p>
        <ul className="auto-listing-progress">
          <li>文案生成：{draft?.status === 'generating' ? '进行中…' : '完成'}</li>
          <li>定价建议：{draft?.status === 'generating' ? '进行中…' : '完成'}</li>
          <li>市场参考：{draft?.referenceSummary ? '完成（手动参考）' : '等待参考价'}</li>
          <li>AI 图片：{draft?.imageMode === 'own' ? '不生成（自有图模式）' : draft?.status === 'generating' ? '生成中…' : '完成'}</li>
        </ul>
        <p className="ui-field-hint">文案生成失败会进入失败态，不出半截草稿；单张 AI 图失败不阻塞整单，可在确认页重试或上传实拍图。</p>
        <div className="auto-listing-actions">
          <Button variant="ghost" type="button" onClick={() => void controller.regenerateCopy()} disabled={busy}>重新生成文案</Button>
        </div>
      </section>}

      {step === 'failed' && <section className="auto-listing-panel" aria-label="生成失败">
        <p>草稿生成失败：{draft?.errorMessage ?? error?.message ?? '未知错误'}。</p>
        <div className="auto-listing-actions">
          <Button variant="primary" type="button" onClick={() => void controller.regenerateCopy()} disabled={busy}>重新生成文案</Button>
          <Button variant="ghost" type="button" onClick={controller.reset}>重新写提示</Button>
        </div>
      </section>}

      {step === 'archived' && <section className="auto-listing-panel" aria-label="草稿已归档">
        <p>草稿已归档，可在最近草稿中查看。</p>
        <div className="auto-listing-actions">
          <Button variant="primary" type="button" onClick={controller.reset}>再来一件</Button>
          <Button variant="ghost" type="button" onClick={onClose}>返回商品目录</Button>
        </div>
      </section>}

      {step === 'review' && draft && <section className="auto-listing-panel" aria-label="确认草稿">
        {(draft.warnings ?? []).length > 0 && <div className="auto-listing-warnings" role="alert">
          <strong>请先核对：</strong>
          <ul>{draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </div>}
        {error?.code === 'DRAFT_VERSION_CONFLICT' && <Button variant="ghost" type="button" disabled={busy} onClick={() => {
          initializedDraftId.current = undefined;
          void controller.resume(draft.id);
        }}>放弃本地修改并读取最新草稿</Button>}
        <fieldset className="auto-listing-panel auto-listing-review-fields" disabled={locked}>
        <InputField label="标题（≤30 字）" value={title} maxLength={30} onChange={(event) => setTitle(event.target.value)} required />
        <TextAreaField label="卖点（每行一条，3–5 条）" value={sellingPoints} onChange={(event) => setSellingPoints(event.target.value)} rows={4} />
        <TextAreaField label="商品描述（≤2000 字）" value={description} onChange={(event) => setDescription(event.target.value)} rows={8} maxLength={2000} required />
        <div className="auto-listing-grid">
          <InputField label="售价（元）" type="number" min="0" step="0.01" inputMode="decimal" value={price} onChange={(event) => { setPrice(event.target.value); setConfirmPriceDeviation(false); }} required />
          <InputField label="原价（元，可空）" type="number" min="0" step="0.01" inputMode="decimal" value={originalPrice} onChange={(event) => setOriginalPrice(event.target.value)} />
        </div>
        {needsCategory && <div className="auto-listing-grid" aria-label="手动填写闲鱼分类">
          <InputField label="分类 ID" name="categoryId" required inputMode="numeric" value={categoryId} onChange={event => setCategoryId(event.target.value.replace(/\D/g, ''))} />
          <InputField label="分类名称" name="categoryName" required value={categoryName} onChange={event => setCategoryName(event.target.value)} />
          <InputField label="渠道分类 ID（可空）" name="categoryChannelId" inputMode="numeric" value={channelId} onChange={event => setChannelId(event.target.value.replace(/\D/g, ''))} />
        </div>}
        {draft.priceReason && <p className="ui-field-hint">定价理由：{draft.priceReason}</p>}
        {draft.referenceSummary && <div className="auto-listing-reference">
          <strong>市场参考（手动）</strong>
          <p>类似商品 {draft.referenceSummary.count} 条{draft.referenceSummary.medianMinor !== undefined ? `，参考价 ¥${(draft.referenceSummary.medianMinor / 100).toFixed(2)}` : '，未填参考价'}，抓取时间 {new Date(draft.referenceSummary.capturedAt).toLocaleString()}。</p>
          <ul>{draft.referenceSummary.links.map((link) => <li key={link}><a href={link} target="_blank" rel="noreferrer">{link}</a></li>)}</ul>
          <p className="ui-field-hint">参考图只看不选，不能上架；后端会硬拦截任何 reference 图。</p>
        </div>}
        <div className="auto-listing-field">
          <span className="ui-field-label">商品图（{publishableImages.length} 张可发布）</span>
          {publishableImages.length === 0 && <p className="auto-listing-error" role="alert">还没有可发布的图：请回到第一步上传自有实拍图，或点“生成一张 AI 图”。</p>}
          <div className="auto-listing-thumbs">
            {publishableImages.map((image) => {
              const dataUrl = image.dataUrl ?? imageDataUrls[image.id];
              const regeneratingThis = regeneratingImageId === image.id;
              return <figure key={image.id}>
                {dataUrl ? <img src={dataUrl} alt={image.isCover ? '主图' : '商品图'} /> : <span className="auto-listing-thumb-placeholder">图片加载中…</span>}
                <figcaption>{image.isCover ? '主图' : '详情图'}{image.source === 'ai' ? ' · AI 生成' : ''}</figcaption>
                {image.source === 'ai' && <button type="button" onClick={() => void controller.regenerateImage(image.id)} disabled={busy || regeneratingImageId !== undefined}>{regeneratingThis ? '重新生成中…' : '重新生成'}</button>}
                {!image.isCover && <button type="button" onClick={() => void handleSave(image.id)}>设为主图</button>}
              </figure>;
            })}
          </div>
          {coverImage && <p className="ui-field-hint">主图为第 {publishableImages.indexOf(coverImage) + 1} 张，发布时优先上传主图。</p>}
          {draft.imageMode !== 'own' && <p className="ui-field-hint">本草稿已生成 AI 图 {draft.imageGenerationCount} / 6 张（含重试）；AI 图仅适用于全新、标准化的商品，发布前请逐张核对。</p>}
          {draft.imageMode !== 'own' && publishableImages.length < 9 && draft.imageGenerationCount < 6 && <div className="auto-listing-actions">
            <Button variant="ghost" type="button" onClick={() => void controller.regenerateImage()} disabled={busy || regeneratingImageId !== undefined}>{regeneratingImageId === '__append__' ? '生成中…' : '生成一张 AI 图'}</Button>
          </div>}
        </div>
        {priceDeviationBlocked && <label className="auto-listing-confirm">
          <input type="checkbox" checked={confirmPriceDeviation} onChange={(event) => setConfirmPriceDeviation(event.target.checked)} />
          我已核对价格无误，定价偏离参考价超过 ±50% 也要发布
        </label>}
        <p className="ui-field-hint">将发布「{title.trim() || '未填写标题'}」 · {editedPrice ? '¥' + minorToYuan(editedPrice) : '售价待填写'}。发布前会保存本页修改。</p>
        </fieldset>
        <div className="auto-listing-actions">
          <Button variant="primary" type="button" data-testid="auto-listing-publish" onClick={() => void handlePublish()} disabled={locked || publishableImages.length < 1 || error?.code === 'DRAFT_VERSION_CONFLICT'}>{busy && !saving ? '发布中…' : '确认并发布'}</Button>
          <Button variant="ghost" type="button" onClick={() => void handleSave()} disabled={locked || saving}>{saving ? '保存中…' : '保存草稿'}</Button>
          <Button variant="ghost" type="button" onClick={() => void controller.regenerateCopy()} disabled={locked}>重新生成文案</Button>
          <Button variant="ghost" type="button" onClick={() => void controller.archive()} disabled={locked}>归档草稿</Button>
        </div>
      </section>}

      {step === 'published' && !publishResult && draft && <section className="auto-listing-panel" aria-label="已发布">
        <p role="status">{draft.title} 已发布，售价 ¥{minorToYuan(draft.priceMinor)}。</p>
        <Button variant="primary" type="button" onClick={onClose}>返回商品目录</Button>
      </section>}
      {step === 'published' && publishResult && <section className="auto-listing-panel" aria-label="发布成功">
        <p role="status">已发布到闲鱼：<a href={publishResult.itemUrl} target="_blank" rel="noreferrer">{publishResult.itemUrl}</a></p>
        <p>商品 ID：{publishResult.itemId}，售价 ¥{(publishResult.priceMinor / 100).toFixed(2)}，图片 {publishResult.imageCount} 张。</p>
        <div className="auto-listing-actions">
          <Button variant="primary" type="button" onClick={controller.reset}>再来一件</Button>
          <Button variant="ghost" type="button" onClick={onClose}>返回商品目录</Button>
        </div>
      </section>}
    </div>
  </div>;
}
