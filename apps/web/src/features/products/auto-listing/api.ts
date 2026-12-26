import type { ListingDraftGenerateInput, ListingDraftPatch, ListingDraftPublishInput, ListingDraftPublishResult, ListingDraftVM, ListingDraftsPageVM } from './types';

export interface AutoListingApiTransport {
  get<T>(path: string): Promise<T>;
  post?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  patch?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
}

export interface AutoListingApi {
  generate(input: ListingDraftGenerateInput, options?: { idempotencyKey?: string }): Promise<ListingDraftVM>;
  listDrafts(filters?: { accountId?: string; status?: string; page?: number; pageSize?: number }): Promise<ListingDraftsPageVM>;
  getDraft(draftId: string): Promise<ListingDraftVM>;
  getDraftImage(draftId: string, imageId: string): Promise<{ dataUrl: string; mimeType: string }>;
  updateReference(draftId: string, input: { links: string[]; referencePriceMinor?: number }, options?: { idempotencyKey?: string; expectedGenerationVersion?: number }): Promise<ListingDraftVM>;
  regenerateCopy(draftId: string, options?: { idempotencyKey?: string; expectedGenerationVersion?: number }): Promise<ListingDraftVM>;
  regenerateImage(draftId: string, imageId?: string, options?: { idempotencyKey?: string; expectedGenerationVersion?: number }): Promise<ListingDraftVM>;
  updateDraft(draftId: string, patch: ListingDraftPatch, options: { expectedGenerationVersion: number; idempotencyKey?: string }): Promise<ListingDraftVM>;
  publish(draftId: string, input?: ListingDraftPublishInput, options?: { idempotencyKey?: string }): Promise<ListingDraftPublishResult>;
  archive(draftId: string, options?: { idempotencyKey?: string; expectedGenerationVersion?: number }): Promise<ListingDraftVM>;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T | null;
  message?: string | null;
  error?: { code?: string; message?: string };
}

export interface AutoListingError {
  code: string;
  status?: number;
  retryable: boolean;
  message: string;
  details?: unknown;
}

function idempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function requireTransportMethod<T extends 'post' | 'patch'>(transport: AutoListingApiTransport, method: T): NonNullable<AutoListingApiTransport[T]> {
  const handler = transport[method];
  if (!handler) throw new Error(`AUTO_LISTING_${method.toUpperCase()}_TRANSPORT_UNAVAILABLE`);
  return handler as NonNullable<AutoListingApiTransport[T]>;
}

function unwrapEnvelope<T>(payload: T | ApiEnvelope<T>): T {
  if (payload && typeof payload === 'object' && 'success' in payload && 'data' in payload) {
    const envelope = payload as ApiEnvelope<T>;
    if (!envelope.success || envelope.data === null) throw Object.assign(new Error(envelope.message ?? envelope.error?.code ?? 'AUTO_LISTING_REQUEST_FAILED'), { payload: envelope });
    return envelope.data;
  }
  return payload as T;
}

interface ListingDraftPayload extends Record<string, unknown> {
  id: string;
  accountId: string;
  prompt?: { promptText?: string; imageMode?: 'own' | 'ai' | 'mixed' };
  promptText?: string;
  imageMode?: 'own' | 'ai' | 'mixed';
  images?: Array<Record<string, unknown>>;
}

