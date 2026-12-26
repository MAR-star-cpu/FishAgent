import type { ProductAssetVM, ProductCouponVM, ProductDraftInput, ProductDraftPatch, ProductFilters, ProductSkuInput, ProductSkuPatch, ProductSkuVM, ProductStatus, ProductSyncResultVM, ProductVM, ProductsPageVM, XianyuItemDetailVM, XianyuItemImageVM, XianyuItemSellerVM } from './types';
import type { ProductPostageMode, ProductPublishSpecOverride, ProductPublishSpecPreview, PublishAttachment } from './product-publish';

export interface ProductsApiTransport {
  get<T>(path: string): Promise<T>;
  post?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  patch?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  delete?<T>(path: string, init?: RequestInit): Promise<T>;
}

export interface ProductsApi {
  list(filters?: ProductFilters): Promise<ProductsPageVM>;
  getDetail(productId: string): Promise<ProductVM>;
  getXianyuDetail(productId: string): Promise<XianyuItemDetailVM>;
  syncXianyuDetail(productId: string): Promise<XianyuItemDetailVM>;
  createDraft(input: ProductDraftInput, options?: { idempotencyKey?: string }): Promise<ProductVM>;
  updateDraft(productId: string, patch: ProductDraftPatch, options: { configVersion: number; idempotencyKey?: string }): Promise<ProductVM>;
  /** Stage 4 (D-08): archive a product (PATCH status='archived'). */
  archiveProduct(productId: string, options: { configVersion: number; idempotencyKey?: string }): Promise<ProductVM>;
  /** Stage 4 (D-08): restore an archived product to the status it had before archiving. */
  restoreArchivedProduct(productId: string, options: { configVersion: number; idempotencyKey?: string }): Promise<ProductVM>;
  /** Stage 4 (D-08): soft-delete a product (local only, nothing is removed from Xianyu). */
  deleteProduct(productId: string, options?: { reason?: string; idempotencyKey?: string }): Promise<ProductVM>;
  /** Stage 4 (D-08): recycle bin — soft-deleted products, newest deleted first. */
  listDeletedProducts(filters?: ProductFilters): Promise<ProductsPageVM>;
  /** Stage 4 (D-08): restore a soft-deleted product from the recycle bin. */
  restoreDeletedProduct(productId: string, options?: { idempotencyKey?: string }): Promise<ProductVM>;
  /** Stage 4 (D-09): SKU management. Publish stays single-SKU. */
  listSkus(productId: string, options?: { includeArchived?: boolean }): Promise<ProductSkuVM[]>;
  createSku(productId: string, input: ProductSkuInput, options?: { idempotencyKey?: string }): Promise<ProductSkuVM>;
  updateSku(productId: string, skuId: string, patch: ProductSkuPatch, options?: { idempotencyKey?: string }): Promise<ProductSkuVM>;
  archiveSku(productId: string, skuId: string, options?: { idempotencyKey?: string }): Promise<ProductSkuVM>;
  updateKnowledgeBase(productId: string, input: { accountId: string; knowledgeBase: string | null; configVersion: number; idempotencyKey?: string }): Promise<ProductVM>;
  setAutoReplyEnabled(productId: string, input: { accountId: string; autoReplyEnabled: boolean; configVersion: number; idempotencyKey?: string }): Promise<ProductVM>;
  generateKnowledgeBaseFromConversations(productId: string, input: { accountId: string; configVersion: number; idempotencyKey?: string }): Promise<ProductKnowledgeBaseActionVM>;
  optimizeKnowledgeBase(productId: string, input: { accountId: string; configVersion: number; idempotencyKey?: string }): Promise<ProductKnowledgeBaseActionVM>;
  publishProduct(input: ProductPublishRequest, options?: { idempotencyKey?: string }): Promise<ProductPublishResultVM>;
  previewProduct(input: ProductPublishPreviewRequest, options?: { idempotencyKey?: string }): Promise<ProductPublishPreviewVM>;
  optimizeDescription(input: { accountId: string; title: string; description: string }, options?: { idempotencyKey?: string }): Promise<{ description: string; provider: string; model: string }>;
  syncFromXianyu(accountId: string, options?: { pageSize?: number; maxPages?: number; idempotencyKey?: string }): Promise<ProductSyncResultVM>;
}

export interface ProductKnowledgeBaseActionVM {
  product: ProductVM;
  conversationCount: number;
  messageCount: number;
  questionCount: number;
  humanReplyCount: number;
  changed: boolean;
  model?: string;
}

export interface ProductPublishRequest {
  accountId: string;
  title: string;
  description: string;
  categoryCode?: string;
  priceMinor: number;
  originalPriceMinor?: number;
  postageMode: ProductPostageMode;
  postageMinor?: number;
  location?: string | ProductPublishLocation;
  attachments: PublishAttachment[];
  specOverrides?: ProductPublishSpecOverride[];
}

export interface ProductPublishLocation {
  area?: string;
  aoiId?: string;
  aoiName?: string;
  addressType?: number;
  cainiaoDivision?: string;
  city?: string;
  divisionId?: string;
  longitude?: number;
  latitude?: number;
  poiId?: string;
  poiName?: string;
  province?: string;
}

export interface ProductPublishPreviewRequest {
  accountId: string;
  title: string;
  description: string;
  attachments: PublishAttachment[];
}

export interface ProductPublishResultVM {
  product: ProductVM;
  itemId: string;
  itemUrl: string;
  category: { catId: string; catName: string; channelCatId: string; tbCatId?: string };
  postageMode: ProductPostageMode;
  imageUrls: string[];
  replay: { source: string; steps: Array<{ api: string; status: string }> };
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T | null;
  message?: string | null;
  error?: { code?: string };
}

