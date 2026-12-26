import { createHash } from 'node:crypto';
import type { ListingDraftImageRecord, ListingDraftListQuery, ListingDraftRecord, ListingPrompt, ListingReferenceSummary, Store } from './domain.js';
import type { ModelClient } from './model-client.js';
import type { ObjectStorage } from './object-storage.js';
import { normalizeProductCatalogSearchText } from './auto-reply-product-search.js';
import type { ProductPublishService, ProductPublishSpecOverride } from './product-publish.js';
import { PUBLISH_IDEMPOTENCY_LEASE_MS, PUBLISH_IDEMPOTENCY_TTL_MS, normalizePublishIdempotencyKey, publishRequestFingerprint } from './publish-idempotency.js';
import { ProductService, ServiceError } from './services.js';
import {
  IMAGE_GENERATION_INITIAL_COUNT,
  IMAGE_GENERATION_MAX_IMAGES_PER_DRAFT,
  ImageGenerationError,
  buildImagePrompts,
  generateImage,
  imageGenerationChecksum,
  isNonNewCondition,
  type GeneratedImage,
  type ImageGenerationRequest,
} from './image-generation.js';
import type { ImageProviderResolvedConfig } from './image-provider-settings.js';

/**
 * Stage 5 M1 — auto-listing drafts (OVERALL_PLAN stage 5, AUTO_LISTING_DESIGN).
 * Stage 6 M2 adds AI image generation (D-11/D-12): OpenAI-compatible
 * `images/generations` via the per-account image provider config; images land
 * in object storage as source='ai' rows and publish through the same guards.
 *
 * Flow: prompt -> async draft (copy + pricing + own images in parallel,
 * reference retrieval read-only/manual) -> draft page (editable) ->
 * "confirm & publish" calls the existing ProductPublishService.publish().
 * M1/M2 NEVER auto-publish: publish() only runs after a human confirms.
 *
 * Guards (D-12/D-15, reusing stage 1 D-05, not rebuilt):
 * - source='reference' images are hard-blocked from publish (409).
 * - Daily cap 10/account/day, publish interval >= 60s.
 * - Price deviation vs reference median: +-30% warns, +-50% hard-blocks
 *   unless the human passes confirmPriceDeviation.
 * - MTOP 429 pause (30 min/account) is enforced inside
 *   XianyuMtopClient.callApi for the publish API (D-05); this service
 *   does not re-implement it.
 * - Stage 7 N-1 publish idempotency key: same key + same parameters
 *   replays the first result, a concurrent duplicate gets 409
 *   IDEMPOTENCY_IN_PROGRESS, the same key with different parameters gets
 *   409 IDEMPOTENCY_CONFLICT (see publish-idempotency.ts).
 * - AI images: per-draft generation budget 6 attempts (initial + retries);
 *   a failed generation never blocks the draft — copy stays, the failure is
 *   a warning, and the human retries one image or uploads their own photo.
 */