function toDraftVM(payload: ListingDraftPayload): ListingDraftVM {
  return {
    id: payload.id,
    accountId: payload.accountId,
    promptText: payload.promptText ?? payload.prompt?.promptText ?? '',
    imageMode: payload.imageMode ?? payload.prompt?.imageMode ?? 'own',
    title: typeof payload.title === 'string' ? payload.title : undefined,
    sellingPoints: Array.isArray(payload.sellingPoints) ? payload.sellingPoints.map((point) => String(point)) : undefined,
    description: typeof payload.description === 'string' ? payload.description : undefined,
    priceMinor: typeof payload.priceMinor === 'number' ? payload.priceMinor : undefined,
    originalPriceMinor: typeof payload.originalPriceMinor === 'number' ? payload.originalPriceMinor : undefined,
    priceReason: typeof payload.priceReason === 'string' ? payload.priceReason : undefined,
    categoryCode: typeof payload.categoryCode === 'string' ? payload.categoryCode : undefined,
    referenceSummary: payload.referenceSummary as ListingDraftVM['referenceSummary'],
    warnings: Array.isArray(payload.warnings) ? payload.warnings.map((warning) => String(warning)) : [],
    status: payload.status as ListingDraftVM['status'],
    publishProductId: typeof payload.publishProductId === 'string' ? payload.publishProductId : undefined,
    externalProductRef: typeof payload.externalProductRef === 'string' ? payload.externalProductRef : undefined,
    publishedAt: typeof payload.publishedAt === 'string' ? payload.publishedAt : undefined,
    errorCode: typeof payload.errorCode === 'string' ? payload.errorCode : undefined,
    errorMessage: typeof payload.errorMessage === 'string' ? payload.errorMessage : undefined,
    generationVersion: typeof payload.generationVersion === 'number' ? payload.generationVersion : 1,
    imageGenerationCount: typeof payload.imageGenerationCount === 'number' ? payload.imageGenerationCount : 0,
    createdAt: String(payload.createdAt ?? ''),
    updatedAt: String(payload.updatedAt ?? ''),
    images: (Array.isArray(payload.images) ? payload.images : []).map((image) => ({
      id: String(image.id ?? ''),
      source: (image.source ?? 'own') as ListingDraftVM['images'][number]['source'],
      isCover: Boolean(image.isCover),
      sourceUrl: typeof image.sourceUrl === 'string' ? image.sourceUrl : undefined,
      sourceSeller: typeof image.sourceSeller === 'string' ? image.sourceSeller : undefined,
      checksum: typeof image.checksum === 'string' ? image.checksum : undefined,
      mimeType: typeof image.mimeType === 'string' ? image.mimeType : undefined,
      sortOrder: typeof image.sortOrder === 'number' ? image.sortOrder : 0,
      createdAt: String(image.createdAt ?? ''),
    })),
  };
}

function toPublishResult(payload: Record<string, unknown>): ListingDraftPublishResult {
  const draft = payload.draft as ListingDraftPayload;
  return {
    draft: toDraftVM(draft),
    productId: String(payload.productId ?? ''),
    itemId: String(payload.itemId ?? ''),
    itemUrl: String(payload.itemUrl ?? ''),
    priceMinor: typeof payload.priceMinor === 'number' ? payload.priceMinor : 0,
    imageCount: typeof payload.imageCount === 'number' ? payload.imageCount : 0,
  };
}