interface ProductPayload {
  id: string;
  accountId: string;
  externalProductRef?: string;
  title: string;
  description?: string;
  categoryCode?: string;
  attributesJson?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  defaultReplyTemplate?: string;
  knowledgeBase?: string;
  configVersion?: number;
  priceMinor?: number | null;
  status: ProductStatus;
  deletedAt?: string;
  deletedReason?: string;
  archivedAt?: string;
  archivedFromStatus?: ProductStatus;
  source?: 'local' | 'xianyu';
  lastSyncedAt?: string;
  xianyuUpdatedAt?: string;
  xianyuListRank?: number;
  xianyu_list_rank?: number;
  sourcePayloadDigest?: string;
  autoReplyEnabled?: boolean;
  createdAt?: string;
  updatedAt?: string;
  couponBatches?: ProductCouponVM[];
  skus?: ProductSkuVM[];
  assets?: ProductAssetVM[];
  skuCount?: number;
  assetCount?: number;
}

interface ProductPublishResultPayload {
  product: ProductPayload;
  itemId: string;
  itemUrl: string;
  category: { catId: string; catName: string; channelCatId: string; tbCatId?: string };
  postageMode: ProductPostageMode;
  imageUrls: string[];
  replay: { source: string; steps: Array<{ api: string; status: string }> };
}

interface ProductPublishPreviewPayload {
  /** Stage 4 (D-10): null when the recommendation returned no usable category. */
  category: { catId: string; catName: string; channelCatId: string; tbCatId?: string } | null;
  categoryRequired?: boolean;
  specs: ProductPublishSpecPreview[];
  imageUrls: string[];
  replay: { source: string; steps: Array<{ api: string; status: string }> };
}

export type ProductPublishPreviewVM = ProductPublishPreviewPayload;

interface ProductsPayload {
  items?: ProductPayload[];
  total?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
}

interface ProductKnowledgeBaseActionPayload {
  product: ProductPayload;
  conversationCount?: number;
  messageCount?: number;
  questionCount?: number;
  humanReplyCount?: number;
  changed?: boolean;
  model?: string;
}

interface XianyuItemDetailPayload {
  productId?: string;
  product_id?: string;
  itemId?: string;
  item_id?: string;
  categoryId?: string;
  category_id?: string;
  xianyuUpdatedAt?: string;
  xianyu_updated_at?: string;
  title?: string;
  description?: string;
  desc?: string;
  richTextDescription?: string;
  rich_text_description?: string;
  priceText?: string;
  price_text?: string;
  priceMinor?: number;
  price_minor?: number;
  browseCount?: number;
  browse_count?: number;
  wantCount?: number;
  want_count?: number;
  collectCount?: number;
  collect_count?: number;
  favoriteCount?: number;
  favorite_count?: number;
  interactFavoriteCount?: number;
  interact_favorite_count?: number;
  soldCount?: number;
  sold_count?: number;
  quantity?: number;
  seller?: XianyuItemSellerVM;
  sellerInfo?: XianyuItemSellerVM;
  images?: unknown[];
  imageUrls?: unknown[];
  image_urls?: unknown[];
  detailSyncedAt?: string;
  detail_synced_at?: string;
  sourcePayloadDigest?: string;
  source_payload_digest?: string;
  rawPayload?: Record<string, unknown>;
  raw_payload?: Record<string, unknown>;
  response?: Record<string, unknown>;
  cached?: boolean;
  assetUploadErrors?: unknown[];
  summary?: Record<string, unknown>;
  rawResponse?: Record<string, unknown>;
  assets?: unknown[];
  imageStorage?: unknown[];
  detail?: {
    summary?: Record<string, unknown>;
    rawResponse?: Record<string, unknown>;
    imageUrls?: unknown[];
    syncedAt?: string;
  };
  product?: Record<string, unknown>;
}

function unwrapEnvelope<T>(payload: T | ApiEnvelope<T>): T {
  if (payload && typeof payload === 'object' && 'success' in payload && 'data' in payload) {
    const envelope = payload as ApiEnvelope<T>;
    if (!envelope.success || envelope.data === null) throw new Error(envelope.message ?? envelope.error?.code ?? 'PRODUCT_REQUEST_FAILED');
    return envelope.data;
  }
  return payload as T;
}

function toProductVM(product: ProductPayload): ProductVM {
  const skus = product.skus?.map((sku) => ({ ...sku, productId: sku.productId || product.id }));
  const assets = product.assets?.map((asset) => ({ ...asset, productId: asset.productId || product.id }));
  return {
    id: product.id,
    accountId: product.accountId,
    externalProductRef: product.externalProductRef,
    title: product.title,
    description: product.description,
    categoryCode: product.categoryCode,
    attributesJson: product.attributesJson ?? product.attributes ?? {},
    defaultReplyTemplate: product.defaultReplyTemplate,
    knowledgeBase: product.knowledgeBase,
    configVersion: product.configVersion ?? 1,
    priceMinor: product.priceMinor ?? undefined,
    status: product.status,
    deletedAt: product.deletedAt,
    deletedReason: product.deletedReason,
    archivedAt: product.archivedAt,
    archivedFromStatus: product.archivedFromStatus,
    source: product.source,
    lastSyncedAt: product.lastSyncedAt,
    xianyuUpdatedAt: product.xianyuUpdatedAt,
    xianyuListRank: product.xianyuListRank ?? product.xianyu_list_rank,
    sourcePayloadDigest: product.sourcePayloadDigest,
    autoReplyEnabled: product.autoReplyEnabled !== false,
    createdAt: product.createdAt ?? product.updatedAt ?? new Date(0).toISOString(),
    updatedAt: product.updatedAt ?? new Date(0).toISOString(),
    couponBatches: product.couponBatches ?? [],
    skuCount: product.skuCount ?? skus?.length ?? 0,
    assetCount: product.assetCount ?? assets?.length ?? 0,
    skus,
    assets,
  };
}