export const AUTO_LISTING_DAILY_LIMIT = 10;
export const AUTO_LISTING_MIN_PUBLISH_INTERVAL_MS = 60_000;
export const AUTO_LISTING_PRICE_WARN_RATIO = 0.3;
export const AUTO_LISTING_PRICE_BLOCK_RATIO = 0.5;
export const AUTO_LISTING_MAX_IMAGES = 9;
export const AUTO_LISTING_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const AUTO_LISTING_GENERATION_LEASE_MS = 5 * 60_000;
export const AUTO_LISTING_GENERATION_TIMEOUT_MS = 120_000;
/** Stage 6 M2: per-draft AI image budget (attempts, initial + retries). */
export const AUTO_LISTING_IMAGE_BUDGET = IMAGE_GENERATION_MAX_IMAGES_PER_DRAFT;
export const AUTO_LISTING_IMAGE_INITIAL_COUNT = IMAGE_GENERATION_INITIAL_COUNT;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GOOFISH_ITEM_PATTERN = /goofish\.com\/item\?[^#]*\bid=(\d+)/i;

/** Absolute / banned phrasing (AUTO_LISTING_DESIGN §4.3). Hit -> replaced, recorded in warnings. */
const BANNED_COPY_REPLACEMENTS: Array<[RegExp, string]> = [
  [/全网最低/g, '价格实惠'],
  [/全网第一/g, '口碑不错'],
  [/正品保证|保证正品|假一赔十/g, '来源可靠'],
  [/官方正品/g, '官方渠道购入'],
  [/绝对正品/g, '来源可靠'],
  [/稳赚不赔|包赚/g, '性价比高'],
  [/秒杀/g, '优惠'],
];

export interface ListingDraftImageInput {
  filename: string;
  contentType: string;
  dataBase64: string;
}

export interface ListingDraftGenerateInput {
  adminId: string;
  accountId: string;
  promptText: string;
  name?: string;
  categoryHint?: string;
  condition?: string;
  sellingPoints?: string[];
  priceRangeMinMinor?: number;
  priceRangeMaxMinor?: number;
  stock?: number;
  postageMode?: string;
  postageMinor?: number;
  location?: string;
  imageMode: 'own' | 'ai' | 'mixed';
  referenceLinks?: string[];
  referencePriceMinor?: number;
  images?: ListingDraftImageInput[];
  requestId: string;
  traceId: string;
}

export interface ListingDraftView {
  draft: ListingDraftRecord;
  images: ListingDraftImageRecord[];
}

export interface ListingDraftPublishInput {
  expectedGenerationVersion?: number;
  adminId: string;
  draftId: string;
  imageIds?: string[];
  confirmPriceDeviation?: boolean;
  categoryCode?: string;
  specOverrides?: ProductPublishSpecOverride[];
  postageMode?: 'free' | 'distance' | 'fixed' | 'none';
  postageMinor?: number;
  location?: string;
  /** Stage 7 N-1: client-supplied idempotency key (`Idempotency-Key` header or body). Absent -> the server generates one and returns it. */
  idempotencyKey?: string;
  requestId: string;
  traceId: string;
}

export interface ListingDraftPublishResult {
  draft: ListingDraftRecord;
  productId: string;
  itemId: string;
  itemUrl: string;
  priceMinor: number;
  imageCount: number;
  /** The key this execution ran under (client-supplied or server-generated). Reuse it to retry safely. */
  idempotencyKey: string;
  /** True when this response replays a previous execution under the same key (no second item was published). */
  replayed?: boolean;
}

export function parseGoofishItemId(link: string): string | undefined {
  const match = GOOFISH_ITEM_PATTERN.exec(link.trim());
  return match?.[1];
}

/**
 * D-13 downgrade: reference retrieval is manual. Links are validated as
 * goofish item URLs (item id extracted for display); the price is typed
 * in by the human and used as the reference median. No live search is
 * attempted — see docs/operations/reference-search-spike-stage5.md.
 */
export function buildReferenceSummary(links: string[], referencePriceMinor?: number): ListingReferenceSummary {
  const cleanLinks = links.map((link) => link.trim()).filter(Boolean).slice(0, 3);
  const itemIds: string[] = [];
  for (const link of cleanLinks) {
    const itemId = parseGoofishItemId(link);
    if (itemId && !itemIds.includes(itemId)) itemIds.push(itemId);
  }
  return {
    source: 'manual',
    links: cleanLinks,
    itemIds,
    ...(referencePriceMinor !== undefined ? { referencePriceMinor, medianMinor: referencePriceMinor } : {}),
    count: cleanLinks.length,
    capturedAt: new Date().toISOString(),
  };
}

export function sanitizeListingCopy(value: string): { text: string; replaced: string[] } {
  let text = value;
  const replaced: string[] = [];
  for (const [pattern, replacement] of BANNED_COPY_REPLACEMENTS) {
    // Global regexes are stateful (lastIndex); reset before each test.
    pattern.lastIndex = 0;
    if (pattern.test(text)) {
      replaced.push(pattern.source);
      pattern.lastIndex = 0;
      text = text.replace(pattern, replacement);
    }
  }
  return { text, replaced };
}

/** Extract the generated JSON object from a model reply (fenced or bare). */
export function parseGeneratedCopy(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function priceDeviationRatio(priceMinor: number, medianMinor: number): number {
  if (medianMinor <= 0) return 0;
  return Math.abs(priceMinor - medianMinor) / medianMinor;
}

export function priceDeviationWarnings(priceMinor: number | undefined, medianMinor: number | undefined): string[] {
  if (priceMinor === undefined || medianMinor === undefined || medianMinor <= 0) return [];
  const ratio = priceDeviationRatio(priceMinor, medianMinor);
  if (ratio > AUTO_LISTING_PRICE_BLOCK_RATIO) return [`定价偏离参考价中位数 ${(ratio * 100).toFixed(0)}%，超过 ±50%，发布时需要二次确认`];
  if (ratio > AUTO_LISTING_PRICE_WARN_RATIO) return [`定价偏离参考价中位数 ${(ratio * 100).toFixed(0)}%，超过 ±30%，请核对后再发布`];
  return [];
}

function clampToRange(priceMinor: number, min?: number, max?: number): { price: number; clamped: boolean } {
  if (min !== undefined && priceMinor < min) return { price: min, clamped: true };
  if (max !== undefined && priceMinor > max) return { price: max, clamped: true };
  return { price: priceMinor, clamped: false };
}

function toMinorYuan(minor: number): string {
  return `¥${(minor / 100).toFixed(2)}`;
}

export class ListingDraftService {
  constructor(
    private readonly store: Store,
    private readonly products: ProductService,
    private readonly publisher: ProductPublishService,
    private readonly resolveModelClient: (adminId: string, accountId: string) => Promise<ModelClient | undefined>,
    private readonly audit: (input: { actorId: string; action: string; targetRef?: string; requestId: string; traceId: string; payload: unknown; accountId?: string }) => Promise<string>,
    private readonly objectStorage: ObjectStorage,
    private readonly now: () => number = Date.now,
    private readonly resolveImageProvider: (adminId: string, accountId: string) => Promise<ImageProviderResolvedConfig | undefined> = async () => undefined,
    private readonly generateImageFn: (input: ImageGenerationRequest) => Promise<GeneratedImage> = generateImage,
  ) {}

  private async update(input: import('./domain.js').ListingDraftUpdate): Promise<ListingDraftRecord> {
    try {
      const updated = await this.store.updateListingDraft(input);
      if (!updated) throw new ServiceError(409, 'DRAFT_VERSION_CONFLICT', '草稿状态已变化，请刷新后重试');
      return updated;
    } catch (error) {
      throw mapListingStoreError(error);
    }
  }

  async generate(input: ListingDraftGenerateInput): Promise<ListingDraftView> {
    const prompt = normalizePrompt(input);
    let referenceSummary: ListingReferenceSummary | undefined;
    if (prompt.referenceLinks?.length || prompt.referencePriceMinor !== undefined) {
      referenceSummary = buildReferenceSummary(prompt.referenceLinks ?? [], prompt.referencePriceMinor);
    }
    let draft: ListingDraftRecord;
    try {
      draft = await this.store.createListingDraft({ adminId: input.adminId, accountId: input.accountId, prompt, referenceSummary, holdForUpload: Boolean(input.images?.length) });
    } catch (error) {
      throw mapListingStoreError(error);
    }
    const images: ListingDraftImageRecord[] = [];
    const imagesInput = input.images ?? [];
    try {
      for (let index = 0; index < imagesInput.length; index++) {
        images.push(await this.storeOwnImage(input, draft, imagesInput[index], index));
      }
      if (images.length) draft = await this.update({ adminId: input.adminId, draftId: draft.id, expectedStatus: 'generating', expectedGenerationVersion: draft.generationVersion, patch: { claimedAt: null } });
    } catch (error) {
      await this.store.updateListingDraft({ adminId: input.adminId, draftId: draft.id, expectedStatus: 'generating', expectedGenerationVersion: draft.generationVersion, patch: { status: 'failed', claimedAt: null, errorCode: 'LISTING_IMAGE_UPLOAD_FAILED', errorMessage: '图片保存失败' } }).catch(() => undefined);
      throw error instanceof ServiceError ? error : new ServiceError(502, 'LISTING_IMAGE_UPLOAD_FAILED', '自有图保存失败，请重试');
    }
    await this.audit({ actorId: input.adminId, action: 'listing.draft.created', targetRef: draft.id, requestId: input.requestId, traceId: input.traceId, accountId: input.accountId, payload: { promptText: prompt.promptText, imageMode: prompt.imageMode, imageCount: images.length, hasReference: Boolean(referenceSummary) } });
    return { draft, images };
  }

  private async storeOwnImage(input: ListingDraftGenerateInput, draft: ListingDraftRecord, image: ListingDraftImageInput, index: number): Promise<ListingDraftImageRecord> {
    const filename = image.filename.trim().slice(0, 180) || `image-${index + 1}`;
    const contentType = image.contentType.trim().toLowerCase();
    if (!/^image\/(jpeg|jpg|png|gif|webp)$/i.test(contentType)) throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图不是支持的图片格式（jpeg/png/gif/webp）`);
    const data = Buffer.from(image.dataBase64.replace(/\s+/g, ''), 'base64');
    if (data.length === 0 || data.length > AUTO_LISTING_MAX_IMAGE_BYTES) throw new ServiceError(422, 'VALIDATION_FAILED', `第 ${index + 1} 张图大小不合法（须在 10MB 以内）`);
    const checksum = createHash('sha256').update(data).digest('hex');
    const extension = contentType.split('/')[1] === 'jpeg' ? 'jpg' : contentType.split('/')[1];
    const storageKey = `auto-listing/${draft.id}/${index}-${checksum.slice(0, 12)}.${extension}`;
    await this.objectStorage.putObject({ key: storageKey, body: data, contentType });
    return this.store.addListingDraftImage({ adminId: input.adminId, draftId: draft.id, storageKey, source: 'own', isCover: index === 0, checksum, mimeType: contentType, sortOrder: index });
  }

  /** Worker entry: run one generation pass for a draft in 'generating'. */
  async processGeneration(draftId: string, claimedVersion?: number): Promise<ListingDraftRecord> {
    const draft = await this.store.getGeneratingListingDraft(draftId);
    if (claimedVersion !== undefined && draft?.generationVersion !== claimedVersion) {
      throw new ServiceError(409, 'DRAFT_VERSION_CONFLICT', '草稿生成任务已被替换');
    }
    if (!draft) throw new ServiceError(404, 'NOT_FOUND', 'listing draft not found');
    const client = await this.resolveModelClient(draft.adminId, draft.accountId);
    if (!client) return this.failDraft(draft, 'MODEL_PROVIDER_NOT_CONFIGURED', '请先在配置页设置当前账号的模型 Provider');
    const generated = await this.callModelWithRetry(client, draft);
    if (!generated) return this.failDraft(draft, 'MODEL_PROVIDER_EMPTY', '模型未返回可用文案，请重试生成');
    const warnings: string[] = [];
    const prompt = draft.prompt;
    // Title: <=30 chars, banned-word sanitized, duplicate-title warning.
    let title = String(generated.title ?? '').trim();
    const titleSanitized = sanitizeListingCopy(title);
    if (titleSanitized.replaced.length > 0) warnings.push(`标题含绝对化用语，已替换：${titleSanitized.replaced.join('、')}`);
    title = titleSanitized.text.slice(0, 30);
    if (!title) return this.failDraft(draft, 'MODEL_PROVIDER_EMPTY', '模型未返回可用标题，请重试生成');
    // Description: <=2000 chars, banned-word sanitized.
    let description = String(generated.description ?? '').trim();
    const descriptionSanitized = sanitizeListingCopy(description);
    if (descriptionSanitized.replaced.length > 0) warnings.push(`描述含绝对化用语，已替换：${descriptionSanitized.replaced.join('、')}`);
    description = descriptionSanitized.text.slice(0, 2000);
    if (!description) return this.failDraft(draft, 'MODEL_PROVIDER_EMPTY', '模型未返回可用描述，请重试生成');
    // Selling points: 3-5, each grounded in the prompt; no invented facts.
    const sellingPoints = (Array.isArray(generated.sellingPoints) ? generated.sellingPoints : []).map((point) => sanitizeListingCopy(String(point ?? '').trim()).text).filter(Boolean).slice(0, 5);
    // Price: integer cents, clamped into the user's range when given.
    let priceMinor = Number(generated.priceMinor);
    if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) return this.failDraft(draft, 'MODEL_PROVIDER_EMPTY', '模型未返回合法价格，请重试生成');
    const clamped = clampToRange(priceMinor, prompt.priceRangeMinMinor, prompt.priceRangeMaxMinor);
    if (clamped.clamped) warnings.push(`模型建议价超出你给的价格区间，已按区间边界调整为 ${toMinorYuan(clamped.price)}`);
    priceMinor = clamped.price;
    let originalPriceMinor = generated.originalPriceMinor === undefined || generated.originalPriceMinor === null ? undefined : Number(generated.originalPriceMinor);
    if (originalPriceMinor !== undefined && (!Number.isSafeInteger(originalPriceMinor) || originalPriceMinor < priceMinor)) originalPriceMinor = undefined;
    const priceReason = String(generated.priceReason ?? '').trim().slice(0, 500) || undefined;
    // Duplicate-title warning against this account's existing products.
    const duplicateTitle = await this.findDuplicateTitle(draft.adminId, draft.accountId, title);
    if (duplicateTitle) warnings.push(`标题与已有商品“${duplicateTitle}”重复，请修改后发布，避免重复铺货`);
    // Price deviation vs the manual reference median.
    warnings.push(...priceDeviationWarnings(priceMinor, draft.referenceSummary?.medianMinor));
    // Stage 6 M2: AI images (only when the draft asked for them). A failed
    // image never blocks the draft — copy stays, the failure is a warning,
    // and the human retries one image or uploads their own photo.
    await this.generateDraftImages(draft, title, generated, warnings);
    if (!draft.referenceSummary) warnings.push('未填参考价，定价无市场对照；建议粘贴 1–3 条类似商品链接并填写参考价');
    const updated = await this.update({
      expectedStatus: 'generating',
      expectedGenerationVersion: draft.generationVersion,
      adminId: draft.adminId,
      draftId: draft.id,
      patch: {
        title,
        sellingPoints,
        description,
        priceMinor,
        originalPriceMinor,
        priceReason,
        warnings,
        status: 'draft',
        errorCode: null,
        errorMessage: null,
        claimedAt: null,
      },
    });
    await this.audit({ actorId: draft.adminId, action: 'listing.draft.generated', targetRef: draft.id, requestId: `auto-listing-${draft.id}`, traceId: `auto-listing-${draft.id}`, accountId: draft.accountId, payload: { generationVersion: draft.generationVersion, title, priceMinor, warnings } });
    return updated;
  }

  private async callModelWithRetry(client: ModelClient, draft: ListingDraftRecord): Promise<Record<string, unknown> | undefined> {
    const reference = draft.referenceSummary;
    const userPrompt = [
      `商品提示：${draft.prompt.promptText}`,
      draft.prompt.name ? `品名：${draft.prompt.name}` : '',
      draft.prompt.categoryHint ? `品类提示：${draft.prompt.categoryHint}` : '',
      draft.prompt.condition ? `成色：${draft.prompt.condition}` : '',
      draft.prompt.sellingPoints?.length ? `用户给的卖点：${draft.prompt.sellingPoints.join('、')}` : '',
      draft.prompt.priceRangeMinMinor !== undefined || draft.prompt.priceRangeMaxMinor !== undefined ? `价格区间：${draft.prompt.priceRangeMinMinor ?? ''}–${draft.prompt.priceRangeMaxMinor ?? ''}（分）` : '',
      reference?.medianMinor !== undefined ? `参考价：类似商品 ${reference.count} 件，中位数 ${reference.medianMinor} 分（人工填写）` : '参考价：无（用户未填）',
      draft.prompt.stock !== undefined ? `库存：${draft.prompt.stock}` : '',
    ].filter(Boolean).join('\n');
    const messages = [
      {
        role: 'system' as const,
        content: '你是闲鱼商品文案编辑。只输出 JSON，不要解释过程。\n铁律：\n1. 只写用户提供的事实，不虚构品牌、型号、参数、成色、配件、保修与发货时效；不确定的写“以实物为准”或留空，不许编。\n2. 标题 ≤30 字，不堆砌关键词，不用“全网最低/第一/正品保证”等绝对化用语。\n3. 描述 ≤2000 字，分段：商品概况 / 成色与瑕疵（有瑕疵必须写）/ 配件清单 / 适用场景 / 发货与售后。\n4. 价格建议必须给出来源（用户区间 / 参考价中位数），偏离参考价中位数 ±30% 以上要在 priceReason 里说明。\n5. 输出 JSON 字段：title, sellingPoints(3-5条), description, priceMinor(整数分), originalPriceMinor?, priceReason, imagePrompts[](给生图用的英文提示词，主图+细节图各一条，最多 3 条；只描述商品本身与拍摄方式，不编品牌参数)。',
      },
      { role: 'user' as const, content: userPrompt },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      let result: { content: string };
      try {
        result = await client.complete({ messages });
      } catch {
        return undefined;
      }
      const parsed = parseGeneratedCopy(result.content);
      if (parsed && typeof parsed.title === 'string' && typeof parsed.description === 'string') return parsed;
    }
    return undefined;
  }

  /**
   * Stage 6 M2: generate the draft's AI images after the copy is ready.
   * Runs only when imageMode is 'ai'/'mixed' and no AI image exists yet
   * (a copy-regen must not duplicate images). Every attempt consumes one
   * unit of the per-draft budget of 6, successful or not; a failed image
   * only adds a warning — the draft still lands in 'draft' with its copy,
   * and the human retries or uploads their own photo. No image provider
   * configured is a warning too, never a failed draft.
   */
  private async generateDraftImages(draft: ListingDraftRecord, title: string, generated: Record<string, unknown>, warnings: string[]): Promise<void> {
    const prompt = draft.prompt;
    if (prompt.imageMode === 'own') return;
    // D-12 honesty: AI images are only for new, standardised goods.
    if (isNonNewCondition(prompt.condition)) warnings.push('该商品为二手/非全新，建议用实拍图；AI 图不得用于掩盖瑕疵，发布前请逐张核对');
    const existing = await this.store.listListingDraftImages(draft.adminId, draft.id);
    if (existing.some((image) => image.source === 'ai')) return;
    const remainingBudget = AUTO_LISTING_IMAGE_BUDGET - draft.imageGenerationCount;
    if (remainingBudget <= 0) {
      warnings.push(`单草稿生图已达上限 ${AUTO_LISTING_IMAGE_BUDGET} 张（含重试），请上传自己的图片`);
      return;
    }
    const provider = await this.resolveImageProvider(draft.adminId, draft.accountId);
    if (!provider) {
      warnings.push('未配置图片模型，请先配置或上传自己的图片（设置 → 图片模型）');
      return;
    }
    if (existing.length >= AUTO_LISTING_MAX_IMAGES) return;
    const prompts = buildImagePrompts({ ...draft, title }, generated, Math.min(AUTO_LISTING_IMAGE_INITIAL_COUNT, remainingBudget, AUTO_LISTING_MAX_IMAGES - existing.length));
    let attempts = 0;
    let succeeded = 0;
    for (let index = 0; index < prompts.length; index++) {
      attempts += 1;
      const reserved = await this.update({
        adminId: draft.adminId, draftId: draft.id, expectedStatus: 'generating',
        expectedGenerationVersion: draft.generationVersion,
        expectedImageGenerationCount: draft.imageGenerationCount + attempts - 1,
        patch: { imageGenerationCount: draft.imageGenerationCount + attempts },
      });
      try {
        const image = await this.generateImageFn({ config: { baseUrl: provider.baseUrl, apiKey: provider.apiKey, model: provider.model, timeoutMs: provider.timeoutMs }, prompt: prompts[index]! });
        const appendImage = await this.prepareAiImage(draft, image, prompts[index]!, existing.length + succeeded);
        await this.update({ adminId: draft.adminId, draftId: draft.id, expectedStatus: 'generating',
          expectedGenerationVersion: draft.generationVersion, expectedImageGenerationCount: reserved.imageGenerationCount,
          appendImage, patch: { imageGenerationCount: reserved.imageGenerationCount } });
        succeeded += 1;
      } catch (error) {
        warnings.push(`第 ${index + 1} 张 AI 图生成失败（${imageFailureMessage(error)}），可点“生成 AI 图”重试，或上传自己的图片`);
      }
    }
    if (succeeded === 0) warnings.push('AI 图一张也没生成成功，草稿文案与定价不受影响；可稍后重试，或上传自己的图片后发布');
  }

  private async prepareAiImage(draft: ListingDraftRecord, image: GeneratedImage, generationPrompt: string, sortOrder: number): Promise<Omit<ListingDraftImageRecord, 'id' | 'draftId' | 'createdAt'>> {
    const checksum = imageGenerationChecksum(image.data);
    const extension = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType.split('/')[1] ?? 'png';
    const storageKey = `auto-listing/${draft.id}/ai-${sortOrder}-${checksum.slice(0, 12)}.${extension}`;
    await this.objectStorage.putObject({ key: storageKey, body: image.data, contentType: image.mimeType });
    return { storageKey, source: 'ai', isCover: sortOrder === 0, checksum, mimeType: image.mimeType, generationPrompt, sortOrder };
  }

  /**
   * Stage 6 M2: regenerate one AI image, or append one AI image when no
   * imageId is given (the retry path for a failed initial generation).
   * Only that image row is replaced — other images and the copy are
   * untouched. The old object bytes stay in storage unreferenced (there is
   * no single-object delete; a retention sweep can clean unreferenced
   * keys). A failed regeneration leaves the old image in place.
   */
  async regenerateImage(input: { adminId: string; draftId: string; expectedGenerationVersion?: number; imageId?: string; requestId: string; traceId: string }): Promise<ListingDraftView> {
    const draft = await this.requireDraft(input.adminId, input.draftId, input.expectedGenerationVersion);
    if (draft.status !== 'draft') throw new ServiceError(409, 'DRAFT_NOT_REGENERABLE', '只有待确认的草稿可以重新生成图片');
    if (draft.imageGenerationCount >= AUTO_LISTING_IMAGE_BUDGET) throw new ServiceError(409, 'IMAGE_BUDGET_EXCEEDED', `单草稿生图已达上限 ${AUTO_LISTING_IMAGE_BUDGET} 张（含重试），请上传自己的图片或归档后重新生成草稿`);
    const images = await this.store.listListingDraftImages(input.adminId, draft.id);
    let target: ListingDraftImageRecord | undefined;
    let promptText: string;
    let sortOrder: number;
    if (input.imageId) {
      target = images.find((image) => image.id === input.imageId);
      if (!target) throw new ServiceError(404, 'NOT_FOUND', 'listing draft image not found');
      if (target.source !== 'ai') throw new ServiceError(409, 'IMAGE_NOT_REGENERABLE', '只有 AI 生成图可以重新生成，自有图请重新上传');
      promptText = target.generationPrompt?.trim() || buildImagePrompts(draft, {}, 1)[0]!;
      sortOrder = target.sortOrder;
    } else {
      if (images.length >= AUTO_LISTING_MAX_IMAGES) throw new ServiceError(422, 'VALIDATION_FAILED', '草稿图片已达 9 张上限');
      promptText = buildImagePrompts(draft, {}, 1)[0]!;
      sortOrder = images.length === 0 ? 0 : Math.max(...images.map((image) => image.sortOrder)) + 1;
    }
    const provider = await this.resolveImageProvider(input.adminId, draft.accountId);
    if (!provider) throw new ServiceError(409, 'IMAGE_PROVIDER_NOT_CONFIGURED', '未配置图片模型，请先配置或上传自己的图片（设置 → 图片模型）');
    // The attempt consumes budget even when it fails (design §7.2, "含重试").
    const counted = await this.update({
      adminId: input.adminId, draftId: draft.id, expectedStatus: 'draft',
      expectedGenerationVersion: draft.generationVersion, expectedImageGenerationCount: draft.imageGenerationCount,
      imageLeaseBefore: new Date(Date.now() - AUTO_LISTING_GENERATION_LEASE_MS).toISOString(),
      patch: { imageGenerationCount: draft.imageGenerationCount + 1, claimedAt: new Date().toISOString() },
    });
    try {
      const generated = await this.generateImageFn({ config: { baseUrl: provider.baseUrl, apiKey: provider.apiKey, model: provider.model, timeoutMs: provider.timeoutMs }, prompt: promptText });
      const image = await this.prepareAiImage(draft, generated, promptText, sortOrder);
      await this.update({
        adminId: input.adminId, draftId: draft.id, expectedStatus: 'draft', expectedGenerationVersion: draft.generationVersion,
        expectedImageGenerationCount: counted.imageGenerationCount,
        ...(target ? { imagePatch: { imageId: target.id, storageKey: image.storageKey, checksum: image.checksum, generationPrompt: promptText, mimeType: image.mimeType } } : { appendImage: image }),
        patch: { claimedAt: null, generationVersion: draft.generationVersion + 1 },
      });
    } catch (error) {
      // Release this attempt only. The consumed budget is never refunded.
      await this.store.updateListingDraft({ adminId: input.adminId, draftId: draft.id, expectedStatus: 'draft',
        expectedImageGenerationCount: counted.imageGenerationCount, patch: { claimedAt: null } }).catch(() => undefined);
      if (error instanceof ServiceError) throw error;
      if (error instanceof ImageGenerationError) throw new ServiceError(502, error.code, error.message);
      throw new ServiceError(502, 'IMAGE_PROVIDER_FAILED', '图片生成或保存失败');
    }
    await this.audit({ actorId: input.adminId, action: 'listing.draft.image_regenerated', targetRef: draft.id, requestId: input.requestId, traceId: input.traceId, accountId: draft.accountId, payload: { imageId: target?.id, replaced: Boolean(target), imageGenerationCount: draft.imageGenerationCount + 1 } });
    const fresh = await this.requireDraft(input.adminId, draft.id, draft.generationVersion + 1);
    return { draft: fresh, images: await this.store.listListingDraftImages(input.adminId, draft.id) };
  }

  private async findDuplicateTitle(adminId: string, accountId: string, title: string): Promise<string | undefined> {
    const normalized = normalizeProductCatalogSearchText(title);
    if (!normalized) return undefined;
    const listed = await this.products.list(adminId, { accountId, page: 1, pageSize: 100 });
    const hit = listed.items.find((product) => normalizeProductCatalogSearchText(product.title) === normalized);
    return hit?.title;
  }

  private async failDraft(draft: ListingDraftRecord, errorCode: string, errorMessage: string): Promise<ListingDraftRecord> {
    const updated = await this.update({ adminId: draft.adminId, draftId: draft.id, expectedStatus: 'generating', expectedGenerationVersion: draft.generationVersion, patch: { status: 'failed', errorCode, errorMessage, claimedAt: null } });
    await this.audit({ actorId: draft.adminId, action: 'listing.draft.generation_failed', targetRef: draft.id, requestId: `auto-listing-${draft.id}`, traceId: `auto-listing-${draft.id}`, accountId: draft.accountId, payload: { errorCode, errorMessage } });
    return updated;
  }

  async regenerateCopy(input: { adminId: string; draftId: string; expectedGenerationVersion?: number; requestId: string; traceId: string }): Promise<ListingDraftRecord> {
    const draft = await this.requireDraft(input.adminId, input.draftId, input.expectedGenerationVersion);
    if (draft.status !== 'draft' && draft.status !== 'failed') throw new ServiceError(409, 'DRAFT_NOT_REGENERABLE', '只有待确认或生成失败的草稿可以重新生成文案');
    const updated = await this.update({ adminId: input.adminId, draftId: draft.id, expectedStatus: draft.status, expectedGenerationVersion: draft.generationVersion, patch: { status: 'generating', generationVersion: draft.generationVersion + 1, errorCode: null, errorMessage: null, claimedAt: null } });
    await this.audit({ actorId: input.adminId, action: 'listing.draft.regenerate_copy', targetRef: draft.id, requestId: input.requestId, traceId: input.traceId, accountId: draft.accountId, payload: { generationVersion: updated.generationVersion } });
    return updated;
  }

  async updateReference(input: { adminId: string; draftId: string; expectedGenerationVersion?: number; links: string[]; referencePriceMinor?: number; requestId: string; traceId: string }): Promise<ListingDraftRecord> {
    const draft = await this.requireDraft(input.adminId, input.draftId, input.expectedGenerationVersion);
    if (draft.status !== 'draft' && draft.status !== 'generating' && draft.status !== 'failed') throw new ServiceError(409, 'DRAFT_NOT_EDITABLE', '当前状态的草稿不能修改参考信息');
    if (!Array.isArray(input.links) || input.links.length > 3) throw new ServiceError(422, 'VALIDATION_FAILED', '参考链接最多 3 条');
    for (const link of input.links) {
      if (!parseGoofishItemId(link)) throw new ServiceError(422, 'VALIDATION_FAILED', `参考链接不是有效的闲鱼商品链接：${link.slice(0, 80)}`);
    }
    if (input.referencePriceMinor !== undefined && (!Number.isSafeInteger(input.referencePriceMinor) || input.referencePriceMinor <= 0)) throw new ServiceError(422, 'VALIDATION_FAILED', '参考价必须是大于 0 的整数分');
    const referenceSummary = buildReferenceSummary(input.links, input.referencePriceMinor);
    const warnings = draft.warnings.filter((warning) => !warning.startsWith('定价偏离参考价') && warning !== '未填参考价，定价无市场对照；建议粘贴 1–3 条类似商品链接并填写参考价');
    warnings.push(...priceDeviationWarnings(draft.priceMinor, referenceSummary.medianMinor));
    if (!referenceSummary.medianMinor) warnings.push('未填参考价，定价无市场对照；建议粘贴 1–3 条类似商品链接并填写参考价');
    const updated = await this.update({ adminId: input.adminId, draftId: draft.id, expectedStatus: draft.status, expectedGenerationVersion: draft.generationVersion, patch: { referenceSummary, warnings, generationVersion: draft.generationVersion + 1, ...(draft.status === 'generating' ? { claimedAt: null } : {}) } });
    await this.audit({ actorId: input.adminId, action: 'listing.draft.reference_updated', targetRef: draft.id, requestId: input.requestId, traceId: input.traceId, accountId: draft.accountId, payload: { links: referenceSummary.links, itemIds: referenceSummary.itemIds, referencePriceMinor: referenceSummary.referencePriceMinor } });
    return updated;
  }

  async updateDraft(input: { adminId: string; draftId: string; expectedGenerationVersion: number; patch: { title?: string; sellingPoints?: string[]; description?: string; priceMinor?: number; originalPriceMinor?: number | null; priceReason?: string; categoryCode?: string }; imagePatch?: { imageId: string; isCover?: boolean; sortOrder?: number }; requestId: string; traceId: string }): Promise<ListingDraftView> {
    const draft = await this.requireDraft(input.adminId, input.draftId);
    if (draft.status !== 'draft') throw new ServiceError(409, 'DRAFT_NOT_EDITABLE', '只有待确认的草稿可以编辑');
    if (!Number.isSafeInteger(input.expectedGenerationVersion) || input.expectedGenerationVersion < 1) throw new ServiceError(422, 'VALIDATION_FAILED', 'expectedGenerationVersion must be a positive integer');
    const patch = normalizeDraftPatch(input.patch);
    if (input.imagePatch && (!UUID_PATTERN.test(input.imagePatch.imageId) ||
        (input.imagePatch.sortOrder !== undefined && (!Number.isSafeInteger(input.imagePatch.sortOrder) || input.imagePatch.sortOrder < 0)))) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '图片编号或顺序无效');
    }
    const updated = await this.update({
      adminId: input.adminId, draftId: draft.id, expectedStatus: 'draft', expectedGenerationVersion: input.expectedGenerationVersion,
      imagePatch: input.imagePatch, patch: { ...patch, warnings: recomputeWarnings(draft, patch), generationVersion: input.expectedGenerationVersion + 1 },
    });
    await this.audit({ actorId: input.adminId, action: 'listing.draft.updated', targetRef: draft.id, requestId: input.requestId, traceId: input.traceId, accountId: draft.accountId, payload: { generationVersion: updated.generationVersion, fields: Object.keys(patch) } });
    return { draft: updated, images: await this.store.listListingDraftImages(input.adminId, draft.id) };
  }

  async archiveDraft(input: { adminId: string; draftId: string; expectedGenerationVersion?: number; requestId: string; traceId: string }): Promise<ListingDraftRecord> {
    const draft = await this.requireDraft(input.adminId, input.draftId, input.expectedGenerationVersion);
    if (draft.status !== 'generating' && draft.status !== 'draft' && draft.status !== 'failed') throw new ServiceError(409, 'DRAFT_NOT_ARCHIVABLE', '当前状态的草稿不能归档');
    const updated = await this.update({ adminId: input.adminId, draftId: draft.id, expectedStatus: draft.status, expectedGenerationVersion: draft.generationVersion, patch: { status: 'archived', claimedAt: null, generationVersion: draft.generationVersion + 1 } });
    await this.audit({ actorId: input.adminId, action: 'listing.draft.archived', targetRef: draft.id, requestId: input.requestId, traceId: input.traceId, accountId: draft.accountId, payload: { fromStatus: draft.status } });
    return updated;
  }

  async getDraft(input: { adminId: string; draftId: string }): Promise<ListingDraftView> {
    const draft = await this.requireDraft(input.adminId, input.draftId);
    return { draft, images: await this.store.listListingDraftImages(input.adminId, draft.id) };
  }

  async listDrafts(adminId: string, query: ListingDraftListQuery): Promise<{ items: ListingDraftRecord[]; page: number; pageSize: number; total: number; totalPages: number }> {
    if (query.accountId && (!UUID_PATTERN.test(query.accountId) || !(await this.store.hasAccountScope(adminId, query.accountId)))) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    return this.store.listListingDrafts(adminId, query);
  }

  async getDraftImageDataUrl(input: { adminId: string; draftId: string; imageId: string }): Promise<{ dataUrl: string; mimeType: string }> {
    const draft = await this.requireDraft(input.adminId, input.draftId);
    const images = await this.store.listListingDraftImages(input.adminId, draft.id);
    const image = images.find((candidate) => candidate.id === input.imageId);
    if (!image) throw new ServiceError(404, 'NOT_FOUND', 'listing draft image not found');
    if (image.source === 'reference' || !image.storageKey) throw new ServiceError(409, 'REFERENCE_IMAGE_BLOCKED', '参考图不能查看为上架图');
    const object = await this.objectStorage.getObject(image.storageKey);
    if (!object) throw new ServiceError(502, 'LISTING_IMAGE_UNAVAILABLE', '草稿图片已丢失，请重新上传');
    return { dataUrl: `data:${image.mimeType ?? 'image/jpeg'};base64,${Buffer.from(object.body).toString('base64')}`, mimeType: image.mimeType ?? 'image/jpeg' };
  }

  /**
   * A human confirms one particular draft revision. A successful call may
   * be replayed by key. Once dispatched, ambiguous outcomes are quarantined
   * on the draft itself, independently of the key's lease and TTL.
   */
  async publish(input: ListingDraftPublishInput): Promise<ListingDraftPublishResult> {
    const draft = await this.requireDraft(input.adminId, input.draftId);
    const idempotencyKey = normalizePublishIdempotencyKey(input.idempotencyKey);
    if (draft.status === 'publish_unknown') throw new ServiceError(409, 'PUBLISH_OUTCOME_UNKNOWN', '上次发布结果待核对，请先在闲鱼查看在售商品，切勿重复发布');
    if (input.expectedGenerationVersion !== undefined && input.expectedGenerationVersion !== draft.generationVersion) {
      throw new ServiceError(409, 'DRAFT_VERSION_CONFLICT', '草稿已变化，请重新核对后再发布');
    }
    // Stage 7 review N-2: fingerprint the EFFECTIVE publish parameters,
    // not the raw request. categoryCode / postageMode / postageMinor /
    // location fall back to the draft / prompt defaults when omitted, so
    // "omitted" and "explicitly the same value" must hash identically —
    // otherwise the same request reused under one key gets a false 409
    // IDEMPOTENCY_CONFLICT. input.location is not sent to the publisher
    // at all (the draft prompt location is), so it must not enter the
    // fingerprint either. imageIds / specOverrides / confirmPriceDeviation
    // have no draft default, so they still fingerprint as supplied.
    const fingerprint = publishRequestFingerprint({
      generationVersion: draft.generationVersion,
      imageIds: input.imageIds,
      confirmPriceDeviation: input.confirmPriceDeviation,
      categoryCode: input.categoryCode ?? draft.categoryCode,
      specOverrides: input.specOverrides,
      postageMode: input.postageMode ?? parsePostageMode(draft.prompt.postageMode),
      postageMinor: input.postageMinor ?? draft.prompt.postageMinor,
      location: parseLocationLabel(draft.prompt.location)?.area,
    });
    const claim = await this.store.claimListingPublishIdempotency({
      adminId: input.adminId, draftId: draft.id, idempotencyKey, requestFingerprint: fingerprint,
      leaseMs: PUBLISH_IDEMPOTENCY_LEASE_MS, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now: new Date(this.now()).toISOString(),
    });
    if (claim.outcome === 'replay') {
      const stored = claim.record.result;
      if (!stored) throw new ServiceError(500, 'IDEMPOTENCY_RESULT_MISSING', '幂等记录缺少首次发布结果，请联系管理员核对');
      // Stage 7 review N-1: the replay must not return the pre-publish
      // snapshot (status 'draft'). Re-read the draft so the replayed
      // result shows the published state; if the re-read itself fails,
      // the stored first result is still returned with the snapshot
      // rather than failing a publish that already succeeded.
      const fresh = await this.store.getListingDraft(input.adminId, draft.id).catch(() => undefined);
      return { draft: fresh ?? draft, productId: stored.productId, itemId: stored.itemId, itemUrl: stored.itemUrl, priceMinor: stored.priceMinor, imageCount: stored.imageCount, idempotencyKey, replayed: true };
    }
    if (claim.outcome === 'in_progress') throw new ServiceError(409, 'IDEMPOTENCY_IN_PROGRESS', '相同幂等键的发布正在进行中，请稍候再试');
    if (claim.outcome === 'conflict') throw new ServiceError(409, 'IDEMPOTENCY_CONFLICT', '该幂等键已用于另一组发布参数，请换一个幂等键重试');
    const failKey = () => this.store.failListingPublishIdempotency({ adminId: input.adminId, draftId: draft.id, idempotencyKey }).catch(() => undefined);
    if (draft.status === 'published') {
      await failKey();
      throw new ServiceError(409, 'DRAFT_ALREADY_PUBLISHED', '该草稿已发布', { itemId: draft.externalProductRef, itemUrl: draft.externalProductRef ? `https://www.goofish.com/item?id=${encodeURIComponent(draft.externalProductRef)}` : undefined, productId: draft.publishProductId });
    }
    const claimed = await this.store.claimListingDraftForPublish(input.adminId, input.draftId, draft.generationVersion);
    if (!claimed) {
      await failKey();
      const latest = await this.requireDraft(input.adminId, input.draftId);
      if (latest.generationVersion !== draft.generationVersion) throw new ServiceError(409, 'DRAFT_VERSION_CONFLICT', '草稿已变化，请重新核对后再发布');
      if (latest.status === 'publish_unknown') throw new ServiceError(409, 'PUBLISH_OUTCOME_UNKNOWN', '上次发布结果待核对，请先在闲鱼查看在售商品');
      if (['draft', 'ready', 'publishing'].includes(latest.status)) throw new ServiceError(409, 'DRAFT_PUBLISHING', '本账号有发布或生图操作正在进行，请稍候再试');
      throw new ServiceError(409, 'DRAFT_NOT_READY', `当前状态（${draft.status}）的草稿不能发布`);
    }
    const revert = async (errorCode: string, errorMessage: string) => {
      await this.update({ adminId: input.adminId, draftId: draft.id, expectedStatus: 'publishing', patch: { status: 'draft', errorCode, errorMessage } });
    };
    let published: { product: { id: string }; itemId: string; itemUrl: string };
    let publishImages: Array<{ filename: string; contentType: string; data: Buffer }> = [];
    let publishAttempted = false;
    try {
      const images = await this.store.listListingDraftImages(input.adminId, draft.id);
      const selected = input.imageIds ? images.filter((image) => input.imageIds!.includes(image.id)) : images;
      if (input.imageIds && selected.length !== input.imageIds.length) throw new ServiceError(404, 'NOT_FOUND', 'listing draft image not found');
      // D-12 hard block: a reference image can never enter a publish request.
      if (selected.some((image) => image.source === 'reference')) throw new ServiceError(409, 'REFERENCE_IMAGE_BLOCKED', '参考图禁止上架：只能发布自有图或 AI 生成图');
      const publishable = selected.filter((image) => image.source === 'own' || image.source === 'ai')
        .sort((left, right) => Number(right.isCover) - Number(left.isCover) || left.sortOrder - right.sortOrder);
      if (publishable.length < 1 || publishable.length > AUTO_LISTING_MAX_IMAGES) throw new ServiceError(422, 'VALIDATION_FAILED', '发布至少需要 1 张自有图或 AI 生成图（最多 9 张）');
      if (!draft.title?.trim() || !draft.description?.trim() || !draft.priceMinor || draft.priceMinor <= 0) throw new ServiceError(422, 'VALIDATION_FAILED', '草稿标题、描述与价格不完整，无法发布');
      // D-15: daily cap 10/account/day (UTC day).
      const dayStart = new Date(this.now());
      dayStart.setUTCHours(0, 0, 0, 0);
      const publishedToday = await this.store.countListingDraftsPublishedSince(input.adminId, draft.accountId, dayStart.toISOString());
      if (publishedToday >= AUTO_LISTING_DAILY_LIMIT) throw new ServiceError(409, 'DAILY_LIMIT_REACHED', `今日自动上架已达上限 ${AUTO_LISTING_DAILY_LIMIT} 件，请明天再发布`);
      // D-15: publish interval >= 60s/account.
      const lastPublishAt = await this.store.getLastListingPublishAt(input.adminId, draft.accountId);
      if (lastPublishAt) {
        const elapsedMs = this.now() - Date.parse(lastPublishAt);
        if (elapsedMs < AUTO_LISTING_MIN_PUBLISH_INTERVAL_MS) {
          const retryAfterSeconds = Math.ceil((AUTO_LISTING_MIN_PUBLISH_INTERVAL_MS - elapsedMs) / 1000);
          throw new ServiceError(409, 'PUBLISH_TOO_SOON', `发布间隔不足 60 秒，请 ${retryAfterSeconds} 秒后再试`, { retryAfterSeconds });
        }
      }
      // D-15: price deviation +-50% hard block (unless the human confirms).
      const medianMinor = draft.referenceSummary?.medianMinor;
      if (medianMinor !== undefined && priceDeviationRatio(draft.priceMinor, medianMinor) > AUTO_LISTING_PRICE_BLOCK_RATIO && !input.confirmPriceDeviation) {
        throw new ServiceError(409, 'PRICE_DEVIATION_BLOCKED', `定价偏离参考价中位数超过 ±50%（${toMinorYuan(draft.priceMinor)} vs 参考 ${toMinorYuan(medianMinor)}），请确认价格无误后勾选二次确认再发布`, { priceMinor: draft.priceMinor, medianMinor });
      }
      // Load image bytes from object storage (own/ai only — reference rows have no storage key by the migration CHECK).
      publishImages = [];
      for (const image of publishable) {
        const object = await this.objectStorage.getObject(image.storageKey!);
        if (!object) throw new ServiceError(502, 'LISTING_IMAGE_UNAVAILABLE', '草稿图片已丢失，请重新上传');
        publishImages.push({ filename: `auto-listing-${image.sortOrder + 1}`, contentType: image.mimeType ?? 'image/jpeg', data: Buffer.from(object.body) });
      }
      const prompt = draft.prompt;
      // MTOP 429 pause (D-05, 30 min/account) is enforced inside
      // XianyuMtopClient.callApi for the publish API; a paused account
      // fails here with the circuit error and the draft stays editable.
      publishAttempted = true;
      published = await this.publisher.publish({
        adminId: input.adminId,
        accountId: draft.accountId,
        title: draft.title,
        description: draft.description,
        categoryCode: input.categoryCode ?? draft.categoryCode,
        priceMinor: draft.priceMinor,
        originalPriceMinor: draft.originalPriceMinor,
        postageMode: input.postageMode ?? parsePostageMode(prompt.postageMode),
        postageMinor: input.postageMinor ?? prompt.postageMinor,
        location: parseLocationLabel(prompt.location),
        specOverrides: input.specOverrides,
        images: publishImages,
        requestId: input.requestId,
        traceId: input.traceId,
      }, async phase => {
        // An uninstrumented publisher is conservatively treated as dispatched.
        if (phase !== 'dispatch') { publishAttempted = false; return; }
        const current = await this.requireDraft(input.adminId, draft.id);
        if (current.status !== 'publishing' || current.generationVersion !== draft.generationVersion) {
          throw new ServiceError(409, 'DRAFT_VERSION_CONFLICT', '草稿状态已变化，请重新核对');
        }
        publishAttempted = true;
      });
    } catch (error) {
      if (publishAttempted) {
        const message = '发布结果待核对，请在闲鱼查看在售商品并同步商品，切勿重复发布';
        await this.update({ adminId: input.adminId, draftId: draft.id, expectedStatus: 'publishing',
          patch: { status: 'publish_unknown', errorCode: 'PUBLISH_OUTCOME_UNKNOWN', errorMessage: message } });
        throw new ServiceError(409, 'PUBLISH_OUTCOME_UNKNOWN', message);
      }
      await revert(error instanceof ServiceError ? error.code : 'XIANYU_PREPARE_FAILED', error instanceof ServiceError ? error.message : '发布准备失败');
      await failKey();
      throw error;
    }
    // Publish succeeded on Xianyu: record it. This update runs outside the
    // revert above — a published item must never be rolled back to 'draft'.
    const publishedAt = new Date(this.now()).toISOString();
    const updated = await this.update({ adminId: input.adminId, draftId: draft.id, expectedGenerationVersion: draft.generationVersion, patch: { status: 'published', publishProductId: published.product.id, externalProductRef: published.itemId, publishedAt, errorCode: null, errorMessage: null } });
    const result = { draft: updated, productId: published.product.id, itemId: published.itemId, itemUrl: published.itemUrl, priceMinor: draft.priceMinor, imageCount: publishImages.length };
    // Stage 7 review R2: the publish has already succeeded on Xianyu, so
    // the bookkeeping below is best-effort — an audit or idempotency
    // write failure must not report the successful publish as failed.
    // Both failures are logged (short error code only, never product
    // body text) and the success result is still returned, including
    // the first-publish result so the client holds it for replay. If
    // `complete` failed, the key stays in_progress until its lease
    // expires; a later retry then hits DRAFT_ALREADY_PUBLISHED (the
    // draft is already published) instead of replaying — accepted
    // degradation, documented in publish-idempotency.ts.
    try {
      await this.audit({ actorId: input.adminId, action: 'listing.draft.published', targetRef: draft.id, requestId: input.requestId, traceId: input.traceId, accountId: draft.accountId, payload: { productId: published.product.id, itemId: published.itemId, itemUrl: published.itemUrl, priceMinor: draft.priceMinor, imageCount: publishImages.length, generationVersion: draft.generationVersion } });
    } catch (error) {
      console.error(JSON.stringify({ component: 'auto-listing', event: 'publish_audit_failed', draftId: draft.id, error: shortBookkeepingError(error) }));
    }
    try {
      await this.store.completeListingPublishIdempotency({ adminId: input.adminId, draftId: draft.id, idempotencyKey, result: { productId: result.productId, itemId: result.itemId, itemUrl: result.itemUrl, priceMinor: result.priceMinor, imageCount: result.imageCount }, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now: new Date(this.now()).toISOString() });
    } catch (error) {
      console.error(JSON.stringify({ component: 'auto-listing', event: 'publish_idempotency_complete_failed', draftId: draft.id, idempotencyKey, error: shortBookkeepingError(error) }));
    }
    return { ...result, idempotencyKey };
  }

  private async requireDraft(adminId: string, draftId: string, expectedVersion?: number): Promise<ListingDraftRecord> {
    if (!UUID_PATTERN.test(draftId)) throw new ServiceError(404, 'NOT_FOUND', 'listing draft not found');
    const draft = await this.store.getListingDraft(adminId, draftId);
    if (!draft) throw new ServiceError(404, 'NOT_FOUND', 'listing draft not found');
    if (expectedVersion !== undefined && expectedVersion !== draft.generationVersion) {
      throw new ServiceError(409, 'DRAFT_VERSION_CONFLICT', '草稿已变化，请重新核对后再操作');
    }
    return draft;
  }
}

function normalizePrompt(input: ListingDraftGenerateInput): ListingPrompt {
  if (!UUID_PATTERN.test(input.accountId)) throw new ServiceError(422, 'VALIDATION_FAILED', 'accountId is required');
  const promptText = input.promptText.trim();
  if (!promptText) throw new ServiceError(422, 'VALIDATION_FAILED', '商品提示不能为空');
  if (promptText.length > 1000) throw new ServiceError(422, 'VALIDATION_FAILED', '商品提示不能超过 1000 字');
  if (input.imageMode !== 'own' && input.imageMode !== 'ai' && input.imageMode !== 'mixed') throw new ServiceError(422, 'VALIDATION_FAILED', 'imageMode must be own, ai or mixed');
  if (input.images && input.images.length > AUTO_LISTING_MAX_IMAGES) throw new ServiceError(422, 'VALIDATION_FAILED', '自有图最多 9 张');
  if (input.referenceLinks && input.referenceLinks.length > 3) throw new ServiceError(422, 'VALIDATION_FAILED', '参考链接最多 3 条');
  for (const link of input.referenceLinks ?? []) {
    if (!parseGoofishItemId(link)) throw new ServiceError(422, 'VALIDATION_FAILED', `参考链接不是有效的闲鱼商品链接：${link.slice(0, 80)}`);
  }
  if (input.referencePriceMinor !== undefined && (!Number.isSafeInteger(input.referencePriceMinor) || input.referencePriceMinor <= 0)) throw new ServiceError(422, 'VALIDATION_FAILED', '参考价必须是大于 0 的整数分');
  if (input.priceRangeMinMinor !== undefined && (!Number.isSafeInteger(input.priceRangeMinMinor) || input.priceRangeMinMinor <= 0)) throw new ServiceError(422, 'VALIDATION_FAILED', '价格区间下限必须是大于 0 的整数分');
  if (input.priceRangeMaxMinor !== undefined && (!Number.isSafeInteger(input.priceRangeMaxMinor) || input.priceRangeMaxMinor <= 0)) throw new ServiceError(422, 'VALIDATION_FAILED', '价格区间上限必须是大于 0 的整数分');
  if (input.priceRangeMinMinor !== undefined && input.priceRangeMaxMinor !== undefined && input.priceRangeMinMinor > input.priceRangeMaxMinor) throw new ServiceError(422, 'VALIDATION_FAILED', '价格区间下限不能大于上限');
  if (input.stock !== undefined && (!Number.isSafeInteger(input.stock) || input.stock < 1)) throw new ServiceError(422, 'VALIDATION_FAILED', '库存必须是大于 0 的整数');
  if (input.postageMinor !== undefined && (!Number.isSafeInteger(input.postageMinor) || input.postageMinor < 0)) throw new ServiceError(422, 'VALIDATION_FAILED', '邮费必须是大于等于 0 的整数分');
  return {
    promptText,
    ...(input.name?.trim() ? { name: input.name.trim().slice(0, 100) } : {}),
    ...(input.categoryHint?.trim() ? { categoryHint: input.categoryHint.trim().slice(0, 100) } : {}),
    ...(input.condition?.trim() ? { condition: input.condition.trim().slice(0, 50) } : {}),
    ...(input.sellingPoints?.length ? { sellingPoints: input.sellingPoints.map((point) => point.trim()).filter(Boolean).slice(0, 10) } : {}),
    ...(input.priceRangeMinMinor !== undefined ? { priceRangeMinMinor: input.priceRangeMinMinor } : {}),
    ...(input.priceRangeMaxMinor !== undefined ? { priceRangeMaxMinor: input.priceRangeMaxMinor } : {}),
    ...(input.stock !== undefined ? { stock: input.stock } : {}),
    ...(input.postageMode?.trim() ? { postageMode: input.postageMode.trim() } : {}),
    ...(input.postageMinor !== undefined ? { postageMinor: input.postageMinor } : {}),
    ...(input.location?.trim() ? { location: input.location.trim().slice(0, 200) } : {}),
    imageMode: input.imageMode,
    ...(input.referenceLinks?.length ? { referenceLinks: input.referenceLinks } : {}),
    ...(input.referencePriceMinor !== undefined ? { referencePriceMinor: input.referencePriceMinor } : {}),
  };
}

type DraftEdit = Partial<Pick<ListingDraftRecord, 'title' | 'sellingPoints' | 'description' | 'priceMinor' | 'priceReason' | 'categoryCode'>> & { originalPriceMinor?: number | null };

function normalizeDraftPatch(patch: { title?: string; sellingPoints?: string[]; description?: string; priceMinor?: number; originalPriceMinor?: number | null; priceReason?: string; categoryCode?: string }): DraftEdit {
  const out: DraftEdit = {};
  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (!title || title.length > 30) throw new ServiceError(422, 'VALIDATION_FAILED', '标题须在 1–30 字之间');
    out.title = sanitizeListingCopy(title).text;
  }
  if (patch.sellingPoints !== undefined) {
    if (!Array.isArray(patch.sellingPoints) || patch.sellingPoints.length > 10) throw new ServiceError(422, 'VALIDATION_FAILED', '卖点最多 10 条');
    out.sellingPoints = patch.sellingPoints.map((point) => sanitizeListingCopy(String(point).trim()).text).filter(Boolean);
  }
  if (patch.description !== undefined) {
    const description = patch.description.trim();
    if (!description || description.length > 2000) throw new ServiceError(422, 'VALIDATION_FAILED', '描述须在 1–2000 字之间');
    out.description = sanitizeListingCopy(description).text;
  }
  if (patch.priceMinor !== undefined) {
    if (!Number.isSafeInteger(patch.priceMinor) || patch.priceMinor <= 0) throw new ServiceError(422, 'VALIDATION_FAILED', '价格必须是大于 0 的整数分');
    out.priceMinor = patch.priceMinor;
  }
  if (patch.originalPriceMinor !== undefined) {
    if (patch.originalPriceMinor !== null && (!Number.isSafeInteger(patch.originalPriceMinor) || patch.originalPriceMinor < 0)) throw new ServiceError(422, 'VALIDATION_FAILED', '原价必须是大于等于 0 的整数分');
    out.originalPriceMinor = patch.originalPriceMinor;
  }
  if (patch.priceReason !== undefined) out.priceReason = patch.priceReason.trim().slice(0, 500) || undefined;
  if (patch.categoryCode !== undefined) out.categoryCode = patch.categoryCode.trim() || undefined;
  return out;
}

