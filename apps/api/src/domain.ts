import type { OutcomeReviewPolicy } from './auto-reply-outcome-review.js';
import type { PreSendReviewPolicyInput } from './auto-reply-pre-send-review.js';
import type { AccountProxyCheckStatus, AccountProxyMode, AccountProxyProtocol, AccountProxyRecord } from './account-proxy-policy.js';

export interface UpsertAccountProxyInput {
  adminId: string;
  accountId: string;
  mode: AccountProxyMode;
  protocol?: AccountProxyProtocol;
  host?: string;
  port?: number;
  username?: string;
  passwordCiphertext?: string;
  passwordFingerprint?: string;
  exitNodeIp?: string;
  exitNodeName?: string;
  failClosed: boolean;
  expectedConfigVersion?: number;
}

export interface RecordAccountProxyCheckInput {
  adminId: string;
  accountId: string;
  status: AccountProxyCheckStatus;
  exitIp?: string;
  latencyMs?: number;
  checkedAt: string;
  errorCode?: string;
  errorMessage?: string;
}

export type AdminStatus = 'active' | 'disabled';
export type AccountStatus = 'pending' | 'connected' | 'degraded' | 'disconnected' | 'expired' | 'verification_required' | 'disabled';
export type ScopeStatus = 'active' | 'revoked' | 'expired';
export type LoginSessionStatus = 'created' | 'waiting' | 'scanned' | 'succeeded' | 'expired' | 'failed' | 'cancelled' | 'verification_required';
export type CredentialStatus = 'active' | 'expired' | 'revoked';
export type ProductStatus = 'draft' | 'ready' | 'publishing' | 'published' | 'failed' | 'archived';
export type ProductSkuStatus = 'active' | 'archived';
export type ProductAssetStatus = 'active' | 'archived' | 'failed';
export type ProductSource = 'local' | 'xianyu';
export type CouponBatchStatus = 'draft' | 'active' | 'paused' | 'closed' | 'voided';
export type CouponItemStatus = 'available' | 'reserved' | 'consumed';
export type CouponBindingStatus = 'active' | 'inactive';
export type CouponReservationPurpose = 'delivery' | 'gift';
export type CouponReservationStatus = 'reserved' | 'committed' | 'released' | 'expired' | 'quarantined';
export type ConversationHandlingMode = 'ai' | 'human';
export type ConversationTradeRole = 'seller' | 'buyer' | 'unknown';
export type ConversationTradeRoleSource = 'item_detail' | 'own_product' | 'sold_order' | 'im_payload' | 'local_seed' | 'conflict' | 'unresolved';
export type MessageDirection = 'inbound' | 'outbound';
export type MessageSenderRole = 'buyer' | 'agent' | 'system';
export type MessageBodyType = 'text' | 'image' | 'system';
export type MessageStatus = 'created';
export type MessageReadStatus = 0 | 2;
export type MessageRedactionState = 'visible' | 'redacted';
export type ConversationDeletedReason = 'user_deleted' | 'remote_missing' | 'recalled' | 'retention';
export type ConversationEventType = 'chat.message.created' | 'chat.message.updated' | 'chat.message.deleted' | 'chat.conversation.updated' | 'chat.conversation.deleted' | 'chat.conversation.restored' | 'chat.connection.changed';
export type InboundInboxStatus = 'pending' | 'processing' | 'succeeded' | 'retryable' | 'dead_lettered';

export interface CouponApiConfig {
  url: string;
  method: 'GET' | 'POST';
  timeout?: number;
  headers?: string;
  params?: string;
  responseField?: string;
}

export interface CouponBatchMetadata {
  description?: string;
  delaySeconds?: number;
  useNoLogisticsForm?: boolean;
  dockable?: boolean;
  price?: string;
  feePayer?: 'distributor' | 'dealer';
  minPrice?: string;
  dockVisibility?: 'public' | 'dealer_only';
  multiSpec?: boolean;
  specName?: string;
  specValue?: string;
  textContent?: string;
  dataContent?: string;
  apiConfig?: CouponApiConfig;
  imageUrls?: string[];
}

export type CouponAssetStatus = 'active' | 'archived';