function toPage(payload: ProductsPayload): ProductsPageVM {
  const items = (payload.items ?? []).map(toProductVM);
  const page = payload.page ?? 1;
  const pageSize = payload.pageSize ?? 20;
  const total = payload.total ?? items.length;
  return { items, total, page, pageSize, totalPages: payload.totalPages ?? Math.max(1, Math.ceil(total / pageSize)) };
}

function numberValue(...values: unknown[]): number | undefined {
  for (const value of values) {
    const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
    if (Number.isFinite(numeric)) return numeric;
  }
  return undefined;
}

function stringValue(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function recordValue(...values: unknown[]): Record<string, unknown> | undefined {
  for (const value of values) {
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  }
  return undefined;
}

function imageValue(value: unknown, index: number): XianyuItemImageVM | null {
  if (typeof value === 'string' && value.trim()) return { id: `image-${index + 1}`, url: value.trim() };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const metadata = candidate.metadata && typeof candidate.metadata === 'object' && !Array.isArray(candidate.metadata) ? candidate.metadata as Record<string, unknown> : {};
  const url = stringValue(candidate.url, candidate.imageUrl, candidate.image_url, candidate.sourceUrl, candidate.source_url, candidate.objectUrl, candidate.object_url, candidate.publicUrl, candidate.public_url, metadata.url, metadata.publicUrl, metadata.public_url, candidate.src);
  const storageKey = stringValue(candidate.storageKey, candidate.storage_key, candidate.key);
  if (!url && !storageKey) return null;
  return {
    id: stringValue(candidate.id, candidate.imageId, candidate.image_id) ?? `image-${index + 1}`,
    url: url ?? '',
    thumbnailUrl: stringValue(candidate.thumbnailUrl, candidate.thumbnail_url, candidate.thumbUrl, candidate.thumb_url),
    storageKey,
    mimeType: stringValue(candidate.mimeType, candidate.mime_type, candidate.contentType, candidate.content_type),
    width: numberValue(candidate.width, metadata.width),
    height: numberValue(candidate.height, metadata.height),
    alt: stringValue(candidate.alt, candidate.name, metadata.alt),
  };
}

function toXianyuItemDetail(payload: XianyuItemDetailPayload, fallbackProductId: string): XianyuItemDetailVM {
  const product = payload.product && typeof payload.product === 'object' ? payload.product : {};
  const productAttributes = product.attributesJson && typeof product.attributesJson === 'object' && !Array.isArray(product.attributesJson)
    ? product.attributesJson as Record<string, unknown>
    : product.attributes && typeof product.attributes === 'object' && !Array.isArray(product.attributes)
      ? product.attributes as Record<string, unknown>
      : {};
  const persistedXianyu = productAttributes.xianyu && typeof productAttributes.xianyu === 'object' && !Array.isArray(productAttributes.xianyu)
    ? productAttributes.xianyu as Record<string, unknown>
    : {};
  const persistedDetail = persistedXianyu.detail && typeof persistedXianyu.detail === 'object' && !Array.isArray(persistedXianyu.detail)
    ? persistedXianyu.detail as Record<string, unknown>
    : {};
  const nestedSummary = payload.summary ?? payload.detail?.summary ?? {};
  const persistedSummary = recordValue(persistedDetail.summary) ?? {};
  const merged = { ...persistedSummary, ...nestedSummary, ...payload } as XianyuItemDetailPayload;
  const rawImages = Array.isArray(merged.images)
    ? merged.images
    : Array.isArray(merged.imageUrls)
      ? merged.imageUrls
      : Array.isArray(merged.image_urls)
        ? merged.image_urls
        : Array.isArray(payload.detail?.imageUrls)
          ? payload.detail.imageUrls
          : Array.isArray(payload.assets)
            ? payload.assets
            : Array.isArray(persistedXianyu.imageUrls)
              ? persistedXianyu.imageUrls
              : [];
  const images = rawImages.map(imageValue).filter((image): image is XianyuItemImageVM => Boolean(image));
  const seller = merged.seller ?? merged.sellerInfo;
  return {
    productId: stringValue(merged.productId, merged.product_id, product.id) ?? fallbackProductId,
    itemId: stringValue(merged.itemId, merged.item_id, persistedDetail.itemId),
    categoryId: stringValue(merged.categoryId, merged.category_id),
    xianyuUpdatedAt: stringValue(merged.xianyuUpdatedAt, merged.xianyu_updated_at, persistedXianyu.updatedAt),
    title: stringValue(merged.title, product.title),
    description: stringValue(merged.description, merged.desc, product.description),
    richTextDescription: stringValue(merged.richTextDescription, merged.rich_text_description),
    priceText: stringValue(merged.priceText, merged.price_text),
    priceMinor: numberValue(merged.priceMinor, merged.price_minor, product.priceMinor),
    browseCount: numberValue(merged.browseCount, merged.browse_count),
    wantCount: numberValue(merged.wantCount, merged.want_count),
    collectCount: numberValue(merged.collectCount, merged.collect_count),
    favoriteCount: numberValue(merged.favoriteCount, merged.favorite_count),
    interactFavoriteCount: numberValue(merged.interactFavoriteCount, merged.interact_favorite_count),
    soldCount: numberValue(merged.soldCount, merged.sold_count),
    quantity: numberValue(merged.quantity),
    seller,
    images,
    detailSyncedAt: stringValue(merged.detailSyncedAt, merged.detail_synced_at, payload.detail?.syncedAt, persistedDetail.syncedAt),
    sourcePayloadDigest: stringValue(merged.sourcePayloadDigest, merged.source_payload_digest, product.sourcePayloadDigest),
    cached: typeof merged.cached === 'boolean' ? merged.cached : undefined,
    assetUploadErrors: Array.isArray(merged.assetUploadErrors) ? merged.assetUploadErrors.filter((entry): entry is { sourceUrl: string; message: string } => Boolean(entry && typeof entry === 'object' && typeof (entry as { sourceUrl?: unknown }).sourceUrl === 'string' && typeof (entry as { message?: unknown }).message === 'string')) : undefined,
    rawPayload: recordValue(merged.rawPayload, merged.raw_payload, merged.rawResponse, payload.detail?.rawResponse, persistedDetail.rawResponse, merged.response),
  };
}

function queryString(filters: ProductFilters = {}): string {
  const params = new URLSearchParams();
  if (filters.keyword?.trim()) params.set('keyword', filters.keyword.trim());
  if (filters.accountId) params.set('accountId', filters.accountId);
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  if (filters.includeArchived) params.set('includeArchived', 'true');
  const sortBy = filters.sortBy ?? 'xianyuOrder';
  params.set('sortBy', sortBy);
  params.set('sortOrder', filters.sortOrder ?? (sortBy === 'xianyuOrder' ? 'asc' : 'desc'));
  params.set('page', String(filters.page ?? 1));
  params.set('pageSize', String(filters.pageSize ?? 20));
  const value = params.toString();
  return value ? `?${value}` : '';
}

function idempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function requireTransportMethod<T extends 'post' | 'patch' | 'delete'>(transport: ProductsApiTransport, method: T): NonNullable<ProductsApiTransport[T]> {
  const handler = transport[method];
  if (!handler) throw new Error(`PRODUCT_${method.toUpperCase()}_TRANSPORT_UNAVAILABLE`);
  return handler as NonNullable<ProductsApiTransport[T]>;
}

function toProductKnowledgeBaseAction(payload: ProductKnowledgeBaseActionPayload): ProductKnowledgeBaseActionVM {
  return {
    product: toProductVM(payload.product),
    conversationCount: payload.conversationCount ?? 0,
    messageCount: payload.messageCount ?? 0,
    questionCount: payload.questionCount ?? 0,
    humanReplyCount: payload.humanReplyCount ?? 0,
    changed: payload.changed ?? false,
    model: payload.model,
  };
}

export function createProductsApi(transport: ProductsApiTransport): ProductsApi {
  return {
    async list(filters = {}) {
      const payload = await transport.get<ProductsPayload | ApiEnvelope<ProductsPayload>>(`/api/v1/products${queryString(filters)}`);
      return toPage(unwrapEnvelope(payload));
    },
    async getDetail(productId) {
      const payload = await transport.get<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}`);
      return toProductVM(unwrapEnvelope(payload));
    },
    async getXianyuDetail(productId) {
      const payload = await transport.get<XianyuItemDetailPayload | ApiEnvelope<XianyuItemDetailPayload>>(`/api/v1/products/${encodeURIComponent(productId)}/detail`);
      return toXianyuItemDetail(unwrapEnvelope(payload), productId);
    },
    async syncXianyuDetail(productId) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<XianyuItemDetailPayload | ApiEnvelope<XianyuItemDetailPayload>>(`/api/v1/products/${encodeURIComponent(productId)}/detail/refresh`, undefined, { headers: { 'Idempotency-Key': idempotencyKey('product-detail') } });
      return toXianyuItemDetail(unwrapEnvelope(payload), productId);
    },
    async createDraft(input, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const body = {
        accountId: input.accountId,
        title: input.title,
        description: input.description ?? null,
        categoryCode: input.categoryCode ?? null,
        priceMinor: input.priceMinor ?? null,
        ...(input.publishMeta ? { attributesJson: { publish: input.publishMeta } } : {}),
      };
      const payload = await post<ProductPayload | ApiEnvelope<ProductPayload>>('/api/v1/products', body, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-create') } });
      return toProductVM(unwrapEnvelope(payload));
    },
    async updateDraft(productId, patch, options) {
      const patchRequest = requireTransportMethod(transport, 'patch');
      const body = {
        ...patch,
        ...(patch.publishMeta ? { attributesJson: { publish: patch.publishMeta } } : {}),
      };
      delete (body as { publishMeta?: unknown }).publishMeta;
      const payload = await patchRequest<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}`, body, {
        headers: {
          'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-update'),
          'If-Match-Version': String(options.configVersion),
        },
      });
      return toProductVM(unwrapEnvelope(payload));
    },
    async archiveProduct(productId, options) {
      const patchRequest = requireTransportMethod(transport, 'patch');
      const payload = await patchRequest<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}`, { status: 'archived' }, {
        headers: {
          'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-archive'),
          'If-Match-Version': String(options.configVersion),
        },
      });
      return toProductVM(unwrapEnvelope(payload));
    },
    async restoreArchivedProduct(productId, options) {
      // The backend restores to archivedFromStatus when the current status is
      // 'archived'; the client only has to ask for a non-archived status.
      // getDetail is not needed here: the server derives the restore target.
      const patchRequest = requireTransportMethod(transport, 'patch');
      const payload = await patchRequest<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}`, { status: 'draft' }, {
        headers: {
          'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-restore'),
          'If-Match-Version': String(options.configVersion),
        },
      });
      return toProductVM(unwrapEnvelope(payload));
    },
    async deleteProduct(productId, options = {}) {
      const deleteRequest = requireTransportMethod(transport, 'delete');
      const suffix = options.reason?.trim() ? `?reason=${encodeURIComponent(options.reason.trim().slice(0, 200))}` : '';
      const payload = await deleteRequest<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}${suffix}`, {
        headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-delete') },
      });
      return toProductVM(unwrapEnvelope(payload));
    },
    async listDeletedProducts(filters = {}) {
      const payload = await transport.get<ProductsPayload | ApiEnvelope<ProductsPayload>>(`/api/v1/products/deleted${queryString(filters)}`);
      return toPage(unwrapEnvelope(payload));
    },
    async restoreDeletedProduct(productId, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}/restore`, undefined, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-restore-deleted') } });
      return toProductVM(unwrapEnvelope(payload));
    },
    async listSkus(productId, options = {}) {
      const suffix = options.includeArchived ? '?includeArchived=true' : '';
      const payload = await transport.get<ProductSkuVM[] | ApiEnvelope<ProductSkuVM[]>>(`/api/v1/products/${encodeURIComponent(productId)}/skus${suffix}`);
      return unwrapEnvelope(payload);
    },
    async createSku(productId, input, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ProductSkuVM | ApiEnvelope<ProductSkuVM>>(`/api/v1/products/${encodeURIComponent(productId)}/skus`, input, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-sku-create') } });
      return unwrapEnvelope(payload);
    },
    async updateSku(productId, skuId, patch, options = {}) {
      const patchRequest = requireTransportMethod(transport, 'patch');
      const payload = await patchRequest<ProductSkuVM | ApiEnvelope<ProductSkuVM>>(`/api/v1/products/${encodeURIComponent(productId)}/skus/${encodeURIComponent(skuId)}`, patch, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-sku-update') } });
      return unwrapEnvelope(payload);
    },
    async archiveSku(productId, skuId, options = {}) {
      const deleteRequest = requireTransportMethod(transport, 'delete');
      const payload = await deleteRequest<ProductSkuVM | ApiEnvelope<ProductSkuVM>>(`/api/v1/products/${encodeURIComponent(productId)}/skus/${encodeURIComponent(skuId)}`, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-sku-archive') } });
      return unwrapEnvelope(payload);
    },
    async updateKnowledgeBase(productId, input) {
      const patchRequest = requireTransportMethod(transport, 'patch');
      const payload = await patchRequest<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}`, {
        accountId: input.accountId,
        knowledgeBase: input.knowledgeBase,
      }, {
        headers: {
          'Idempotency-Key': input.idempotencyKey ?? idempotencyKey('product-knowledge-base'),
          'If-Match-Version': String(input.configVersion),
        },
      });
      return toProductVM(unwrapEnvelope(payload));
    },
    async setAutoReplyEnabled(productId, input) {
      const patchRequest = requireTransportMethod(transport, 'patch');
      const payload = await patchRequest<ProductPayload | ApiEnvelope<ProductPayload>>(`/api/v1/products/${encodeURIComponent(productId)}`, {
        accountId: input.accountId,
        autoReplyEnabled: input.autoReplyEnabled,
      }, {
        headers: {
          'Idempotency-Key': input.idempotencyKey ?? idempotencyKey('product-auto-reply'),
          'If-Match-Version': String(input.configVersion),
        },
      });
      return toProductVM(unwrapEnvelope(payload));
    },
    async generateKnowledgeBaseFromConversations(productId, input) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ProductKnowledgeBaseActionPayload | ApiEnvelope<ProductKnowledgeBaseActionPayload>>(`/api/v1/products/${encodeURIComponent(productId)}/knowledge-base/generate-from-conversations`, { accountId: input.accountId }, { headers: { 'Idempotency-Key': input.idempotencyKey ?? idempotencyKey('product-knowledge-base-generate'), 'If-Match-Version': String(input.configVersion) } });
      return toProductKnowledgeBaseAction(unwrapEnvelope(payload));
    },
    async optimizeKnowledgeBase(productId, input) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<ProductKnowledgeBaseActionPayload | ApiEnvelope<ProductKnowledgeBaseActionPayload>>(`/api/v1/products/${encodeURIComponent(productId)}/knowledge-base/optimize`, { accountId: input.accountId }, { headers: { 'Idempotency-Key': input.idempotencyKey ?? idempotencyKey('product-knowledge-base-optimize'), 'If-Match-Version': String(input.configVersion) } });
      return toProductKnowledgeBaseAction(unwrapEnvelope(payload));
    },
    async publishProduct(input, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const form = new FormData();
      form.set('accountId', input.accountId);
      form.set('title', input.title);
      form.set('description', input.description);
      form.set('categoryCode', input.categoryCode ?? '');
      form.set('priceMinor', String(input.priceMinor));
      form.set('originalPriceMinor', input.originalPriceMinor === undefined ? '' : String(input.originalPriceMinor));
      form.set('postageMode', input.postageMode);
      form.set('postageMinor', input.postageMinor === undefined ? '' : String(input.postageMinor));
      if (typeof input.location === 'string') {
        if (input.location.trim()) form.set('location', JSON.stringify({ poiName: input.location.trim() }));
      } else if (input.location) {
        form.set('location', JSON.stringify(input.location));
      }
      form.set('specOverrides', input.specOverrides?.length ? JSON.stringify(input.specOverrides) : '');
      for (const attachment of input.attachments) if (attachment.file) form.append('images', attachment.file, attachment.file.name);
      const payload = await post<ProductPublishResultPayload | ApiEnvelope<ProductPublishResultPayload>>('/api/v1/products/publish', form, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-publish') } });
      const result = unwrapEnvelope(payload);
      return { ...result, product: toProductVM(result.product) };
    },
    async previewProduct(input, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const form = new FormData();
      form.set('accountId', input.accountId);
      form.set('title', input.title);
      form.set('description', input.description);
      for (const attachment of input.attachments) if (attachment.file) form.append('images', attachment.file, attachment.file.name);
      const payload = await post<ProductPublishPreviewPayload | ApiEnvelope<ProductPublishPreviewPayload>>('/api/v1/products/publish/preview', form, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-publish-preview') } });
      return unwrapEnvelope(payload);
    },
    async optimizeDescription(input, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<{ description: string; provider: string; model: string } | ApiEnvelope<{ description: string; provider: string; model: string }>>('/api/v1/products/publish/optimize-description', input, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-copy') } });
      return unwrapEnvelope(payload);
    },
    async syncFromXianyu(accountId, options = {}) {
      const post = requireTransportMethod(transport, 'post');
      const payload = await post<{ syncRunId: string; accountId: string; fetchedCount: number; createdCount: number; updatedCount: number; skippedLocalDraftCount: number; hasMore: boolean; nextPageNumber?: number; items: ProductPayload[] } | ApiEnvelope<{ syncRunId: string; accountId: string; fetchedCount: number; createdCount: number; updatedCount: number; skippedLocalDraftCount: number; hasMore: boolean; nextPageNumber?: number; items: ProductPayload[] }>>('/api/v1/products/sync', {
        accountId,
        pageSize: options.pageSize,
        maxPages: options.maxPages,
      }, { headers: { 'Idempotency-Key': options.idempotencyKey ?? idempotencyKey('product-sync') } });
      const result = unwrapEnvelope(payload);
      return { ...result, items: result.items.map(toProductVM) };
    },
  };
}

export function createMockProductsApi(seed: ProductVM[] = [
  { id: 'product-001', accountId: 'account-001', externalProductRef: 'xy-1001', title: 'Python 全栈资料包', description: '课程资料与配套源码。', categoryCode: 'digital', attributesJson: {}, configVersion: 3, priceMinor: 3990, status: 'published', createdAt: '2026-09-18T09:30:00.000Z', updatedAt: '2026-09-20T09:30:00.000Z', xianyuUpdatedAt: '2026-09-20T08:30:00.000Z', couponBatches: [{ id: '1', label: 'Python 全栈资料包' }], knowledgeBase: '用简洁中文回答买家问题。', skuCount: 1, assetCount: 3 },
  { id: 'product-002', accountId: 'account-001', title: 'GitHub 源码下载', categoryCode: 'digital', attributesJson: {}, configVersion: 1, priceMinor: 1990, status: 'draft', createdAt: '2026-09-19T10:20:00.000Z', updatedAt: '2026-09-19T16:20:00.000Z', skuCount: 0, assetCount: 1 },
]): ProductsApi {
  return {
    async list(filters = {}) {
      const keyword = filters.keyword?.trim().toLowerCase();
      const filtered = seed.filter((item) => (!filters.accountId || item.accountId === filters.accountId) && !item.deletedAt && (!filters.status || filters.status === 'all' || item.status === filters.status) && ((!filters.status || filters.status === 'all') && !filters.includeArchived ? item.status !== 'archived' : true) && (!keyword || `${item.title} ${item.externalProductRef ?? ''}`.toLowerCase().includes(keyword)));
      const sortBy = filters.sortBy ?? 'xianyuOrder';
      const sortOrder = (filters.sortOrder ?? (sortBy === 'xianyuOrder' ? 'asc' : 'desc')) === 'desc' ? -1 : 1;
      filtered.sort((left, right) => {
        if (sortBy === 'xianyuOrder') {
          if (left.xianyuListRank === undefined && right.xianyuListRank === undefined) return 0;
          if (left.xianyuListRank === undefined) return 1;
          if (right.xianyuListRank === undefined) return -1;
          return (left.xianyuListRank < right.xianyuListRank ? -1 : left.xianyuListRank > right.xianyuListRank ? 1 : 0) * sortOrder;
        }
        if (sortBy === 'updatedAt') {
          if (!left.xianyuUpdatedAt && !right.xianyuUpdatedAt) return 0;
          if (!left.xianyuUpdatedAt) return 1;
          if (!right.xianyuUpdatedAt) return -1;
          return (left.xianyuUpdatedAt < right.xianyuUpdatedAt ? -1 : left.xianyuUpdatedAt > right.xianyuUpdatedAt ? 1 : 0) * sortOrder;
        }
        const leftValue = left.createdAt;
        const rightValue = right.createdAt;
        return (leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0) * sortOrder;
      });
      const page = filters.page ?? 1;
      const pageSize = filters.pageSize ?? 20;
      const start = (page - 1) * pageSize;
      return { items: filtered.slice(start, start + pageSize), total: filtered.length, page, pageSize, totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)) };
    },
    async getDetail(productId) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      return product;
    },
    async getXianyuDetail(productId) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      return mockXianyuItemDetail(product);
    },
    async syncXianyuDetail(productId) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      return mockXianyuItemDetail(product);
    },
    async createDraft(input) {
      const product: ProductVM = {
        id: `draft-${seed.length + 1}`,
        accountId: input.accountId,
        title: input.title,
        description: input.description,
        categoryCode: input.categoryCode,
        attributesJson: {},
        configVersion: 1,
        priceMinor: input.priceMinor,
        status: 'draft',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        skuCount: 0,
        assetCount: 0,
      };
      seed.push(product);
      return product;
    },
    async updateDraft(productId, patch, options) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      if (product.configVersion !== options.configVersion) {
        const error = new Error('PRODUCT_VERSION_CONFLICT') as Error & { status?: number };
        error.status = 409;
        throw error;
      }
      if (patch.status === 'archived' && product.status === 'archived') {
        const error = new Error('INVALID_PRODUCT_STATUS_TRANSITION') as Error & { status?: number };
        error.status = 422;
        throw error;
      }
      if (patch.status && patch.status !== 'archived' && product.status !== 'archived') {
        const error = new Error('INVALID_PRODUCT_STATUS_TRANSITION') as Error & { status?: number };
        error.status = 422;
        throw error;
      }
      if (patch.status === 'archived') {
        product.archivedFromStatus = product.status;
        product.archivedAt = new Date().toISOString();
      } else if (patch.status && product.status === 'archived') {
        product.status = product.archivedFromStatus ?? patch.status;
        product.archivedAt = undefined;
        product.archivedFromStatus = undefined;
        Object.assign(product, patch, { status: product.status, configVersion: product.configVersion + 1, updatedAt: new Date().toISOString() });
        return product;
      }
      Object.assign(product, patch, { configVersion: product.configVersion + 1, updatedAt: new Date().toISOString() });
      return product;
    },
    async archiveProduct(productId, options) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      if (product.configVersion !== options.configVersion) {
        const error = new Error('PRODUCT_VERSION_CONFLICT') as Error & { status?: number };
        error.status = 409;
        throw error;
      }
      return this.updateDraft(productId, { status: 'archived' }, options);
    },
    async restoreArchivedProduct(productId, options) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      if (product.configVersion !== options.configVersion) {
        const error = new Error('PRODUCT_VERSION_CONFLICT') as Error & { status?: number };
        error.status = 409;
        throw error;
      }
      return this.updateDraft(productId, { status: 'draft' }, options);
    },
    async deleteProduct(productId, options = {}) {
      const product = seed.find((item) => item.id === productId);
      if (!product || product.deletedAt) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { status: 404 });
      product.deletedAt = new Date().toISOString();
      product.deletedReason = options.reason?.trim() || 'user_deleted';
      product.configVersion += 1;
      product.updatedAt = product.deletedAt;
      return product;
    },
    async listDeletedProducts(filters = {}) {
      const keyword = filters.keyword?.trim().toLowerCase();
      const filtered = seed.filter((item) => Boolean(item.deletedAt) && (!filters.accountId || item.accountId === filters.accountId) && (!keyword || `${item.title} ${item.externalProductRef ?? ''}`.toLowerCase().includes(keyword)))
        .sort((left, right) => (right.deletedAt ?? '').localeCompare(left.deletedAt ?? ''));
      const page = filters.page ?? 1;
      const pageSize = filters.pageSize ?? 20;
      const start = (page - 1) * pageSize;
      return { items: filtered.slice(start, start + pageSize), total: filtered.length, page, pageSize, totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)) };
    },
    async restoreDeletedProduct(productId) {
      const product = seed.find((item) => item.id === productId);
      if (!product || !product.deletedAt) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { status: 404 });
      product.deletedAt = undefined;
      product.deletedReason = undefined;
      product.configVersion += 1;
      product.updatedAt = new Date().toISOString();
      return product;
    },
    async listSkus(productId, options = {}) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { status: 404 });
      return [...(product.skus ?? [])].filter((sku) => options.includeArchived || sku.status !== 'archived').sort((left, right) => left.skuCode.localeCompare(right.skuCode));
    },
    async createSku(productId, input) {
      const product = seed.find((item) => item.id === productId);
      if (!product || product.deletedAt) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { status: 404 });
      if ((product.skus ?? []).some((sku) => sku.skuCode === input.skuCode)) throw Object.assign(new Error('CONFLICT'), { status: 409 });
      const sku: ProductSkuVM = { id: `sku-${Date.now()}-${Math.random().toString(16).slice(2)}`, productId, skuCode: input.skuCode, externalSkuRef: input.externalSkuRef, priceMinor: input.priceMinor, specName: input.specName, specValue: input.specValue, stockQuantity: input.stockQuantity ?? undefined, couponBatchId: input.couponBatchId ?? undefined, status: 'active' };
      product.skus = [...(product.skus ?? []), sku];
      product.skuCount = product.skus.filter((item) => item.status !== 'archived').length;
      return sku;
    },
    async updateSku(productId, skuId, patch) {
      const product = seed.find((item) => item.id === productId);
      const sku = product?.skus?.find((item) => item.id === skuId);
      if (!product || !sku) throw Object.assign(new Error('PRODUCT_NOT_FOUND'), { status: 404 });
      if (patch.skuCode && patch.skuCode !== sku.skuCode && (product.skus ?? []).some((item) => item.id !== skuId && item.skuCode === patch.skuCode)) throw Object.assign(new Error('CONFLICT'), { status: 409 });
      Object.assign(sku, {
        ...(patch.skuCode !== undefined ? { skuCode: patch.skuCode } : {}),
        ...(patch.externalSkuRef !== undefined ? { externalSkuRef: patch.externalSkuRef ?? undefined } : {}),
        ...(patch.priceMinor !== undefined ? { priceMinor: patch.priceMinor } : {}),
        ...(patch.specName !== undefined ? { specName: patch.specName ?? undefined } : {}),
        ...(patch.specValue !== undefined ? { specValue: patch.specValue ?? undefined } : {}),
        ...(patch.stockQuantity !== undefined ? { stockQuantity: patch.stockQuantity ?? undefined } : {}),
        ...(patch.couponBatchId !== undefined ? { couponBatchId: patch.couponBatchId ?? undefined } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
      });
      product.skuCount = (product.skus ?? []).filter((item) => item.status !== 'archived').length;
      return sku;
    },
    async archiveSku(productId, skuId) {
      return this.updateSku(productId, skuId, { status: 'archived' });
    },
    async updateKnowledgeBase(productId, input) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      if (product.accountId !== input.accountId) {
        const error = new Error('FORBIDDEN') as Error & { status?: number };
        error.status = 403;
        throw error;
      }
      if (product.configVersion !== input.configVersion) {
        const error = new Error('PRODUCT_VERSION_CONFLICT') as Error & { status?: number };
        error.status = 409;
        throw error;
      }
      product.knowledgeBase = input.knowledgeBase?.trim() || undefined;
      product.configVersion += 1;
      product.updatedAt = new Date().toISOString();
      return product;
    },
    async setAutoReplyEnabled(productId, input) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      if (product.accountId !== input.accountId) {
        const error = new Error('FORBIDDEN') as Error & { status?: number };
        error.status = 403;
        throw error;
      }
      if (product.configVersion !== input.configVersion) {
        const error = new Error('PRODUCT_VERSION_CONFLICT') as Error & { status?: number };
        error.status = 409;
        throw error;
      }
      product.autoReplyEnabled = input.autoReplyEnabled;
      product.configVersion += 1;
      product.updatedAt = new Date().toISOString();
      return { ...product };
    },
    async generateKnowledgeBaseFromConversations(productId) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      const addition = '常见问题：请先确认交付方式与适用范围，再按商品说明完成下单。';
      product.knowledgeBase = product.knowledgeBase?.trim() ? `${product.knowledgeBase.trim()}\n\n${addition}` : addition;
      product.configVersion += 1;
      product.updatedAt = new Date().toISOString();
      return { product, conversationCount: 1, messageCount: 2, questionCount: 1, humanReplyCount: 1, changed: true, model: 'mock' };
    },
    async optimizeKnowledgeBase(productId) {
      const product = seed.find((item) => item.id === productId);
      if (!product) throw new Error('PRODUCT_NOT_FOUND');
      const current = (product.knowledgeBase ?? '').trim();
      const optimized = [...new Set(current.split(/\n+/).map((line) => line.trim()).filter(Boolean))].join('\n');
      const changed = optimized !== current;
      if (changed) {
        product.knowledgeBase = optimized;
        product.configVersion += 1;
        product.updatedAt = new Date().toISOString();
      }
      return { product, conversationCount: 0, messageCount: 0, questionCount: 0, humanReplyCount: 0, changed, model: 'mock' };
    },
    async publishProduct(input) {
      const product: ProductVM = {
        id: `published-${seed.length + 1}`,
        accountId: input.accountId,
        externalProductRef: `mock-item-${seed.length + 1}`,
        title: input.title,
        description: input.description,
        categoryCode: input.categoryCode,
        attributesJson: { publish: { postageMode: input.postageMode, postageMinor: input.postageMinor, imageCount: input.attachments.length } },
        configVersion: 1,
        priceMinor: input.priceMinor,
        status: 'published',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        skuCount: 0,
        assetCount: input.attachments.length,
      };
      seed.push(product);
      const itemId = product.externalProductRef ?? `mock-item-${seed.length}`;
      return { product, itemId, itemUrl: `https://www.goofish.com/item?id=${itemId}`, category: { catId: input.categoryCode ?? 'mock', catName: input.categoryCode ?? 'Mock', channelCatId: 'mock' }, postageMode: input.postageMode, imageUrls: input.attachments.map((attachment) => attachment.url), replay: { source: 'mock', steps: [] } };
    },
    async previewProduct(input) {
      const category = input.title.includes('耳机') || input.description.includes('蓝牙')
        ? { catId: 'mock-audio', catName: '数码 › 耳机 / 音箱', channelCatId: 'mock-audio' }
        : { catId: 'mock-digital', catName: '电子资料', channelCatId: 'mock-digital' };
      return {
        category,
        specs: [{ propertyId: '-10000', propertyName: '分类', selected: { text: category.catName, ...category }, options: [{ text: category.catName, ...category }] }],
        imageUrls: input.attachments.map((attachment) => attachment.url),
        replay: { source: 'mock', steps: [] },
      };
    },
    async optimizeDescription(input) {
      return { description: input.description.trim() ? `${input.description.trim()}\n\n成色与发货信息已保留，请以实物为准。` : '请补充商品卖点、成色、适用场景和发货说明。', provider: 'mock', model: 'mock' };
    },
    async syncFromXianyu(accountId) {
      const items = seed.filter((item) => item.accountId === accountId);
      return { syncRunId: `mock-sync-${Date.now()}`, accountId, fetchedCount: items.length, createdCount: 0, updatedCount: items.length, skippedLocalDraftCount: 0, skippedDeletedCount: 0, hasMore: false, items };
    },
  };
}

export { toProductVM, unwrapEnvelope };

function mockXianyuItemDetail(product: ProductVM): XianyuItemDetailVM {
  const xianyu = product.attributesJson?.xianyu;
  const imageUrls = xianyu && typeof xianyu === 'object' && !Array.isArray(xianyu) && Array.isArray((xianyu as Record<string, unknown>).imageUrls)
    ? ((xianyu as Record<string, unknown>).imageUrls as unknown[])
    : [];
  return {
    productId: product.id,
    itemId: product.externalProductRef,
    title: product.title,
    description: product.description,
    priceMinor: product.priceMinor,
    images: imageUrls.map(imageValue).filter((image): image is XianyuItemImageVM => Boolean(image)),
    detailSyncedAt: product.lastSyncedAt,
    sourcePayloadDigest: product.sourcePayloadDigest,
  };
}