function recomputeWarnings(draft: ListingDraftRecord, patch: DraftEdit): string[] {
  const kept = draft.warnings.filter((warning) => !warning.startsWith('定价偏离参考价'));
  const priceMinor = patch.priceMinor ?? draft.priceMinor;
  kept.push(...priceDeviationWarnings(priceMinor, draft.referenceSummary?.medianMinor));
  return kept;
}

function parsePostageMode(value: string | undefined): 'free' | 'distance' | 'fixed' | 'none' {
  if (value === 'distance' || value === 'fixed' || value === 'none') return value;
  return 'free';
}

function parseLocationLabel(value: string | undefined): { area?: string } | undefined {
  if (!value?.trim()) return undefined;
  return { area: value.trim() };
}

/** Human-readable reason for a failed image attempt (warning text, never a secret). */
function imageFailureMessage(error: unknown): string {
  if (error instanceof ImageGenerationError) return error.message;
  return error instanceof Error ? error.message : '未知错误';
}

/**
 * Stage 7 review R2: short sanitized error code for the post-publish
 * bookkeeping log. Same charset rule as message-retention.ts `shortError`
 * — letters/digits and a few separators only, so no product body text or
 * database detail can leak into the log line.
 */
function shortBookkeepingError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[^A-Za-z0-9_:\-.]/g, '_').slice(0, 120) || 'UNKNOWN';
}

export function mapListingStoreError(error: unknown): Error {
  const code = error instanceof Error ? error.message : String(error);
  if (code === 'ACCOUNT_SCOPE_FORBIDDEN') return new ServiceError(403, 'FORBIDDEN', 'account scope required');
  if (code === 'LISTING_DRAFT_VERSION_CONFLICT') return new ServiceError(409, 'DRAFT_VERSION_CONFLICT', '草稿已被他人或新一轮生成修改，请刷新后重试');
  if (code === 'LISTING_DRAFT_IMAGE_NOT_FOUND') return new ServiceError(404, 'NOT_FOUND', 'listing draft image not found');
  if (code === 'LISTING_DRAFT_NOT_FOUND') return new ServiceError(404, 'NOT_FOUND', 'listing draft not found');
  if (error instanceof ServiceError) return error;
  throw error instanceof Error ? error : new Error(String(error));
}