/** Maps a transport failure to the wizard's error contract (pure, unit-tested). */
export function toAutoListingError(error: unknown): AutoListingError {
  const status = (error as { status?: number })?.status;
  const payload = (error as { payload?: { error?: { code?: string; message?: string }; message?: string } })?.payload;
  const code = payload?.error?.code ?? (error as { code?: string })?.code ?? (status ? `HTTP_${status}` : 'NETWORK_ERROR');
  const message = payload?.error?.message ?? payload?.message ?? (error instanceof Error ? error.message : '自动上架请求失败');
  const details = (error as { details?: unknown })?.details ?? payload;
  switch (code) {
    case 'MODEL_PROVIDER_NOT_CONFIGURED':
      return { code, status, retryable: false, message: '未配置模型 Provider，请先在设置页配置当前账号的模型后再生成草稿。', details };
    case 'IMAGE_PROVIDER_NOT_CONFIGURED':
      return { code, status, retryable: false, message: '未配置图片模型，请先配置或上传自己的图片（设置 → 图片模型）。', details };
    case 'IMAGE_PROVIDER_AUTH_FAILED':
      return { code, status, retryable: false, message: '图片模型鉴权失败，请检查设置页的图片模型 API Key 是否正确。', details };
    case 'IMAGE_PROVIDER_QUOTA_EXCEEDED':
      return { code, status, retryable: true, message: '图片模型配额不足或请求过于频繁，请稍后再试，或上传自己的图片。', details };
    case 'IMAGE_PROVIDER_TIMEOUT':
      return { code, status, retryable: true, message: '图片模型超时无响应，请重试，或上传自己的图片。', details };
    case 'IMAGE_PROVIDER_EMPTY':
      return { code, status, retryable: true, message: '图片模型未返回图片，请重试，或上传自己的图片。', details };
    case 'IMAGE_PROVIDER_FAILED':
      return { code, status, retryable: true, message: '图片模型调用失败，请重试，或上传自己的图片。', details };
    case 'IMAGE_BUDGET_EXCEEDED':
      return { code, status, retryable: false, message: '单草稿生图已达上限 6 张（含重试），请上传自己的图片或归档后重新生成草稿。', details };
    case 'IMAGE_NOT_REGENERABLE':
      return { code, status, retryable: false, message: '只有 AI 生成图可以重新生成，自有图请重新上传。', details };
    case 'REFERENCE_IMAGE_BLOCKED':
      return { code, status, retryable: false, message: '参考图禁止上架：只能发布自有图或 AI 生成图。', details };
    case 'PRICE_DEVIATION_BLOCKED':
      return { code, status, retryable: false, message: '定价偏离参考价中位数超过 ±50%，请核对价格后勾选二次确认再发布。', details };
    case 'DAILY_LIMIT_REACHED':
      return { code, status, retryable: false, message: '今日自动上架已达上限 10 件，请明天再发布。', details };
    case 'PUBLISH_TOO_SOON':
      return { code, status, retryable: true, message: '发布间隔不足 60 秒，请稍候再试。', details };
    case 'DRAFT_VERSION_CONFLICT':
      return { code, status, retryable: false, message: '草稿已被新一轮生成修改，请刷新后重试。', details };
    case 'DRAFT_ALREADY_PUBLISHED':
      return { code, status, retryable: false, message: '该草稿已发布，请勿重复发布。', details };
    case 'ACCOUNT_REAUTH_REQUIRED':
      return { code, status, retryable: false, message: '闲鱼账号登录态已失效，请在账号管理重新登录后再发布。', details };
    case 'PUBLISH_OUTCOME_UNKNOWN':
      return { code, status, retryable: false, message: '发布结果待核对，请在闲鱼查看在售商品并同步商品，切勿重复发布。', details };
    case 'CATEGORY_REQUIRED':
      return { code, status, retryable: false, message: '闲鱼未能识别商品分类，请先手动选择分类后再发布。', details };
    case 'VALIDATION_FAILED':
      return { code, status, retryable: false, message, details };
    case 'NOT_FOUND':
      return { code, status, retryable: false, message: '草稿不存在或已被删除。', details };
    case 'FORBIDDEN':
      return { code, status, retryable: false, message: '没有该账号的操作权限。', details };
    default:
      return { code, status, retryable: status === undefined || status >= 500, message, details };
  }
}

export function createAutoListingApi(transport: AutoListingApiTransport): AutoListingApi {
  const base = '/api/v1/products/auto-listing';
  return {
    async generate(input, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ListingDraftPayload | ApiEnvelope<ListingDraftPayload>>(`${base}/generate`, input, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('auto-listing-generate') } });
      return toDraftVM(unwrapEnvelope(payload));
    },
    async listDrafts(filters = {}) {
      const params = new URLSearchParams();
      if (filters.accountId) params.set('accountId', filters.accountId);
      if (filters.status) params.set('status', filters.status);
      params.set('page', String(filters.page ?? 1));
      params.set('pageSize', String(filters.pageSize ?? 20));
      const payload = await transport.get<{ items: ListingDraftPayload[]; page: number; pageSize: number; total: number; totalPages: number } | ApiEnvelope<{ items: ListingDraftPayload[]; page: number; pageSize: number; total: number; totalPages: number }>>(`${base}?${params.toString()}`);
      const page = unwrapEnvelope(payload);
      return { ...page, items: page.items.map(toDraftVM) };
    },
    async getDraft(draftId) {
      const payload = await transport.get<ListingDraftPayload | ApiEnvelope<ListingDraftPayload>>(`${base}/${encodeURIComponent(draftId)}`);
      return toDraftVM(unwrapEnvelope(payload));
    },
    async getDraftImage(draftId, imageId) {
      const payload = await transport.get<{ dataUrl: string; mimeType: string } | ApiEnvelope<{ dataUrl: string; mimeType: string }>>(`${base}/${encodeURIComponent(draftId)}/images/${encodeURIComponent(imageId)}`);
      return unwrapEnvelope(payload);
    },
    async updateReference(draftId, input, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ListingDraftPayload | ApiEnvelope<ListingDraftPayload>>(`${base}/${encodeURIComponent(draftId)}/reference-search`, { ...input, expectedGenerationVersion: options.expectedGenerationVersion }, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('auto-listing-reference') } });
      return toDraftVM(unwrapEnvelope(payload));
    },
    async regenerateCopy(draftId, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ListingDraftPayload | ApiEnvelope<ListingDraftPayload>>(`${base}/${encodeURIComponent(draftId)}/regenerate-copy`, { expectedGenerationVersion: options.expectedGenerationVersion }, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('auto-listing-regenerate') } });
      return toDraftVM(unwrapEnvelope(payload));
    },
    async regenerateImage(draftId, imageId, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ListingDraftPayload | ApiEnvelope<ListingDraftPayload>>(`${base}/${encodeURIComponent(draftId)}/regenerate-image`, { imageId, expectedGenerationVersion: options.expectedGenerationVersion }, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('auto-listing-regenerate-image') } });
      return toDraftVM(unwrapEnvelope(payload));
    },
    async updateDraft(draftId, patch, options) {
      const patchRequest = requireTransportMethod(transport, 'patch');
      const payload = await patchRequest<ListingDraftPayload | ApiEnvelope<ListingDraftPayload>>(`${base}/${encodeURIComponent(draftId)}`, { ...patch, expectedGenerationVersion: options.expectedGenerationVersion }, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('auto-listing-update') } });
      return toDraftVM(unwrapEnvelope(payload));
    },
    async publish(draftId, input = {}, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<Record<string, unknown> | ApiEnvelope<Record<string, unknown>>>(`${base}/${encodeURIComponent(draftId)}/publish`, input, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('auto-listing-publish') } });
      return toPublishResult(unwrapEnvelope(payload));
    },
    async archive(draftId, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ListingDraftPayload | ApiEnvelope<ListingDraftPayload>>(`${base}/${encodeURIComponent(draftId)}/archive`, { expectedGenerationVersion: options.expectedGenerationVersion }, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('auto-listing-archive') } });
      return toDraftVM(unwrapEnvelope(payload));
    },
  };
}