export interface CouponAssetRecord {
  id: string;
  batchId: string;
  storageKey: string;
  mimeType: string;
  checksum?: string;
  caption?: string;
  status: CouponAssetStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ProductSkuRecord {
  id: string;
  productId: string;
  skuCode: string;
  externalSkuRef?: string;
  priceMinor: number;
  /** Stage 4 (D-09): human-facing spec name/value, e.g. 规格名“颜色”/值“黑色”. */
  specName?: string;
  specValue?: string;
  /** Stage 4 (D-09): local stock count. Null means “not tracked”. Never sent to publish. */
  stockQuantity?: number;
  /** Stage 4 (D-09): coupon batch bound to this SKU for auto-delivery lookup. */
  couponBatchId?: string;
  status: ProductSkuStatus;
}

export interface ProductAssetRecord {
  id: string;
  productId: string;
  storageKey: string;
  mimeType: string;
  checksum?: string;
  sourceUrl?: string;
  metadata?: Record<string, unknown>;
  status: ProductAssetStatus;
}

export interface XianyuItemDetailAssetInput {
  storageKey: string;
  mimeType: string;
  checksum?: string;
  sourceUrl?: string;
  metadata?: Record<string, unknown>;
  status?: ProductAssetStatus;
}

export interface XianyuItemDetailPersistenceInput {
  adminId: string;
  productId: string;
  itemId: string;
  summary: Record<string, unknown>;
  rawResponse: Record<string, unknown>;
  imageUrls: string[];
  assetUploadErrors?: Array<{ sourceUrl: string; message: string }>;
  syncedAt: string;
  sourcePayloadDigest: string;
  assets: XianyuItemDetailAssetInput[];
}

export interface ProductCouponBatchSummary {
  id: string;
  label?: string;
}

export interface ProductRecord {
  id: string;
  accountId: string;
  externalProductRef?: string;
  title: string;
  description?: string;
  categoryCode?: string;
  attributes: Record<string, unknown>;
  defaultReplyTemplate?: string;
  knowledgeBase?: string;
  configVersion: number;
  priceMinor?: number;
  status: ProductStatus;
  /** Stage 4 (D-08): soft-delete marker. Deleted products are hidden from list/get/sync and restorable. */
  deletedAt?: string;
  deletedReason?: string;
  /** Stage 4 (D-08): archive marker + the status the product had before archiving (restore target). */
  archivedAt?: string;
  archivedFromStatus?: ProductStatus;
  source: ProductSource;
  lastSyncedAt?: string;
  xianyuUpdatedAt?: string;
  xianyuListRank?: number;
  sourcePayloadDigest?: string;
  /** False keeps buyer messages for this product out of the auto-reply queue. Omitted means enabled. */
  autoReplyEnabled?: boolean;
  /** Server time recorded when this product's switch last transitioned to enabled. Clients cannot choose it. */
  autoReplyEnabledAt?: string;
  createdAt: string;
  updatedAt: string;
  skuCount?: number;
  assetCount?: number;
  couponBatches?: ProductCouponBatchSummary[];
  skus?: ProductSkuRecord[];
  assets?: ProductAssetRecord[];
}

/** Stage 5 M1 (AUTO_LISTING_DESIGN §5): one generation = one draft row. */
export type ListingDraftStatus = 'generating' | 'draft' | 'ready' | 'publishing' | 'publish_unknown' | 'published' | 'failed' | 'archived';
export type ListingDraftImageSource = 'own' | 'ai' | 'reference';

export interface ListingPrompt {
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
  /** D-13 downgrade: manual reference links + manual reference price (no live search). */
  referenceLinks?: string[];
  referencePriceMinor?: number;
}

export interface ListingReferenceSummary {
  /** 'manual' in M1 (D-13); a live provider would add its own source label here. */
  source: 'manual';
  links: string[];
  itemIds: string[];
  referencePriceMinor?: number;
  medianMinor?: number;
  count: number;
  capturedAt: string;
}

export interface ListingDraftRecord {
  id: string;
  adminId: string;
  accountId: string;
  prompt: ListingPrompt;
  title?: string;
  sellingPoints?: string[];
  description?: string;
  priceMinor?: number;
  originalPriceMinor?: number;
  priceReason?: string;
  categoryCode?: string;
  referenceSummary?: ListingReferenceSummary;
  warnings: string[];
  status: ListingDraftStatus;
  publishProductId?: string;
  externalProductRef?: string;
  publishedAt?: string;
  errorCode?: string;
  errorMessage?: string;
  generationVersion: number;
  /** Stage 6 M2: every image-generation attempt (initial + regenerate), successful or not. Cap is 6/draft (AUTO_LISTING_DESIGN §7.2, "含重试"). */
  imageGenerationCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListingDraftUpdate {
  adminId: string;
  draftId: string;
  expectedGenerationVersion?: number;
  expectedStatus?: ListingDraftStatus;
  expectedImageGenerationCount?: number;
  /** Only reserve an idle or expired image-generation lease. */
  imageLeaseBefore?: string;
  imagePatch?: { imageId: string } & Partial<Pick<ListingDraftImageRecord, 'isCover' | 'sortOrder' | 'storageKey' | 'generationPrompt' | 'checksum' | 'mimeType'>>;
  appendImage?: Omit<ListingDraftImageRecord, 'draftId' | 'createdAt' | 'id'>;
  patch: Partial<Pick<ListingDraftRecord, 'title' | 'sellingPoints' | 'description' | 'priceMinor' | 'priceReason' | 'categoryCode' | 'referenceSummary' | 'warnings' | 'status' | 'publishProductId' | 'externalProductRef' | 'generationVersion' | 'imageGenerationCount'>> & {
    originalPriceMinor?: number | null;
    publishedAt?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    claimedAt?: string | null;
  };
}

export interface ListingDraftImageRecord {
  id: string;
  draftId: string;
  storageKey?: string;
  source: ListingDraftImageSource;
  isCover: boolean;
  sourceUrl?: string;
  sourceSeller?: string;
  generationPrompt?: string;
  checksum?: string;
  mimeType?: string;
  sortOrder: number;
  createdAt: string;
}

export interface ListingDraftListQuery {
  accountId?: string;
  status?: ListingDraftStatus;
  page?: number;
  pageSize?: number;
}

/** Stage 7 N-1: one row of products.listing_publish_idempotency (migration 088). */
export type PublishIdempotencyStatus = 'in_progress' | 'completed' | 'failed';

export interface PublishIdempotencyResult {
  productId: string;
  itemId: string;
  itemUrl: string;
  priceMinor: number;
  imageCount: number;
}

export interface PublishIdempotencyRecord {
  id: string;
  adminId: string;
  draftId: string;
  idempotencyKey: string;
  requestFingerprint: string;
  status: PublishIdempotencyStatus;
  result?: PublishIdempotencyResult;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export type ClaimPublishIdempotencyOutcome = 'claimed' | 'replay' | 'in_progress' | 'conflict';

export interface ClaimPublishIdempotencyResult {
  outcome: ClaimPublishIdempotencyOutcome;
  record: PublishIdempotencyRecord;
}

/**
 * Stage 7 D-18: one row of messages.message_archives (migration 089).
 * `payload` is the full MessageRecord as archived (JSON), so a restore can
 * re-insert the message with its original id; `deletedAt`/`deletedReason`
 * are copied from the message (soft-deleted messages follow the same
 * 180-day rule — the archive, not a separate path, is where their deletion
 * state survives). `restoredAt` is set when the message is restored.
 */
export interface MessageArchiveRecord {
  id: string;
  messageId: string;
  accountId: string;
  conversationId: string;
  externalMessageRef?: string;
  storageKey: string;
  payload: MessageRecord & { externalMessageRefAliases?: string[] };
  deletedAt?: string;
  deletedReason?: ConversationDeletedReason;
  archivedAt: string;
  createdAt: string;
  restoredAt?: string;
}

export interface ListingDraftListResult {
  items: ListingDraftRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface XianyuProductItem {  externalProductRef: string;
  /** All stable item id candidates seen in the list card. */
  externalProductRefs?: string[];
  title: string;
  description?: string;
  categoryCode?: string;
  priceMinor?: number;
  externalStatus?: string;
  xianyuUpdatedAt?: string;
  xianyuListRank?: number;
  detailUrl?: string;
  imageUrls: string[];
  attributes: Record<string, unknown>;
  sourcePayloadDigest: string;
}

export interface ProductSyncPageResult {
  items: XianyuProductItem[];
  pageNumber: number;
  pageSize: number;
  totalCount?: number;
  totalPages?: number;
  hasMore: boolean;
}

export interface ProductSyncResult {
  syncRunId: string;
  accountId: string;
  pageNumber: number;
  pageSize: number;
  pagesFetched: number;
  fetchedCount: number;
  createdCount: number;
  updatedCount: number;
  skippedLocalDraftCount: number;
  /** Stage 4 (D-08): Xianyu items whose local product is soft-deleted are never resurrected by sync. */
  skippedDeletedCount: number;
  items: ProductRecord[];
  hasMore: boolean;
  nextPageNumber?: number;
}

export interface ProductAutoReplyGate {
  enabled: boolean;
  enabledAt?: string;
}

export interface ProductUpsertResult {
  action: 'created' | 'updated' | 'skipped_local_draft' | 'skipped_deleted';
  product: ProductRecord;
}

export interface ProductListQuery {
  keyword?: string;
  accountId?: string;
  status?: ProductStatus;
  /** Stage 4 (D-08): archived products are hidden from the default list; pass
   * status='archived' or includeArchived=true to see them. */
  includeArchived?: boolean;
  sortBy?: 'createdAt' | 'updatedAt' | 'xianyuOrder' | 'title' | 'priceMinor';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ProductListResult {
  items: ProductRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/**
 * Minimal product context exposed to the auto-reply model.
 * Deliberately omits raw attributes, SKUs/assets, sync metadata and timestamps,
 * while retaining public engagement metrics that buyers may ask about.
 */
export interface AutoReplyProductContext {
  id: string;
  externalProductRef?: string;
  title: string;
  description?: string;
  browseCount?: number;
  wantCount?: number;
  collectCount?: number;
  defaultReplyTemplate?: string;
  knowledgeBase?: string;
  priceMinor?: number;
  status: ProductStatus;
}

export interface AutoReplyProductListQuery {
  accountId: string;
  productId?: string;
  keyword?: string;
  /** Core terms selected by the Agent after an exact phrase returns no rows. */
  keywords?: string[];
  limit?: number;
}

export interface AutoReplyProductLookup {
  accountId: string;
  productId?: string;
  externalProductRef?: string;
  title?: string;
}

export interface AutoReplyProductListResult {
  items: AutoReplyProductContext[];
  total: number;
  searchMode?: 'catalog' | 'exact_phrase' | 'core_terms';
}

export type AutomationRuleType = 'paid_auto_delivery' | 'unpaid_auto_reprice' | 'review_gift' | 'review_reminder';

export interface PaidAutoDeliveryRule {
  enabled: boolean;
  couponBatchIds: string[];
  autoConfirm: boolean;
  maxAttempts: number;
  retryBackoffSeconds: number;
}

export interface UnpaidAutoRepriceRule {
  enabled: boolean;
  mode: 'fixed';
  targetPriceMinor: number;
  message?: string;
  maxAttempts: number;
  retryBackoffSeconds: number;
}

export interface ReviewGiftRule {
  enabled: boolean;
  couponBatchIds: string[];
  maxAttempts: number;
  retryBackoffSeconds: number;
}

export interface ReviewReminderRule {
  enabled: boolean;
  firstDelayMinutes: number;
  repeatIntervalMinutes: number;
  maxReminders: number;
  message: string;
}

export interface ProductAutomationConfig {
  paidAutoDelivery: PaidAutoDeliveryRule;
  unpaidAutoReprice: UnpaidAutoRepriceRule;
  reviewGift: ReviewGiftRule;
  reviewReminder: ReviewReminderRule;
}

export interface ProductAutomationConfigRecord {
  id: string;
  productId: string;
  accountId: string;
  configVersion: number;
  config: ProductAutomationConfig;
  configDigest: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductAutomationBatchResult {
  items: ProductAutomationConfigRecord[];
  updatedProductIds: string[];
}

export type PaymentStatus = 'unpaid' | 'paid' | 'closed' | 'unknown';
export type OrderStatus = 'open' | 'cancelling' | 'cancelled' | 'completed' | 'closed' | 'failed';
export type DeliveryStatus = 'pending' | 'reserving' | 'delivered' | 'partially_delivered' | 'failed' | 'cancelled';
export type AfterSalesStatus = 'none' | 'requested' | 'refunding' | 'refunded' | 'rejected' | 'closed';
export type OrderDeliveryType = 'manual' | 'no_logistics' | 'coupon_only' | 'mixed';
export type OrderSource = 'local' | 'xianyu';
export type DeliveryRecordStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'cancelled';

export interface OrderRecord {
  id: string;
  orderNo: string;
  accountId: string;
  accountName?: string;
  buyerId: string;
  buyerName: string;
  buyerNickname?: string;
  buyerAvatarUrl?: string;
  itemId: string;
  itemTitle: string;
  skuSpec?: string;
  itemImageUrl?: string;
  amountMinor: number;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  deliveryStatus: DeliveryStatus;
  afterSalesStatus: AfterSalesStatus;
  deliveryType: OrderDeliveryType;
  createdAt: string;
  updatedAt: string;
  deliveryFailReason?: string;
  conversationId?: string;
  productId?: string;
  configVersion: number;
  source: OrderSource;
  sourcePayloadDigest?: string;
  reviewedAt?: string;
  reminderCount?: number;
  lastReminderAt?: string;
}

export interface PaymentEventJob {
  id: string;
  adminId: string;
  accountId: string;
  eventRef: string;
  orderNo?: string;
  buyerRef: string;
  itemRef?: string;
  conversationRef: string;
  status: 'resolve_pending' | 'pending' | 'running' | 'completed' | 'manual_review';
  attemptCount: number;
  receivedAt: string;
  observedAt?: string;
  nextAttemptAt: string;
  dueAt?: string;
  ownerToken?: string;
  lastError?: string;
}

export interface DeliveryRecord {
  id: string;
  orderId: string;
  orderNo: string;
  accountId: string;
  deliveryType: OrderDeliveryType;
  status: DeliveryRecordStatus;
  idempotencyScope: string;
  idempotencyKey: string;
  attempt: number;
  couponItemId?: string;
  trackingRef?: string;
  deliveredAt?: string;
  failureCode?: string;
  failureMessage?: string;
  externalOutcome?: ExternalOutcome;
  externalRef?: string;
  createdAt: string;
  updatedAt: string;
}

export type AutomationExecutionLedgerStatus = 'running' | 'completed';

export interface AutomationExecutionLedgerRecord {
  executionKey: string;
  fingerprint: string;
  status: AutomationExecutionLedgerStatus;
  result?: unknown;
  retryable: boolean;
  ownerToken?: string;
  leaseUntil?: string;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface XianyuOrderItem {
  orderNo: string;
  buyerId: string;
  buyerName: string;
  buyerNickname?: string;
  buyerAvatarUrl?: string;
  itemId: string;
  itemTitle: string;
  skuSpec?: string;
  itemImageUrl?: string;
  amountMinor: number;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  deliveryStatus: DeliveryStatus;
  afterSalesStatus: AfterSalesStatus;
  deliveryType: OrderDeliveryType;
  createdAt: string;
  createdAtReliable?: boolean;
  updatedAt?: string;
  deliveryFailReason?: string;
  conversationId?: string;
  productId?: string;
  sourcePayloadDigest: string;
  reviewedAt?: string;
}

export interface OrderListQuery {
  accountId?: string;
  keyword?: string;
  paymentStatus?: PaymentStatus;
  orderStatus?: OrderStatus;
  deliveryStatus?: DeliveryStatus;
  afterSalesStatus?: AfterSalesStatus;
  sortBy?: 'createdAt' | 'amountMinor';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface OrderListResult {
  items: OrderRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Minimal order context exposed to the auto-reply model. */
export interface AutoReplyOrderContext {
  orderNo: string;
  itemId: string;
  itemTitle: string;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  deliveryStatus: DeliveryStatus;
  afterSalesStatus: AfterSalesStatus;
}

export interface AutoReplyOrderListQuery {
  accountId: string;
  buyerId?: string;
  conversationId?: string;
  limit?: number;
}

export interface AutoReplyOrderListResult {
  items: AutoReplyOrderContext[];
  total: number;
}

export interface OrderUpsertResult {
  action: 'created' | 'updated';
  order: OrderRecord;
}

export interface CouponItemRecord {
  id: string;
  batchId: string;
  /** Internal plaintext representation for the memory store; never included in list/detail view models. */
  content: string;
  status: CouponItemStatus;
  reservedUntil?: string;
  consumedAt?: string;
  /** Reservation that consumed this item (commit=consume ledger, stage 3 D-06). */
  consumedByReservationId?: string;
  /** Order the consumed item was delivered for (from the delivery send guard, or the execution key). */
  consumedByOrderNo?: string;
  createdAt: string;
}

export interface CouponBindingRecord {
  id: string;
  batchId: string;
  productId: string;
  priority: number;
  status: CouponBindingStatus;
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CouponBatchRecord {
  id: string;
  sequenceId?: string;
  accountId: string;
  label?: string;
  purpose: string;
  totalCount: number;
  status: CouponBatchStatus;
  version: number;
  /** Stage 3 D-06: true only for batches explicitly marked reusable (shared link / shared passphrase). Commit returns their items to `available`; every other batch consumes its items on commit. Defaults to false (one-time). */
  reusable?: boolean;
  createdAt: string;
  updatedAt: string;
  availableCount?: number;
  reservedCount?: number;
  consumedCount?: number;
  items?: CouponItemRecord[];
  bindings?: CouponBindingRecord[];
  assets?: CouponAssetRecord[];
  metadata?: CouponBatchMetadata;
}

export interface CouponBatchListQuery {
  accountId?: string;
  keyword?: string;
  status?: CouponBatchStatus;
  purpose?: 'text' | 'data' | 'api' | 'image';
  sortBy?: 'createdAt';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface CouponBatchListResult {
  items: CouponBatchRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface CouponReservationItemRecord {
  itemId: string;
  content: string;
  batchId: string;
  batchLabel?: string;
}

export interface CouponReservationRecord {
  reservationId: string;
  adminId: string;
  accountId: string;
  executionKey: string;
  purpose: CouponReservationPurpose;
  batchIds: string[];
  fingerprint: string;
  quantity: number;
  status: CouponReservationStatus;
  leaseUntil: string;
  reason?: string;
  items: CouponReservationItemRecord[];
  createdAt: string;
  updatedAt: string;
  finalizedAt?: string;
}

export interface ProductPatch {
  title?: string;
  description?: string | null;
  categoryCode?: string | null;
  attributes?: Record<string, unknown>;
  defaultReplyTemplate?: string | null;
  knowledgeBase?: string | null;
  priceMinor?: number | null;
  autoReplyEnabled?: boolean;
  /** Null clears the product enable time. The API sets this; clients cannot choose it. */
  autoReplyEnabledAt?: string | null;
  /** Stage 4 (D-08): only 'archived' (from any non-archived status) or a restore
   * back to a non-archived status (only when currently 'archived') is allowed.
   * The service enforces the transition; the store only persists it. */
  status?: ProductStatus;
  /** Stage 4 (D-08): archive bookkeeping. Set by the service, never by clients. */
  archivedAt?: string | null;
  archivedFromStatus?: ProductStatus | null;
}

export interface ProductSkuInput {
  skuCode: string;
  externalSkuRef?: string;
  priceMinor: number;
  specName?: string;
  specValue?: string;
  stockQuantity?: number | null;
  couponBatchId?: string | null;
}

export interface ProductSkuPatch {
  skuCode?: string;
  externalSkuRef?: string | null;
  priceMinor?: number;
  specName?: string | null;
  specValue?: string | null;
  stockQuantity?: number | null;
  couponBatchId?: string | null;
  status?: ProductSkuStatus;
}

export type InviteStatus = 'active' | 'disabled' | 'used' | 'expired' | 'deleted';
export type InviteAccessStatus = 'active' | 'disabled' | 'expired';
export interface InviteRecord { codeHash?: string; codeCiphertext?: string; id: string; code?: string; codePrefix: string; createdBy: string; requestKey: string; expiresAt: string; usedAt?: string; usedBy?: string; usedByEmail?: string; usedByDisplayName?: string; disabledAt?: string; deletedAt?: string; revokedAt?: string; createdAt: string; status?: InviteStatus; accessStatus?: InviteAccessStatus; }

export interface AdminRecord {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  role: string;
  status: AdminStatus;
  createdAt: string;
  lastLoginAt?: string;
}

export interface SessionRecord {
  id: string;
  adminId: string;
  issuedAt: string;
  lastSeenAt: string;
  expiresAt: string;
  csrfTokenHash: string;
  revokedAt?: string;
}

export interface AccountRecord {
  credentialGeneration?: number;
  id: string;
  platform: string;
  sellerRef: string;
  displayName?: string;
  remark?: string;
  avatarUrl?: string;
  platformUserId?: string;
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
  lastConnectedAt?: string;
  riskCode?: string;
  riskSource?: string;
  riskFirstSeenAt?: string;
  riskLastSeenAt?: string;
  riskEpisode?: string;
  degradedSource?: string;
  degradedAt?: string;
  transportStatus?: 'connecting' | 'connected' | 'disconnected' | 'failed';
  transportSeenAt?: string;
}

export interface AccountListQuery {
  accountId?: string;
  search?: string;
  status?: AccountStatus;
  connectionStatus?: 'online' | 'offline' | 'connecting' | 'expired' | 'unknown';
  page?: number;
  pageSize?: number;
}

export interface AccountListResult {
  items: AccountRecord[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface AccountScopeRecord {
  id: string;
  adminId: string;
  accountId: string;
  scope: string;
  status: ScopeStatus;
  expiresAt?: string;
  revokedAt?: string;
}

export interface LoginSessionRecord {
  id: string;
  adminId?: string;
  accountId?: string;
  provisionalAccountRef?: string;
  loginMethod: string;
  status: LoginSessionStatus;
  startedAt: string;
  expiresAt: string;
  completedAt?: string;
  failureCode?: string;
  qrTokenRef?: string;
}

export interface ConversationRecord {
  id: string;
  accountId: string;
  externalConversationRef?: string;
  buyerRef: string;
  buyerDisplayName?: string;
  buyerAvatarUrl?: string;
  itemRef?: string;
  itemTitle?: string;
  itemImageUrl?: string;
  tradeRole: ConversationTradeRole;
  tradeRoleSource?: ConversationTradeRoleSource;
  tradeRoleItemRef?: string;
  itemSellerRef?: string;
  tradeRoleVerifiedAt?: string;
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: string;
  handlingMode: ConversationHandlingMode;
  version: number;
  /** Soft-delete marker. Set by deleteConversation / syncDeletedConversations; never hard-deleted. */
  deletedAt?: string;
  deletedReason?: ConversationDeletedReason;
  /** First sync at which the conversation was absent from the remote list. */
  missingSince?: string;
  /** Consecutive syncs at which the conversation was absent from the remote list. */
  missingCount?: number;
  manualMissingCount?: number;
  manualMissingSince?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  accountId: string;
  direction: MessageDirection;
  senderRole: MessageSenderRole;
  bodyType: MessageBodyType;
  bodyText?: string;
  bodyRef?: string;
  redactionState: MessageRedactionState;
  status: MessageStatus;
  readStatus: MessageReadStatus;
  readAt?: string;
  /** Soft-delete marker, used by the message-level diff (syncDeletedConversations follow-up). */
  deletedAt?: string;
  deletedReason?: ConversationDeletedReason;
  externalMessageRef?: string;
  source?: 'human' | 'ai' | 'system';
  orderRef?: string;
  productRef?: string;
  riskFlags: string[];
  handlingMode: ConversationHandlingMode;
  createdAt: string;
}

export interface ProductKnowledgeBaseMessageRecord {
  conversationId: string;
  conversationItemRef?: string;
  conversationItemTitle?: string;
  message: MessageRecord;
}

export interface InboundInboxRecord {
  id: string;
  adminId: string;
  accountId: string;
  conversationId: string;
  inboundMessageId: string;
  externalConversationRef: string;
  externalMessageRef: string;
  /** Best-effort platform event identity captured from the live push envelope. */
  sourceEventId?: string;
  /** Best-effort platform ordering token; absent when the envelope does not expose one. */
  sourceSequence?: number;
  status: InboundInboxStatus;
  attempt: number;
  availableAt: string;
  lockedAt?: string;
  leaseExpiresAt?: string;
  leaseOwner?: string;
  lastErrorCode?: string;
  lastErrorDigest?: string;
  lastErrorAt?: string;
  processedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InboundQuarantineRecord {
  id: string;
  accountId: string;
  reasonCode: string;
  payloadDigest: string;
  payloadPreview?: string;
  payloadSize: number;
  receivedAt: string;
  resolvedAt?: string;
  createdAt: string;
  occurrenceCount?: number;
  lastSeenAt?: string;
}

export type AutoReplyDecision = 'replied' | 'handoff' | 'skipped' | 'failed';
export type AutoReplyRunStatus = 'received' | 'classified' | 'context_loaded' | 'generated' | 'simulated' | 'persisted' | 'handoff' | 'skipped' | 'failed';
export type AutoReplyRunStage = 'gateway_received' | 'intent_recognition' | 'context_read' | 'reply_generation' | 'sending' | 'persisted' | 'handoff' | 'skipped' | 'failed';

/** Canonical business actions used by the policy kernel. */
export const AUTO_REPLY_ACTION_KINDS = [
  'ANSWER_FACT',
  'GUIDE_NEXT_STEP',
  'CLARIFY',
  'ACKNOWLEDGE_CONTINUE',
  'REDIRECT',
  'SWITCH_GOAL',
  'RECOMMEND',
  'WAIT_FOR_USER',
  'HANDOFF',
  'REFUSE_SENSITIVE',
] as const;

export type ActionKind = (typeof AUTO_REPLY_ACTION_KINDS)[number];
export const AUTO_REPLY_ACTIVITY_NEXT_ACTIONS = [...AUTO_REPLY_ACTION_KINDS, 'FOLLOW_UP', 'RECONCILE_SEND'] as const;
export type AutoReplyNextAction = (typeof AUTO_REPLY_ACTIVITY_NEXT_ACTIONS)[number];
export type SafetyHandling = 'NONE' | 'PARTIAL_REFUSAL' | 'FULL_REFUSAL';
export type AutoReplyGoalStatus = 'active' | 'awaiting_user' | 'resolved' | 'needs_followup' | 'unresolved' | 'handoff';
export type AutoReplyPolicyStatus = 'DRAFT' | 'ACTIVE' | 'RETIRED' | 'ROLLBACK_TARGET';

export interface AutoReplyQuestionBudget {
  maxQuestionsPerTurn: 1;
  maxRounds: number;
}

export interface AutoReplyPolicyPredicate {
  [key: string]: boolean | number | string | readonly (boolean | number | string)[];
}

export interface AutoReplyPolicyRule {
  ruleId: string;
  predicate: AutoReplyPolicyPredicate;
  primaryAction: ActionKind;
  safetyHandling: SafetyHandling;
  nextState: Record<string, unknown>;
  priority: number;
  specificity: number;
  requiredEvidenceCount: number;
  successCriteria: string[];
  reasonCodes: string[];
}

export interface AutoReplyHandoffPolicy {
  allowedReasonCodes: string[];
  factUnavailable: {
    minAttempts: number;
    windowSeconds: number;
    deadlineSeconds: number;
    requiredSourceIds: string[];
    requiredErrorCodes: string[];
  };
}

export interface AutoReplyResolutionPolicy {
  reopenWindowSeconds: number;
  reopenEvidenceTypes: string[];
  closeRequiresWindow: true;
}

export interface AutoReplyReviewPolicy {
  leaseSeconds: number;
  maxAttempts: number;
  backoffSeconds: number[];
}

export interface PolicyConfig {
  policyVersion: string;
  policyHash: string;
  status: AutoReplyPolicyStatus;
  accountScope: string;
  effectiveFrom: string;
  effectiveTo?: string;
  publishedAt?: string;
  activatedAt?: string;
  previousPolicyVersion?: string;
  immutable: true;
  actionPriority: Record<ActionKind, number>;
  actionMutex: Array<{ left: ActionKind; right: ActionKind }>;
  precedenceRules: AutoReplyPolicyRule[];
  clarification: AutoReplyQuestionBudget & { awaitingUserTtlSeconds: number };
  handoff: AutoReplyHandoffPolicy;
  resolution: AutoReplyResolutionPolicy;
  review: AutoReplyReviewPolicy;
}

/**
 * Account-scoped repair policy bundle persisted as an immutable version.
 * The core PolicyConfig drives routing; the review policies keep the
 * pre-send and outcome-review gates on the same policy version.
 */
export interface AutoReplyRepairPolicyBundle {
  policyConfig: PolicyConfig;
  preSendPolicy: PreSendReviewPolicyInput;
  outcomePolicy: OutcomeReviewPolicy;
}

export interface Objective {
  objectiveId: string;
  accountId: string;
  conversationId: string;
  goalType: string;
  status: AutoReplyGoalStatus;
  successCriteria: string[];
  sourceMessageId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationState {
  stateId: string;
  accountId: string;
  conversationId: string;
  stateVersion: number;
  activeGoalId?: string;
  goalStatus: AutoReplyGoalStatus;
  observedStage?: string;
  targetStage?: string;
  emotionSnapshot?: Record<string, unknown>;
  topicRelation?: string;
  pendingQuestions: Array<Record<string, unknown>>;
  clarificationRound: number;
  clarificationAttemptId?: string;
  lastQuestionFingerprint?: string;
  recommendationState?: Record<string, unknown>;
  awaitingUser: boolean;
  awaitingUserSince?: string;
  awaitingUserTtl?: string;
  lastMessageId?: string;
  transitionAt: string;
  policyVersion?: string;
  lastSourceEventId?: string;
  lastSourceSequence: number;
  processedEventIds: string[];
  processedIdempotencyKeys: string[];
}

export interface ActionPlan {
  actionPlanId: string;
  primaryAction: ActionKind;
  primaryGoal: Objective;
  requiredFacts: string[];
  successCriteria: string[];
  allowedTools: string[];
  questionBudget: AutoReplyQuestionBudget;
  recommendationAllowed: boolean;
  handoffAllowed: boolean;
  nextState: Record<string, unknown>;
  safetyHandling: SafetyHandling;
  policyDecisionId: string;
  policyVersion: string;
  reasonCodes: string[];
  evidenceRefs: string[];
  supersedesActionPlanId?: string;
}

export interface PolicyDecisionTrace {
  policyDecisionId: string;
  policyVersion: string;
  ruleId: string;
  precedenceRule: string;
  primaryAction: ActionKind;
  safetyHandling: SafetyHandling;
  nextState: Record<string, unknown>;
  reasonCodes: string[];
  signalDigest: string;
  factDigest: string;
  accountScope: string;
  stateVersionBefore: number;
  stateVersionAfter: number;
  actionPlanId: string;
  createdAt: string;
}

/**
 * Persisted, redacted evidence for one automatic-reply attempt.
 * Raw buyer text and prompt/context bodies are intentionally not stored here.
 */
export interface AutoReplyRunRecord {
  id: string;
  adminId: string;
  accountId: string;
  conversationId: string;
  inboundMessageId: string;
  intent: string;
  decision: AutoReplyDecision;
  status: AutoReplyRunStatus;
  riskFlags: string[];
  productId?: string;
  orderRefs: string[];
  inputDigest: string;
  contextDigest?: string;
  replyDigest?: string;
  senderOutcome?: 'simulated' | 'known_success' | 'known_failure' | 'unknown';
  outboundMessageId?: string;
  failureCode?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AutoReplyRunEventRecord {
  id: string;
  runId: string;
  accountId: string;
  sequence: number;
  eventType: string;
  stage: AutoReplyRunStage;
  status: AutoReplyRunStatus;
  occurredAt: string;
  durationMs?: number;
  traceId?: string;
  payload: Record<string, unknown>;
}

export interface AutoReplyRunUpdate {
  intent?: string;
  decision?: AutoReplyDecision;
  status?: AutoReplyRunStatus;
  riskFlags?: string[];
  productId?: string;
  orderRefs?: string[];
  contextDigest?: string;
  replyDigest?: string;
  senderOutcome?: AutoReplyRunRecord['senderOutcome'];
  outboundMessageId?: string;
  failureCode?: string;
  /** Redacted event evidence written only when status changes. */
  eventPayload?: Record<string, unknown>;
  /** Correlation id for the status transition event. */
  eventTraceId?: string;
  /** Optional duration for the status transition itself. */
  eventDurationMs?: number;
}

export interface AutoReplyRunListQuery {
  accountId?: string;
  conversationId?: string;
  from?: string;
  to?: string;
  status?: AutoReplyRunStatus;
  decision?: AutoReplyDecision;
  processing?: boolean;
  stage?: AutoReplyRunStage;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface AutoReplyRunListItem extends AutoReplyRunRecord {
  stage: AutoReplyRunStage;
  durationMs: number;
  transportStatus?: 'generated' | 'simulated' | 'persisted' | 'known_failure' | 'unknown';
  resolutionStatus?: 'review_pending' | 'reviewing' | 'resolved' | 'needs_followup' | 'unresolved' | 'unknown' | 'review_failed' | 'closed';
  goalProgress?: 'unknown' | 'in_progress' | 'blocked' | 'completed';
  primaryAction?: ActionKind;
  nextAction?: AutoReplyNextAction;
  legacyActionKind?: string;
  legacyTransportStatus?: string;
  legacyHandoffReason?: string;
  buyerDisplayName?: string;
  conversationTradeRole?: ConversationTradeRole;
  conversationTradeRoleSource?: ConversationTradeRoleSource;
  itemSellerRef?: string;
  productTitle?: string;
  inboundMessagePreview?: string;
}

export interface AutoReplyRunListResult {
  items: AutoReplyRunListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface AutoReplyRunDetailRecord {
  run: AutoReplyRunListItem;
  events: AutoReplyRunEventRecord[];
  conversation?: ConversationRecord;
  inboundMessage?: MessageRecord;
  outboundMessages: MessageRecord[];
  product?: ProductRecord;
}

export interface AutoReplyActivitySummary {
  from: string;
  to: string;
  asOf: string;
  inboundCount: number;
  processingCount: number;
  persistedCount: number;
  handoffCount: number;
  failedCount: number;
  skippedCount: number;
  completionRate: number;
  throughputPerSecond: number;
  p95DurationMs: number;
  byStatus: Array<{ status: AutoReplyRunStatus; count: number }>;
  byStage: Array<{ stage: AutoReplyRunStage; count: number; averageDurationMs: number }>;
  exceptions: Array<{ code: string; count: number; status: AutoReplyRunStatus }>;
  health: Array<{ component: string; status: string; observedAt: string; details: Record<string, unknown> }>;
}

export function autoReplyStageForStatus(status: AutoReplyRunStatus): AutoReplyRunStage {
  switch (status) {
    case 'received': return 'gateway_received';
    case 'classified': return 'intent_recognition';
    case 'context_loaded': return 'context_read';
    case 'generated': return 'reply_generation';
    case 'simulated': return 'sending';
    case 'persisted': return 'persisted';
    case 'handoff': return 'handoff';
    case 'skipped': return 'skipped';
    case 'failed': return 'failed';
  }
}

/**
 * Admin-configurable buyer-facing Auto Reply Agent settings.
 * This type is intentionally separate from Workspace Agent settings.
 */
export type AutoReplyAgentSendMode = 'simulate' | 'live';

export interface AutoReplyAgentConfig {
  enabled: boolean;
  systemPrompt: string;
  userPromptTemplate: string;
  maxLoops: number;
  maxToolCalls: number;
  /** User-facing timeout in seconds. Runtime converts this to milliseconds. */
  toolTimeoutSeconds: number;
  /** User-facing request deadline in seconds. Runtime converts this to milliseconds. */
  totalTimeoutSeconds: number;
  maxHistory: number;
  maxReplyLength: number;
  /** User-facing delay between reply segments in seconds. Runtime converts this to milliseconds. */
  replySegmentDelaySeconds: number;
  debounceMs: number;
  /** Delay before the first automatic reply is sent. Zero disables the delay. */
  sendDelaySeconds: number;
  sendMode: AutoReplyAgentSendMode;
}

export interface AutoReplyAgentConfigRecord extends AutoReplyAgentConfig {
  accountId: string;
  updatedByAdminId?: string;
  configVersion: number;
  configDigest: string;
  createdAt: string;
  updatedAt: string;
}

export interface LegacyAutoReplyAgentConfigPatch {
  /** Legacy persisted/API field retained for backward-compatible reads and writes. */
  toolTimeoutMs?: number;
  /** Legacy persisted/API field retained for backward-compatible reads and writes. */
  totalTimeoutMs?: number;
  /** Legacy persisted/API field retained for backward-compatible reads and writes. */
  replySegmentDelayMs?: number;
}

export type AutoReplyAgentConfigPatch = Partial<AutoReplyAgentConfig> & LegacyAutoReplyAgentConfigPatch;

export interface ConversationEventRecord {
  eventId: string;
  conversationId: string;
  accountId: string;
  cursor: number;
  type: ConversationEventType;
  occurredAt: string;
  traceId: string;
  payload: Record<string, unknown>;
}

export interface ConversationListQuery {
  unreadOnly?: boolean;
  accountId?: string;
  cursor?: string;
  limit?: number;
  /** Skip the external Xianyu refresh when reconciling an already-running UI. */
  refreshExternal?: boolean;
}

export interface ConversationListResult {
  items: ConversationRecord[];
  nextCursor?: string;
  hasMore: boolean;
}

/** Minimal conversation context exposed to the auto-reply model. */
export interface AutoReplyConversationContext {
  id: string;
  itemRef?: string;
  itemTitle?: string;
}

export interface AutoReplyConversationListQuery {
  accountId: string;
  buyerRef: string;
  limit?: number;
}

export interface AutoReplyConversationListResult {
  items: AutoReplyConversationContext[];
}

export interface MessageListQuery {
  cursor?: number;
  /** Opaque cursor used to load messages older than the current timeline. */
  beforeCursor?: string;
  limit?: number;
  /** Controls whether the first page refreshes history from Xianyu. */
  refreshExternal?: boolean;
}

export interface MessageListResult {
  items: MessageRecord[];
  nextCursor?: number;
  hasMore: boolean;
  latestCursor: number;
  hasMoreHistory: boolean;
  historyCursor?: string;
}

/** Minimal message context exposed to the auto-reply model. */
export interface AutoReplyMessageContext {
  /** Internal deduplication key; never rendered into the model prompt. */
  messageId?: string;
  direction: MessageDirection;
  senderRole: MessageSenderRole;
  bodyType: MessageBodyType;
  bodyText?: string;
  bodyRef?: string;
}

export interface AutoReplyMessageListQuery {
  limit?: number;
}

export interface AutoReplyMessageListResult {
  items: AutoReplyMessageContext[];
  hasMoreHistory: boolean;
}

export interface CredentialRecord {
  generation?: number;
  id: string;
  accountId: string;
  platform: string;
  status: CredentialStatus;
  cookieHeader?: string;
  accessToken?: string;
  deviceId?: string;
  metadata: Record<string, string>;
  expiresAt?: string;
  lastVerifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialRefreshUpdate {
  adminId: string;
  accountId: string;
  expected: CredentialRecord;
  cookieHeader: string;
  accessToken?: string;
  deviceId?: string;
  metadata: Record<string, string>;
}

export type CredentialRefStatus = 'active' | 'disabled' | 'rotating' | 'revoked';

export type ModelProviderRoutingMode = 'auto' | 'manual_primary' | 'manual_backup';

export interface ModelProviderRoutingRecord {
  accountId: string;
  mode: ModelProviderRoutingMode;
  preferredRole?: 'primary' | 'backup';
  routingVersion: number;
  configGeneration: number;
  updatedByAdminId?: string;
  createdAt: string;
  updatedAt: string;
}

/** Redacted credential reference returned to Settings and other admin surfaces. */
export interface CredentialRefRecord {
  id: string;
  accountId: string;
  kind: 'api_key';
  purpose: 'model_client' | 'image_model_client';
  label?: string;
  status: CredentialRefStatus;
  version: number;
  provider: string;
  alias: string;
  fingerprint: string;
  metadata: Record<string, string>;
  lastRotatedAt?: string;
  createdAt: string;
  updatedAt: string;
  canReveal: false;
}

export interface CredentialRefSecretRecord {
  ref: CredentialRefRecord;
  secretCiphertext: string;
}

export interface IdempotencyRecord {
  scope: string;
  key: string;
  requestFingerprint: string;
  status: 'processing' | 'succeeded' | 'failed';
  responseEnvelope?: unknown;
  statusCode?: number;
  traceId?: string;
  expiresAt: string;
}

export type AutoReplyOutboxStatus = 'pending' | 'processing' | 'retryable' | 'succeeded' | 'dead_lettered';

export interface AutoReplyOutboxRecord {
  id: string;
  scope: string;
  aggregateType: string;
  aggregateId: string;
  operation: string;
  status: AutoReplyOutboxStatus;
  attempt: number;
  availableAt: string;
  lockedAt?: string;
  leaseExpiresAt?: string;
  leaseOwner?: string;
  lastErrorCode?: string;
  lastErrorDigest?: string;
  externalOutcome?: 'known_success' | 'known_failure' | 'unknown';
  idempotencyKey: string;
  payload: Record<string, unknown>;
  externalMessageRef?: string;
  outboundMessageId?: string;
  traceId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEventRecord {
  id: string;
  actorType: string;
  actorId?: string;
  action: string;
  targetRef?: string;
  requestId: string;
  traceId: string;
  payloadDigest: string;
  accountId?: string;
  reason?: string;
  createdAt: string;
  occurrenceCount?: number;
  lastSeenAt?: string;
}

export type AgentSessionStatus = 'active' | 'archived';
export type RunStatus = 'queued' | 'running' | 'waiting_confirmation' | 'executing' | 'retrying' | 'cancelling' | 'succeeded' | 'partially_succeeded' | 'failed' | 'cancelled' | 'expired';
export type StepStatus = 'pending' | 'running' | 'waiting_confirmation' | 'executing' | 'retrying' | 'succeeded' | 'partially_succeeded' | 'failed' | 'skipped' | 'cancelled';
export type StepKind = 'plan' | 'tool_call' | 'policy_check' | 'mutation' | 'observation';
export type ExternalOutcome = 'known_success' | 'known_failure' | 'unknown';
export type WorkspaceMessageType = 'user_message' | 'reasoning_summary' | 'tool_event' | 'final_answer';
export type WorkspaceConfirmationStatus = 'active' | 'confirmed' | 'expired' | 'rejected' | 'cancelled';
export type WorkspaceActionKind =
  | 'product_publish'
  | 'product_update'
  | 'product_sync'
  | 'coupon_create'
  | 'agent_settings_update'
  | 'product_knowledge_update'
  | 'product_automation_update'
  | 'coupon_update'
  | 'coupon_enable'
  | 'coupon_disable'
  | 'coupon_bind'
  | 'coupon_unbind'
  | 'coupon_void'
  | 'coupon_copy'
  | 'model_settings_update'
  | 'order_deliver'
  | 'order_retry'
  | 'order_cancel'
  | 'order_refresh'
  | 'account_login_recovery'
  | 'message_send'
  | 'workspace_batch_write';

export interface AgentSessionRecord {
  id: string;
  accountId: string;
  title: string;
  status: AgentSessionStatus;
  runId?: string;
  runStatus?: RunStatus;
  summary?: string;
  lastActiveAt: string;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunRecord {
  id: string;
  accountId: string;
  sessionId: string;
  route: string;
  instruction: string;
  status: RunStatus;
  requestedBy: string;
  clientRunRef?: string;
  resultSummary?: string;
  errorCode?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface StepRecord {
  id: string;
  runId: string;
  stepNo: number;
  kind: StepKind;
  label: string;
  status: StepStatus;
  attempt: number;
  inputSummary?: string;
  outputSummary?: string;
  errorCode?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface RunEventRecord {
  sequence: number;
  runId: string;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface WorkspaceMessageRecord {
  id: string;
  sessionId: string;
  runId?: string;
  type: WorkspaceMessageType;
  content: string;
  summary?: string;
  createdAt: string;
  sequence: number;
}

export interface WorkspaceConfirmationRecord {
  id: string;
  runId: string;
  stepId: string;
  accountId: string;
  requestedBy: string;
  action: WorkspaceActionKind;
  policyRef: string;
  manifest: Record<string, unknown>;
  /** Canonical service-only parameters captured at preview time. */
  executionPlan: Record<string, unknown>;
  status: WorkspaceConfirmationStatus;
  version: number;
  expiresAt: string;
  confirmedAt?: string;
  confirmedBy?: string;
  cancelledAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Only replayable read operations belong here; never store mutation payloads. */
export type VerificationRecoveryRequest = { kind: 'item_detail'; itemId: string }
  | import('./xianyu-verification-request.js').XianyuReadRequest;
export interface AccountVerificationRisk {
  source: string;
  episode: string;
  revision: string;
  lastSeenAt: string;
  recoveryRequest?: VerificationRecoveryRequest;
}

export interface Store {
  kind: 'memory' | 'postgres';
  withOutboundConversationLock<T>(accountId: string, conversationRef: string, work: () => Promise<T>): Promise<T>;
  withVerifiedPartialDeliveryPlan<T>(input: { accountId: string; orderNo: string; executionKey: string; reservationId: string }, work: () => Promise<T>): Promise<T>;
  health(): Promise<{ kind: string; reachable: boolean }>;
  isAccountIdentityAvailable(platform: string, sellerRef: string, excludeAccountId: string): Promise<boolean>;
  countAdmins(): Promise<number>;
  listAdminIds(): Promise<string[]>;
  findAdminById(id: string): Promise<AdminRecord | undefined>;
  findAdminByEmail(email: string): Promise<AdminRecord | undefined>;
  createAdmin(input: { email: string; passwordHash: string; displayName: string; role?: string }): Promise<AdminRecord>;
  createInvite(input: { createdBy: string; codeHash: string; codeCiphertext: string; codePrefix: string; requestKey: string; expiresAt: string }): Promise<InviteRecord>;
  listInvites(createdBy: string): Promise<InviteRecord[]>;
  findInviteByUsedBy(adminId: string): Promise<InviteRecord | undefined>;
  revokeInvite(createdBy: string, inviteId: string): Promise<boolean>;
  setInviteStatus(createdBy: string, inviteId: string, status: 'active' | 'disabled'): Promise<boolean>;
  renewInvite(createdBy: string, inviteId: string, expiresAt: string): Promise<boolean>;
  deleteInvite(createdBy: string, inviteId: string, purgeUser?: boolean): Promise<boolean>;
  registerWithInvite(input: { codeHash: string; email: string; passwordHash: string; displayName: string; csrfTokenHash: string; expiresAt: string }): Promise<{ admin: AdminRecord; session: SessionRecord }>;
  touchAdminLogin(adminId: string): Promise<void>;
  createSession(input: { adminId: string; csrfTokenHash: string; expiresAt: string }): Promise<SessionRecord>;
  findSession(id: string): Promise<SessionRecord | undefined>;
  touchSession(id: string, lastSeenAt: string): Promise<void>;
  rotateSessionCsrf(id: string, csrfTokenHash: string): Promise<void>;
  revokeSession(id: string, reason: string): Promise<void>;
  listScopes(adminId: string): Promise<AccountScopeRecord[]>;
  hasAccountScope(adminId: string, accountId: string): Promise<boolean>;
  grantScope(input: { adminId: string; accountId: string; scope: string }): Promise<AccountScopeRecord>;
  revokeScope(adminId: string, accountId: string, scope: string): Promise<void>;
  listAccounts(adminId: string, query?: AccountListQuery): Promise<AccountListResult>;
  getAccount(adminId: string, accountId: string): Promise<AccountRecord | undefined>;
  getAccountForLogin(adminId: string, accountId: string): Promise<AccountRecord | undefined>;
  findAccountForLogin(input: { adminId: string; platform: string; sellerRef: string }): Promise<AccountRecord | undefined>;
  restoreAccountForLogin(adminId: string, accountId: string, guard?: { generation: number; allowDisabled: boolean; requireManage: boolean }): Promise<AccountRecord | undefined>;
  completePasswordLogin(input: { adminId: string; accountId: string; sessionId: string; generation: number; leaseOwner: string }): Promise<boolean>;
  createAccount(input: { platform: string; sellerRef: string; displayName?: string; adminId: string }): Promise<AccountRecord>;
  updateAccount(adminId: string, accountId: string, patch: { sellerRef?: string; displayName?: string; remark?: string; avatarUrl?: string; platformUserId?: string; status?: AccountStatus; lastConnectedAt?: string }): Promise<AccountRecord | undefined>;
  recordAccountRisk(input: { adminId: string; accountId: string; code: string; source: string; recoveryRequest?: VerificationRecoveryRequest; expectedGeneration?: number }): Promise<AccountRecord | undefined>;
  listAccountVerificationRisks(adminId: string, accountId: string): Promise<AccountVerificationRisk[]>;
  clearAccountRisk(input: { adminId: string; accountId: string; episode: string; source: string; startedAt: string; expectedRiskRevision?: string; expectedGeneration?: number; isCurrent?: () => boolean }): Promise<AccountRecord | undefined>;
  recordAccountDegraded(input: { adminId: string; accountId: string; source: string; expectedGeneration?: number }): Promise<AccountRecord | undefined>;
  clearAccountDegraded(input: { adminId: string; accountId: string; source: string; startedAt: string; expectedGeneration?: number; isCurrent?: () => boolean }): Promise<AccountRecord | undefined>;
  setAccountTransport(input: { adminId: string; accountId: string; status: 'connecting' | 'connected' | 'disconnected' | 'failed'; expectedGeneration?: number }): Promise<void>;
  flushAccountRiskAlerts(limit: number): Promise<number>;
  listRiskNotifications(adminId: string): Promise<Array<{ id: string; accountId: string; eventType: 'verification_required' | 'verification_cleared'; createdAt: string }>>;
  acknowledgeRiskNotification(adminId: string, id: string): Promise<boolean>;
  withAccountWriteGuard<T>(accountId: string, work: () => Promise<T>): Promise<T>;
  withAccountArtifactWrite<T>(key: string, work: () => Promise<T>): Promise<T>;
  deleteAccount(adminId: string, accountId: string, cleanup?: import('./account-purge-postgres.js').AccountDeletionCleanup, onlyPreviouslyDeleted?: boolean): Promise<AccountRecord | undefined>;
  createLoginSession(input: { adminId: string; accountId?: string; provisionalAccountRef?: string; loginMethod: string; expiresAt: string; qrTokenRef?: string }): Promise<LoginSessionRecord>;
  getLoginSession(adminId: string, accountId: string, sessionId: string): Promise<LoginSessionRecord | undefined>;
  getLoginSessionById(adminId: string, sessionId: string): Promise<LoginSessionRecord | undefined>;
  updateLoginSession(adminId: string, accountId: string | undefined, sessionId: string, patch: { accountId?: string; status?: LoginSessionStatus; expiresAt?: string; completedAt?: string; failureCode?: string }): Promise<LoginSessionRecord | undefined>;
  getCredential(adminId: string, accountId: string): Promise<CredentialRecord | undefined>;
  upsertCredential(input: { adminId: string; accountId: string; platform: string; cookieHeader?: string; accessToken?: string; deviceId?: string; metadata?: Record<string, string>; expiresAt?: string; expectedGeneration?: number; loginReservation?: { loginSessionId: string; reservationId: string; generation: number } }): Promise<CredentialRecord>;
  beginCredentialLogin(input: { adminId: string; accountId: string; loginSessionId: string }): Promise<{ reservationId: string; generation: number }>;
  commitCredentialRefresh(input: CredentialRefreshUpdate): Promise<CredentialRecord | undefined>;
  revokeCredential(adminId: string, accountId: string): Promise<CredentialRecord | undefined>;
  markCredentialVerified(input: { adminId: string; accountId: string; status: CredentialStatus; expiresAt?: string; expectedGeneration?: number; expected?: CredentialRecord }): Promise<CredentialRecord | undefined>;
  listCredentialRefs(adminId: string, accountId: string): Promise<CredentialRefRecord[]>;
  getCredentialRef(adminId: string, credentialId: string): Promise<CredentialRefRecord | undefined>;
  getCredentialRefSecret(adminId: string, credentialId: string): Promise<CredentialRefSecretRecord | undefined>;
  createCredentialRef(input: { adminId: string; accountId: string; provider: string; alias: string; label?: string; secretCiphertext: string; fingerprint: string; metadata?: Record<string, string>; purpose?: 'model_client' | 'image_model_client' }): Promise<CredentialRefRecord>;
  updateCredentialRef(input: { adminId: string; credentialId: string; expectedVersion: number; provider?: string; alias?: string; label?: string; metadata?: Record<string, string> }): Promise<CredentialRefRecord | undefined>;
  rotateCredentialRef(input: { adminId: string; credentialId: string; expectedVersion: number; secretCiphertext: string; fingerprint: string }): Promise<CredentialRefRecord | undefined>;
  /** Re-encrypts an existing credential secret in place (key migration only). Bumps key_version/version, never changes the secret itself. */
  updateCredentialRefCiphertext(input: { adminId: string; credentialId: string; expectedVersion: number; secretCiphertext: string }): Promise<CredentialRefRecord | undefined>;
  updateCredentialRefStatus(input: { adminId: string; credentialId: string; expectedVersion: number; status: CredentialRefStatus }): Promise<CredentialRefRecord | undefined>;
  getModelProviderConfigGeneration(adminId: string, accountId: string): Promise<number | undefined>;
  bumpModelProviderConfigGeneration(input: { adminId: string; accountId: string }): Promise<number | undefined>;
  getModelProviderRouting(adminId: string, accountId: string): Promise<ModelProviderRoutingRecord | undefined>;
  upsertModelProviderRouting(input: { adminId: string; accountId: string; expectedVersion: number; mode: ModelProviderRoutingMode; preferredRole?: 'primary' | 'backup'; configGeneration: number }): Promise<ModelProviderRoutingRecord | undefined>;
  getAutoReplyAgentConfig(adminId: string, accountId: string): Promise<AutoReplyAgentConfigRecord | undefined>;
  listAutoReplyAgentEnabled(adminId: string, accountIds: string[]): Promise<Array<{ accountId: string; enabled: boolean | null }>>;
  upsertAutoReplyAgentConfig(input: { adminId: string; accountId: string; expectedVersion: number; patch: AutoReplyAgentConfigPatch; config: AutoReplyAgentConfig; configDigest: string }): Promise<AutoReplyAgentConfigRecord | undefined>;
  getActiveAutoReplyRepairPolicy(accountId: string, now?: string): Promise<AutoReplyRepairPolicyBundle | undefined>;
  publishAutoReplyRepairPolicy(input: { accountId: string; bundle: AutoReplyRepairPolicyBundle; expectedActiveVersion?: string }): Promise<AutoReplyRepairPolicyBundle>;
  rollbackAutoReplyRepairPolicy(input: { accountId: string; targetPolicyVersion: string; expectedActiveVersion?: string }): Promise<AutoReplyRepairPolicyBundle>;
  getIdempotency(scope: string, key: string): Promise<IdempotencyRecord | undefined>;
  beginIdempotency(record: IdempotencyRecord): Promise<void>;
  abortIdempotency(scope: string, key: string): Promise<void>;
  completeIdempotency(input: { scope: string; key: string; status: IdempotencyRecord['status']; responseEnvelope: unknown; statusCode: number; traceId: string }): Promise<void>;
  enqueueAutoReplyOutbox(input: { scope: string; aggregateType: string; aggregateId: string; operation: string; idempotencyKey: string; payload: Record<string, unknown>; traceId?: string; availableAt?: string }): Promise<{ record: AutoReplyOutboxRecord; created: boolean }>;
  getAutoReplyOutbox(scope: string, idempotencyKey: string): Promise<AutoReplyOutboxRecord | undefined>;
  listAutoReplyOutboxByAggregate(scope: string, aggregateId: string): Promise<AutoReplyOutboxRecord[]>;
  claimAutoReplyOutbox(input: { scope: string; workerId: string; limit: number; leaseMs: number; id?: string }): Promise<AutoReplyOutboxRecord[]>;
  completeAutoReplyOutbox(input: { id: string; workerId: string; externalOutcome: AutoReplyOutboxRecord['externalOutcome']; externalMessageRef?: string }): Promise<boolean>;
  persistAutoReplyOutbox(input: { id: string; outboundMessageId: string }): Promise<boolean>;
  retryAutoReplyOutbox(input: { id: string; workerId: string; errorCode: string; errorDigest: string; availableAt: string }): Promise<boolean>;
  deadLetterAutoReplyOutbox(input: { id: string; workerId: string; errorCode: string; errorDigest: string }): Promise<boolean>;
  suppressPendingAutoReplyOutbox(input: { adminId: string; runId: string; errorCode: string }): Promise<number>;
  recordAudit(event: AuditEventRecord, options?: { routine?: boolean }): Promise<void>;
  cleanupAuditEvents(input: { createdBefore: string; limit?: number }): Promise<number>;
  listAgentSessions(adminId: string, query?: { accountId?: string; search?: string }): Promise<AgentSessionRecord[]>;
  createAgentSession(input: { adminId: string; accountId: string; title: string; summary?: string }): Promise<AgentSessionRecord>;
  updateAgentSessionTitle(adminId: string, sessionId: string, title: string): Promise<AgentSessionRecord | undefined>;
  getAgentSession(adminId: string, sessionId: string): Promise<AgentSessionRecord | undefined>;
  archiveAgentSession(adminId: string, sessionId: string): Promise<AgentSessionRecord | undefined>;
  deleteAgentSession(adminId: string, sessionId: string): Promise<AgentSessionRecord | undefined>;
  createRun(input: { adminId: string; accountId: string; sessionId: string; instruction: string; clientRunRef?: string; route?: string }): Promise<{ run: RunRecord; steps: StepRecord[] }>;
  findRunByClientRef(adminId: string, accountId: string, clientRunRef: string): Promise<{ run: RunRecord; steps: StepRecord[] } | undefined>;
  getRun(adminId: string, runId: string): Promise<{ run: RunRecord; steps: StepRecord[] } | undefined>;
  updateRun(runId: string, patch: { status?: RunStatus; resultSummary?: string; errorCode?: string | null; startedAt?: string; finishedAt?: string | null }): Promise<RunRecord | undefined>;
  updateRunStep(stepId: string, patch: { status?: StepStatus; inputSummary?: string; outputSummary?: string; errorCode?: string | null; startedAt?: string; finishedAt?: string | null }): Promise<StepRecord | undefined>;
  appendRunEvent(input: { runId: string; eventType: string; payload: Record<string, unknown> }): Promise<RunEventRecord>;
  listRunEvents(adminId: string, runId: string, afterSequence?: number): Promise<RunEventRecord[]>;
  appendWorkspaceMessage(input: { adminId: string; sessionId: string; runId?: string; type: WorkspaceMessageType; content: string; summary?: string }): Promise<WorkspaceMessageRecord>;
  listWorkspaceMessages(adminId: string, sessionId: string, limit?: number): Promise<WorkspaceMessageRecord[]>;
  createWorkspaceConfirmation(input: { adminId: string; runId: string; stepId: string; accountId: string; requestedBy: string; action: WorkspaceActionKind; policyRef: string; manifest: Record<string, unknown>; executionPlan: Record<string, unknown>; expiresAt: string }): Promise<WorkspaceConfirmationRecord>;
  getWorkspaceConfirmation(adminId: string, runId: string): Promise<WorkspaceConfirmationRecord | undefined>;
  transitionWorkspaceConfirmation(input: { adminId: string; confirmationId: string; expectedVersion: number; status: Exclude<WorkspaceConfirmationStatus, 'active'>; actorId: string }): Promise<WorkspaceConfirmationRecord | undefined>;
  getExecutionOutboxById(scope: string, id: string): Promise<AutoReplyOutboxRecord | undefined>;
  requeueExecutionOutbox(input: { scope: string; id: string; availableAt?: string }): Promise<AutoReplyOutboxRecord | undefined>;
  listProducts(adminId: string, query: ProductListQuery): Promise<ProductListResult>;
  getAutoReplyProduct(adminId: string, query: AutoReplyProductLookup): Promise<AutoReplyProductContext | undefined>;
  findProductAutoReplyEnabled(adminId: string, accountId: string, itemRef: string): Promise<ProductAutoReplyGate>;
  listAutoReplyProducts(adminId: string, query: AutoReplyProductListQuery): Promise<AutoReplyProductListResult>;
  getProduct(adminId: string, productId: string): Promise<ProductRecord | undefined>;
  getProductAutomation(adminId: string, productId: string): Promise<ProductAutomationConfigRecord | undefined>;
  updateProductAutomation(input: { adminId: string; productId: string; expectedConfigVersion: number; config: ProductAutomationConfig; configDigest: string; syncCouponBindings?: boolean }): Promise<ProductAutomationConfigRecord | undefined>;
  updateProductAutomationsBatch(input: { adminId: string; productIds: string[]; expectedConfigVersions: Record<string, number>; config?: ProductAutomationConfig; configDigest?: string; configByProductId?: Record<string, ProductAutomationConfig>; configDigests?: Record<string, string>; syncCouponBindingsByProduct?: Record<string, boolean> }): Promise<ProductAutomationBatchResult>;
  persistXianyuItemDetail(input: XianyuItemDetailPersistenceInput): Promise<ProductRecord | undefined>;
  dashboardMetrics(adminId: string, period: import('./dashboard-metrics.js').DashboardPeriod): Promise<import('./dashboard-metrics.js').DashboardMetrics>;
  listOrders(adminId: string, query: OrderListQuery): Promise<OrderListResult>;
  listAutoReplyOrders(adminId: string, query: AutoReplyOrderListQuery): Promise<AutoReplyOrderListResult>;
  getOrder(adminId: string, orderNo: string, accountId?: string): Promise<OrderRecord | undefined>;
  enqueuePaymentEvent(input: { adminId: string; accountId: string; eventRef: string; orderNo?: string; buyerRef: string; itemRef?: string; conversationRef: string; receivedAt: string; observedAt?: string }): Promise<PaymentEventJob>;
  claimPaymentEvents(input: { workerId: string; limit: number; leaseMs: number; accountId?: string }): Promise<PaymentEventJob[]>;
  isDeliveryCutoverActive(): Promise<boolean>;
  finishPaymentEvent(input: { id: string; ownerToken: string; status: Exclude<PaymentEventJob['status'], 'running'>; orderNo?: string; nextAttemptAt?: string; lastError?: string }): Promise<boolean>;
  setPaymentEventDue(input: { id: string; ownerToken: string; dueAt: string }): Promise<string | undefined>;
  beginDeliverySendStep(input: { adminId: string; accountId: string; orderNo: string; executionKey: string; stepKey: string }): Promise<{ status: 'ready' | 'succeeded' | 'blocked'; externalRef?: string }>;
  completeDeliverySendStep(input: { accountId: string; orderNo: string; executionKey: string; stepKey: string; externalRef?: string }): Promise<boolean>;
  markDeliverySendUnknown(input: { accountId: string; orderNo: string; executionKey: string; stepKey: string }): Promise<void>;
  quarantineCouponReservation(input: { adminId: string; executionKey: string; reason: string }): Promise<boolean>;
  resetFailedAutoDeliveryForManualRetry(input: { adminId: string; accountId: string; orderNo: string; executionKey: string }): Promise<{ reset: boolean; mode: 'full' | 'shipment_only' | 'skipped'; reason?: string }>;
  getAutomationExecution(executionKey: string): Promise<AutomationExecutionLedgerRecord | undefined>;
  claimAutomationExecution(input: { executionKey: string; fingerprint: string; ownerToken: string; leaseUntil: string; allowManualReviewRecovery?: boolean; allowFailureRecovery?: boolean }): Promise<{ claimed: boolean; record: AutomationExecutionLedgerRecord }>;
  renewAutomationExecution(input: { executionKey: string; ownerToken: string; leaseUntil: string }): Promise<boolean>;
  completeAutomationExecution(input: { executionKey: string; ownerToken: string; result: unknown; retryable: boolean }): Promise<void>;
  cleanupExpiredCouponReservations(): Promise<number>;
  recordReviewFact(input: { accountId: string; orderNo: string; eventId: string; reviewedAt?: string }): Promise<{ created: boolean }>;
  recordReviewReminderSent(input: { accountId: string; orderNo: string; sentAt: string; expectedReminderCount?: number }): Promise<OrderRecord | undefined>;
  markOrderDelivered(input: { adminId: string; accountId: string; orderNo: string }): Promise<OrderRecord | undefined>;
  updateOrderDelivery(input: { adminId: string; accountId: string; orderNo: string; deliveryStatus: DeliveryStatus; deliveryFailReason?: string; deliveryType?: OrderDeliveryType }): Promise<OrderRecord | undefined>;
  listDeliveryRecords(adminId: string, input: { accountId: string; orderNo: string }): Promise<DeliveryRecord[]>;
  getDeliveryRecordByIdempotency(adminId: string, input: { accountId: string; idempotencyKey: string }): Promise<DeliveryRecord | undefined>;
  createDeliveryRecord(input: { adminId: string; orderId: string; orderNo: string; accountId: string; deliveryType: OrderDeliveryType; idempotencyScope: string; idempotencyKey: string; attempt: number; trackingRef?: string }): Promise<DeliveryRecord>;
  updateDeliveryRecord(input: { adminId: string; id: string; status: DeliveryRecordStatus; syncOrder?: boolean; externalOutcome?: ExternalOutcome; externalRef?: string; couponItemId?: string; trackingRef?: string; deliveredAt?: string; failureCode?: string; failureMessage?: string }): Promise<DeliveryRecord | undefined>;
  createOrder(input: { adminId: string; order: Omit<OrderRecord, 'id' | 'createdAt' | 'updatedAt' | 'configVersion' | 'source'> & { id?: string; createdAt?: string; updatedAt?: string; configVersion?: number; source?: OrderSource } }): Promise<OrderRecord>;
  upsertExternalOrder(input: { adminId: string; accountId: string; item: XianyuOrderItem; syncedAt: string; accountName?: string }): Promise<OrderUpsertResult>;
  deleteExternalOrdersNotInSnapshot(input: { adminId: string; accountId: string; orderNos: readonly string[] }): Promise<number>;
  createProduct(input: {
    adminId: string;
    accountId: string;
    externalProductRef?: string;
    title: string;
    description?: string;
    categoryCode?: string;
    attributes?: Record<string, unknown>;
    defaultReplyTemplate?: string;
    knowledgeBase?: string;
    priceMinor?: number;
    status?: ProductStatus;
  }): Promise<ProductRecord>;
  updateProduct(input: { adminId: string; productId: string; expectedConfigVersion: number; patch: ProductPatch }): Promise<ProductRecord | undefined>;
  /** Stage 4 (D-08): recycle bin — soft-deleted products, newest deleted first. */
  listDeletedProducts(adminId: string, query: ProductListQuery): Promise<ProductListResult>;
  /** Stage 4 (D-08): soft-delete (sets deleted_at/deleted_reason, never hard-deletes). Returns undefined when missing, out of scope or already deleted. */
  softDeleteProduct(adminId: string, productId: string, reason: string): Promise<ProductRecord | undefined>;
  /** Stage 4 (D-08): restore a soft-deleted product. Returns undefined when missing, out of scope or not deleted. */
  restoreDeletedProduct(adminId: string, productId: string): Promise<ProductRecord | undefined>;
  /** Stage 4 (D-09): SKU management. listProductSkus returns active SKUs unless includeArchived is set. */
  listProductSkus(adminId: string, productId: string, includeArchived?: boolean): Promise<ProductSkuRecord[]>;
  createProductSku(adminId: string, productId: string, input: ProductSkuInput): Promise<ProductSkuRecord>;
  updateProductSku(adminId: string, productId: string, skuId: string, patch: ProductSkuPatch): Promise<ProductSkuRecord | undefined>;
  upsertExternalProduct(input: { adminId: string; accountId: string; item: XianyuProductItem; syncedAt: string }): Promise<ProductUpsertResult>;
  resetXianyuListRanks(adminId: string, accountId: string): Promise<void>;
  listCouponBatches(adminId: string, query: CouponBatchListQuery): Promise<CouponBatchListResult>;
  getCouponBatch(adminId: string, batchId: string): Promise<CouponBatchRecord | undefined>;
  getCouponAsset(adminId: string, batchId: string, assetId: string): Promise<CouponAssetRecord | undefined>;
  replaceCouponAssets(input: { adminId: string; batchId: string; assets: Array<{ id: string; storageKey: string; mimeType: string; checksum?: string; caption?: string }> }): Promise<CouponAssetRecord[]>;
  createCouponBatch(input: {
    adminId: string;
    accountId: string;
    label?: string;
    purpose: string;
    reusable?: boolean;
    metadata?: CouponBatchMetadata;
  }): Promise<CouponBatchRecord>;
  updateCouponBatch(input: { adminId: string; batchId: string; patch: { label?: string; purpose?: string; status?: CouponBatchStatus; reusable?: boolean; metadata?: CouponBatchMetadata } }): Promise<CouponBatchRecord | undefined>;
  importCouponItems(input: { adminId: string; batchId: string; contents: string[] }): Promise<{ batch: CouponBatchRecord; items: CouponItemRecord[]; rejected: Array<{ index: number; code: string; message: string }> }>;
  bindCouponBatch(input: { adminId: string; batchId: string; productId: string }): Promise<CouponBindingRecord>;
  unbindCouponBatch(input: { adminId: string; batchId: string; productId: string }): Promise<CouponBindingRecord | undefined>;
  voidCouponBatch(input: { adminId: string; batchId: string }): Promise<CouponBatchRecord | undefined>;
  getCouponContent(adminId: string, itemId: string): Promise<{ batch: CouponBatchRecord; item: CouponItemRecord } | undefined>;
  reserveCoupon(input: { adminId: string; accountId: string; batchIds: string[]; quantity: number; executionKey: string; purpose: CouponReservationPurpose; leaseSeconds?: number }): Promise<CouponReservationRecord>;
  getCouponReservation(input: { adminId: string; reservationId: string; executionKey?: string }): Promise<CouponReservationRecord | undefined>;
  bindDeliveryReservation(input: { adminId: string; accountId: string; orderNo: string; reservationId: string; executionKey: string }): Promise<boolean>;
  saveDeliveryConfirmation(input: { adminId: string; accountId: string; orderNo: string; executionKey: string; noLogisticsForm: boolean; tradeText?: string }): Promise<void>;
  getDeliveryConfirmation(input: { adminId: string; accountId: string; orderNo: string; executionKey: string }): Promise<{ noLogisticsForm: boolean; tradeText?: string } | undefined>;
  commitCouponReservation(input: { adminId: string; reservationId: string; executionKey: string }): Promise<CouponReservationRecord>;
  releaseCouponReservation(input: { adminId: string; reservationId: string; executionKey: string; reason: string }): Promise<CouponReservationRecord>;
  listConversations(adminId: string, query: ConversationListQuery): Promise<ConversationListResult>;
  listAutoReplyConversations(adminId: string, query: AutoReplyConversationListQuery): Promise<AutoReplyConversationListResult>;
  getConversation(adminId: string, conversationId: string): Promise<ConversationRecord | undefined>;
  markConversationRead(adminId: string, conversationId: string): Promise<ConversationRecord | undefined>;
  /** Soft-delete a conversation (sets deleted_at/deleted_reason, never hard-deletes) and records a chat.conversation.deleted event. Returns undefined when the conversation is missing, out of scope or already deleted. */
  softDeleteConversation(adminId: string, conversationId: string, reason: ConversationDeletedReason, expectedVersion?: number): Promise<{ conversation: ConversationRecord; event: ConversationEventRecord } | undefined>;
  /** List soft-deleted conversations (the recycle bin), newest deleted first. Same paging shape as listConversations. */
  listDeletedConversations(adminId: string, query: ConversationListQuery): Promise<ConversationListResult>;
  /** Manually restore a soft-deleted conversation (stage 3 D-18) and record a chat.conversation.restored event. Returns undefined when the conversation is missing, out of scope or not deleted. New inbound messages still restore it automatically, as before. */
  restoreDeletedConversation(adminId: string, conversationId: string): Promise<{ conversation: ConversationRecord; event: ConversationEventRecord } | undefined>;
  /** Record one sync in which the conversation was absent from the remote list. Increments missing_count and stamps missing_since on first absence. */
  markConversationMissing(adminId: string, conversationId: string, expectedVersion: number, manual: boolean): Promise<ConversationRecord | undefined>;
  /** Clear the remote-missing markers, e.g. when the conversation is seen on the remote list again. */
  clearConversationMissing(adminId: string, conversationId: string, expectedVersion: number): Promise<ConversationRecord | undefined>;
  /** Active (not soft-deleted) conversations of one account that have a remote ref, for the sync diff. Local-only conversations have no remote counterpart and are never reported here. */
  listConversationExternalRefs(adminId: string, accountId: string): Promise<Array<{ conversationId: string; externalConversationRef: string; version: number; missingSince?: string; missingCount: number }>>;
  /** Soft-delete the messages of a conversation whose external refs are not in the kept set (message-level diff, used by a later timed sync). Returns the number of messages soft-deleted. */
  softDeleteMessagesNotIn(adminId: string, conversationId: string, externalRefsKept: string[], reason: ConversationDeletedReason): Promise<number>;
  findConversationByExternalRef(adminId: string, accountId: string, externalConversationRef: string): Promise<ConversationRecord | undefined>;
  upsertExternalConversation(input: { adminId: string; accountId: string; externalConversationRef: string; buyerRef: string; buyerDisplayName?: string; buyerAvatarUrl?: string; itemRef?: string; itemTitle?: string; itemImageUrl?: string; tradeRole?: ConversationTradeRole; tradeRoleSource?: ConversationTradeRoleSource; tradeRoleItemRef?: string; itemSellerRef?: string; tradeRoleVerifiedAt?: string; unreadCount?: number; lastMessagePreview?: string; lastMessageAt?: string }): Promise<ConversationRecord>;
  updateConversationTradeRole(input: { adminId: string; conversationId: string; tradeRole: ConversationTradeRole; tradeRoleSource?: ConversationTradeRoleSource; tradeRoleItemRef?: string; itemSellerRef?: string; tradeRoleVerifiedAt?: string }): Promise<ConversationRecord | undefined>;
  listMessages(adminId: string, conversationId: string, query: MessageListQuery): Promise<MessageListResult>;
  getMessage(adminId: string, conversationId: string, messageId: string): Promise<MessageRecord | undefined>;
  listProductKnowledgeBaseMessages(adminId: string, productId: string): Promise<ProductKnowledgeBaseMessageRecord[]>;
  listAutoReplyMessages(adminId: string, conversationId: string, query: AutoReplyMessageListQuery): Promise<AutoReplyMessageListResult>;
  listConversationEvents(adminId: string, conversationId: string, afterCursor: number, limit: number): Promise<ConversationEventRecord[]>;
  findMessageByExternalRef(adminId: string, conversationId: string, externalMessageRef: string): Promise<MessageRecord | undefined>;
  reconcileExternalMessage(input: { adminId: string; conversationId: string; externalMessageRef: string; externalMessageRefAliases?: string[]; senderRole: MessageSenderRole; bodyType: MessageBodyType; source?: MessageRecord['source']; riskFlags?: string[]; traceId?: string }): Promise<{ message: MessageRecord; event?: ConversationEventRecord } | undefined>;
  createConversation(input: { adminId: string; accountId: string; buyerRef: string; buyerDisplayName?: string; buyerAvatarUrl?: string; itemRef?: string; itemTitle?: string; itemImageUrl?: string; tradeRole?: ConversationTradeRole; tradeRoleSource?: ConversationTradeRoleSource; tradeRoleItemRef?: string; itemSellerRef?: string; tradeRoleVerifiedAt?: string; externalConversationRef?: string }): Promise<ConversationRecord>;
  createMessage(input: { adminId: string; conversationId: string; direction: MessageDirection; senderRole: MessageSenderRole; bodyType: MessageBodyType; bodyText?: string; bodyRef?: string; externalMessageRef?: string; externalMessageRefAliases?: string[]; source?: MessageRecord['source']; orderRef?: string; productRef?: string; riskFlags?: string[]; createdAt?: string; traceId?: string }): Promise<{ message: MessageRecord; event: ConversationEventRecord; created?: boolean }>;
  createAutoReplyRun(input: { adminId: string; accountId: string; conversationId: string; inboundMessageId: string; intent: string; decision: AutoReplyDecision; status: AutoReplyRunStatus; riskFlags?: string[]; productId?: string; orderRefs?: string[]; inputDigest: string; contextDigest?: string; replyDigest?: string; senderOutcome?: AutoReplyRunRecord['senderOutcome']; outboundMessageId?: string; failureCode?: string }): Promise<AutoReplyRunRecord>;
  updateAutoReplyRun(id: string, patch: AutoReplyRunUpdate): Promise<AutoReplyRunRecord | undefined>;
  getAutoReplyRun(adminId: string, id: string): Promise<AutoReplyRunRecord | undefined>;
  findAutoReplyRunByInboundMessage(adminId: string, inboundMessageId: string): Promise<AutoReplyRunRecord | undefined>;
  appendAutoReplyRunEvent(input: { runId: string; eventType: string; status: AutoReplyRunStatus; stage: AutoReplyRunStage; accountId: string; payload?: Record<string, unknown>; durationMs?: number; traceId?: string }): Promise<AutoReplyRunEventRecord>;
  listAutoReplyRunEvents(adminId: string, runId: string): Promise<AutoReplyRunEventRecord[]>;
  listAutoReplyRuns(adminId: string, query: AutoReplyRunListQuery): Promise<AutoReplyRunListResult>;
  getAutoReplyRunDetail(adminId: string, runId: string): Promise<AutoReplyRunDetailRecord | undefined>;
  getAutoReplyActivitySummary(adminId: string, query: { accountId?: string; from: string; to: string }): Promise<AutoReplyActivitySummary>;
  markMessagesReadByExternalRef(input: { adminId: string; conversationId: string; externalMessageRef: string; readAt?: string }): Promise<{ messages: MessageRecord[]; events: ConversationEventRecord[] }>;
  markLatestOutgoingRead(input: { adminId: string; conversationId: string; readAt?: string }): Promise<{ messages: MessageRecord[]; events: ConversationEventRecord[] }>;
  enqueueInboundInbox(input: { adminId: string; accountId: string; conversationId: string; inboundMessageId: string; externalConversationRef: string; externalMessageRef: string; sourceEventId?: string; sourceSequence?: number; availableAt?: string }): Promise<{ record: InboundInboxRecord; created: boolean }>;
  getInboundInbox(id: string): Promise<InboundInboxRecord | undefined>;
  claimInboundInbox(input: { workerId: string; limit: number; leaseMs: number }): Promise<InboundInboxRecord[]>;
  heartbeatInboundInbox(input: { id: string; workerId: string; leaseMs: number }): Promise<boolean>;
  ackInboundInbox(input: { id: string; workerId: string }): Promise<boolean>;
  retryInboundInbox(input: { id: string; workerId: string; errorCode: string; errorDigest: string; availableAt: string }): Promise<boolean>;
  deadLetterInboundInbox(input: { id: string; workerId: string; errorCode: string; errorDigest: string }): Promise<boolean>;
  reapExpiredInboundInbox(now?: string): Promise<number>;
  recordInboundQuarantine(input: { accountId: string; reasonCode: string; payloadDigest: string; payloadPreview?: string; payloadSize: number; receivedAt?: string }): Promise<InboundQuarantineRecord>;
  cleanupInboundQuarantine(input: { createdBefore: string; limit?: number }): Promise<number>;
  getAccountProxy(adminId: string, accountId: string): Promise<AccountProxyRecord | undefined>;
  listAccountProxies(adminId: string, accountIds: string[]): Promise<AccountProxyRecord[]>;
  countSharedAccountProxyEndpoints(adminId: string, accountId: string, host: string, port: number): Promise<number>;
  countSharedTailscaleExitNodes(adminId: string, accountId: string, exitNodeIp: string): Promise<number>;
  upsertAccountProxy(input: UpsertAccountProxyInput): Promise<AccountProxyRecord>;
  recordAccountProxyCheck(input: RecordAccountProxyCheckInput): Promise<AccountProxyRecord | undefined>;
  /** Stage 5 M1: auto-listing drafts (migration 086). All methods enforce the admin's account scope; get/list return undefined/empty outside scope. */
  createListingDraft(input: { adminId: string; accountId: string; holdForUpload?: boolean; prompt: ListingPrompt; referenceSummary?: ListingReferenceSummary }): Promise<ListingDraftRecord>;
  getListingDraft(adminId: string, draftId: string): Promise<ListingDraftRecord | undefined>;
  listListingDrafts(adminId: string, query: ListingDraftListQuery): Promise<ListingDraftListResult>;
  /** Drafts still waiting for generation, oldest first, for the worker. */
  listGeneratingListingDrafts(limit: number): Promise<ListingDraftRecord[]>;
  getGeneratingListingDraft(draftId: string): Promise<ListingDraftRecord | undefined>;
  /** Return the leased generation version, or undefined if busy or no longer generating. */
  claimListingDraftForGeneration(draftId: string, leaseMs: number): Promise<number | undefined>;
  updateListingDraft(input: ListingDraftUpdate): Promise<ListingDraftRecord | undefined>;
  /** Atomically move a 'draft' (or 'ready') draft to 'publishing'. Returns false when the draft is in any other status — this is the double-publish guard. */
  claimListingDraftForPublish(adminId: string, draftId: string, expectedVersion: number): Promise<ListingDraftRecord | undefined>;
  addListingDraftImage(input: { adminId: string; draftId: string; storageKey?: string; source: ListingDraftImageSource; isCover?: boolean; sourceUrl?: string; sourceSeller?: string; generationPrompt?: string; checksum?: string; mimeType?: string; sortOrder?: number }): Promise<ListingDraftImageRecord>;
  listListingDraftImages(adminId: string, draftId: string): Promise<ListingDraftImageRecord[]>;
  updateListingDraftImage(input: { adminId: string; draftId: string; imageId: string; patch: { isCover?: boolean; sortOrder?: number; storageKey?: string; checksum?: string; generationPrompt?: string; mimeType?: string } }): Promise<ListingDraftImageRecord | undefined>;
  /** Published-draft count for one account since dayStart (ISO), for the D-15 daily cap. */
  countListingDraftsPublishedSince(adminId: string, accountId: string, dayStart: string): Promise<number>;
  /** published_at of the most recent published draft for one account, for the ≥60s publish interval. */
  getLastListingPublishAt(adminId: string, accountId: string): Promise<string | undefined>;
  /**
   * Stage 7 N-1: publish idempotency keys (migration 088). claim() is the
   * single atomic decision point (row lock in Postgres): a fresh key is
   * claimed `in_progress`; the same key + same fingerprint replays a
   * `completed` row inside its TTL, reports `in_progress` while a duplicate
   * is still running inside its lease, reports `conflict` when the same key
   * carries a different fingerprint, and reclaims a `failed` row or any
   * row past expires_at. `now` is ISO; leaseMs bounds the in-progress
   * lease, ttlMs bounds the completed replay window.
   */
  claimListingPublishIdempotency(input: { adminId: string; draftId: string; idempotencyKey: string; requestFingerprint: string; leaseMs: number; ttlMs: number; now: string }): Promise<ClaimPublishIdempotencyResult>;
  /** Mark a claimed key `completed` with the stored publish result (replayable until expires_at = now + ttlMs). */
  completeListingPublishIdempotency(input: { adminId: string; draftId: string; idempotencyKey: string; result: PublishIdempotencyResult; ttlMs: number; now: string }): Promise<PublishIdempotencyRecord | undefined>;
  /** Mark a claimed key `failed` (guard rejected the request before any MTOP call); a failed key is reclaimable on the next attempt. */
  failListingPublishIdempotency(input: { adminId: string; draftId: string; idempotencyKey: string }): Promise<PublishIdempotencyRecord | undefined>;
  /**
   * Stage 7 B (message-level diff): soft-delete the messages of a
   * conversation whose external refs are not in the kept set AND whose
   * timestamps are strictly inside a complete remote window. Keep both
   * boundaries and any message known through an alias. A changed conversation
   * invalidates the snapshot.
   */
  softDeleteMessagesNotInSince(adminId: string, conversationId: string, externalRefsKept: string[], since: string, reason: ConversationDeletedReason, window: { before: string; expectedVersion: number }): Promise<number>;
  /**
   * Stage 7 D-18 (180-day message retention): messages older than the
   * cutoff, oldest first, across all accounts (system worker scope, no
   * admin scoping — the worker is not acting for one admin). Includes
   * already soft-deleted messages: they follow the same 180-day rule and
   * their archive records keep deleted_at/deleted_reason.
   */
  listExpiredMessages(input: { createdBefore: string; limit?: number; excludeIds?: string[] }): Promise<MessageArchiveRecord['payload'][]>;
  /** Commit the index and remove the unchanged source in one transaction after upload. */
  archiveMessageIfUnchanged(row: MessageArchiveRecord, createdBefore: string): Promise<boolean>;
  /** Archive records of one admin's accounts, newest archived first (queryable audit trail for the retention sweep). */
  listMessageArchives(adminId: string, input: { accountId?: string; limit?: number }): Promise<MessageArchiveRecord[]>;
  /** One archive record, scope-checked. */
  getMessageArchive(adminId: string, archiveId: string): Promise<MessageArchiveRecord | undefined>;
  /**
   * Restore a message from its archive payload (re-inserts the message row
   * with its original id). Returns undefined when the archive is missing,
   * out of scope, or the message already exists (a restore never duplicates
   * a live row). The archive row is kept and stamped restored_at.
   */
  restoreMessageArchive(adminId: string, archiveId: string): Promise<MessageRecord | undefined>;
}