/**
 * Offline/mock adapter for tests and for the wizard preview without a live
 * API: generate -> draft (fixed copy) -> publish returns a fake item URL.
 * It never touches Xianyu.
 */
export function createMockAutoListingApi(seed: ListingDraftVM[] = []): AutoListingApi {
  const drafts = new Map<string, ListingDraftVM>(seed.map((draft) => [draft.id, structuredClone(draft)]));
  let counter = 0;
  const now = () => new Date().toISOString();
  return {
    async generate(input) {
      counter += 1;
      const draft: ListingDraftVM = {
        id: `draft-mock-${counter}`,
        accountId: input.accountId,
        promptText: input.promptText,
        imageMode: input.imageMode,
        title: '示例草稿标题',
        sellingPoints: ['9成新', '带原装盒'],
        description: '示例草稿描述。',
        priceMinor: input.referencePriceMinor ?? 150000,
        referenceSummary: input.referenceLinks?.length || input.referencePriceMinor !== undefined
          ? { source: 'manual', links: input.referenceLinks ?? [], itemIds: [], referencePriceMinor: input.referencePriceMinor, medianMinor: input.referencePriceMinor, count: input.referenceLinks?.length ?? 0, capturedAt: now() }
          : undefined,
        warnings: [],
        status: 'draft',
        generationVersion: 1,
        imageGenerationCount: 0,
        createdAt: now(),
        updatedAt: now(),
        images: (input.images ?? []).map((image, index) => ({ id: `img-mock-${counter}-${index}`, source: 'own' as const, isCover: index === 0, mimeType: image.contentType, sortOrder: index, createdAt: now(), dataUrl: image.dataUrl })),
      };
      drafts.set(draft.id, draft);
      return structuredClone(draft);
    },
    async listDrafts(filters = {}) {
      const items = [...drafts.values()].filter((draft) => (!filters.accountId || draft.accountId === filters.accountId) && (!filters.status || draft.status === filters.status));
      return { items, page: 1, pageSize: 20, total: items.length, totalPages: 1 };
    },
    async getDraft(draftId) {
      const draft = drafts.get(draftId);
      if (!draft) throw Object.assign(new Error('草稿不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      return structuredClone(draft);
    },
    async getDraftImage(draftId, imageId) {
      const draft = drafts.get(draftId);
      const image = draft?.images.find((candidate) => candidate.id === imageId);
      if (!image?.dataUrl) throw Object.assign(new Error('图片不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      return { dataUrl: image.dataUrl, mimeType: image.mimeType ?? 'image/jpeg' };
    },
    async updateReference(draftId, input) {
      const draft = drafts.get(draftId);
      if (!draft) throw Object.assign(new Error('草稿不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      draft.referenceSummary = { source: 'manual', links: input.links, itemIds: [], referencePriceMinor: input.referencePriceMinor, medianMinor: input.referencePriceMinor, count: input.links.length, capturedAt: now() };
      draft.updatedAt = now();
      return structuredClone(draft);
    },
    async regenerateCopy(draftId) {
      const draft = drafts.get(draftId);
      if (!draft) throw Object.assign(new Error('草稿不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      draft.status = 'draft';
      draft.generationVersion += 1;
      draft.updatedAt = now();
      return structuredClone(draft);
    },
    async regenerateImage(draftId, imageId) {
      const draft = drafts.get(draftId);
      if (!draft) throw Object.assign(new Error('草稿不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      if (draft.status !== 'draft') throw Object.assign(new Error('只有待确认的草稿可以重新生成图片'), { status: 409, payload: { error: { code: 'DRAFT_NOT_REGENERABLE' } } });
      if (draft.imageGenerationCount >= 6) throw Object.assign(new Error('单草稿生图已达上限 6 张'), { status: 409, payload: { error: { code: 'IMAGE_BUDGET_EXCEEDED' } } });
      draft.imageGenerationCount += 1;
      if (imageId) {
        const image = draft.images.find((candidate) => candidate.id === imageId);
        if (!image) throw Object.assign(new Error('图片不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
        if (image.source !== 'ai') throw Object.assign(new Error('只有 AI 生成图可以重新生成'), { status: 409, payload: { error: { code: 'IMAGE_NOT_REGENERABLE' } } });
        image.checksum = `mock-regenerated-${draft.imageGenerationCount}`;
      } else {
        draft.images.push({ id: `img-mock-regen-${draft.imageGenerationCount}`, source: 'ai', isCover: draft.images.length === 0, mimeType: 'image/png', sortOrder: draft.images.length, createdAt: now(), dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' });
      }
      draft.updatedAt = now();
      return structuredClone(draft);
    },
    async updateDraft(draftId, patch, options) {
      const draft = drafts.get(draftId);
      if (!draft) throw Object.assign(new Error('草稿不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      if (options.expectedGenerationVersion !== draft.generationVersion) throw Object.assign(new Error('草稿已被修改'), { status: 409, payload: { error: { code: 'DRAFT_VERSION_CONFLICT' } } });
      draft.generationVersion++;
      if (patch.originalPriceMinor !== undefined) draft.originalPriceMinor = patch.originalPriceMinor ?? undefined;
      if (patch.imagePatch?.isCover) for (const image of draft.images) image.isCover = image.id === patch.imagePatch.imageId;
      if (patch.title !== undefined) draft.title = patch.title;
      if (patch.description !== undefined) draft.description = patch.description;
      if (patch.priceMinor !== undefined) draft.priceMinor = patch.priceMinor;
      if (patch.sellingPoints !== undefined) draft.sellingPoints = patch.sellingPoints;
      draft.updatedAt = now();
      return structuredClone(draft);
    },
    async publish(draftId, input = {}) {
      const draft = drafts.get(draftId);
      if (!draft) throw Object.assign(new Error('草稿不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      if (draft.status === 'published') throw Object.assign(new Error('该草稿已发布'), { status: 409, payload: { error: { code: 'DRAFT_ALREADY_PUBLISHED' } } });
      if (draft.images.some((image) => image.source === 'reference')) throw Object.assign(new Error('参考图禁止上架'), { status: 409, payload: { error: { code: 'REFERENCE_IMAGE_BLOCKED' } } });
      if (draft.images.filter((image) => image.source !== 'reference').length < 1) throw Object.assign(new Error('发布至少需要 1 张自有图或 AI 生成图'), { status: 422, payload: { error: { code: 'VALIDATION_FAILED' } } });
      draft.status = 'published';
      draft.externalProductRef = `mock-item-${counter}`;
      draft.publishedAt = now();
      draft.updatedAt = now();
      return { draft: structuredClone(draft), productId: `mock-product-${counter}`, itemId: draft.externalProductRef, itemUrl: `https://www.goofish.com/item?id=${draft.externalProductRef}`, priceMinor: draft.priceMinor ?? 0, imageCount: draft.images.length };
    },
    async archive(draftId) {
      const draft = drafts.get(draftId);
      if (!draft) throw Object.assign(new Error('草稿不存在'), { status: 404, payload: { error: { code: 'NOT_FOUND' } } });
      draft.status = 'archived';
      draft.updatedAt = now();
      return structuredClone(draft);
    },
  };
}
