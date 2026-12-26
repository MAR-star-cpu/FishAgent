export type ListingDraftStatus = 'generating' | 'draft' | 'ready' | 'publishing' | 'publish_unknown' | 'published' | 'failed' | 'archived';
export type ListingDraftImageSource = 'own' | 'ai' | 'reference';

export interface ListingDraftImageVM {
  id: string;
  source: ListingDraftImageSource;
  isCover: boolean;
  sourceUrl?: string;
  sourceSeller?: string;
  checksum?: string;
  mimeType?: string;
  sortOrder: number;
  createdAt: string;
  /** Loaded lazily from GET .../images/:imageId (data URL). */
  dataUrl?: string;
}

export interface ListingReferenceSummaryVM {
  source: 'manual';
  links: string[];
  itemIds: string[];
  referencePriceMinor?: number;
  medianMinor?: number;
  count: number;
  capturedAt: string;
}

export interface ListingDraftVM {
  id: string;
  accountId: string;
  promptText: string;
  imageMode: 'own' | 'ai' | 'mixed';
  title?: string;
  sellingPoints?: string[];
  description?: string;
  priceMinor?: number;
  originalPriceMinor?: number;
  priceReason?: string;
  categoryCode?: string;
  referenceSummary?: ListingReferenceSummaryVM;
  warnings: string[];
  status: ListingDraftStatus;
  publishProductId?: string;
  externalProductRef?: string;
  publishedAt?: string;
  errorCode?: string;
  errorMessage?: string;
  generationVersion: number;
  /** Stage 6 M2: AI image generation attempts used (initial + retries). Cap is 6 per draft. */
  imageGenerationCount: number;
  createdAt: string;
  updatedAt: string;
  images: ListingDraftImageVM[];
}

export interface ListingDraftGenerateInput {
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
  images?: Array<{ filename: string; contentType: string; dataUrl: string }>;
}

export interface ListingDraftPatch {
  title?: string;
  sellingPoints?: string[];
  description?: string;
  priceMinor?: number;
  originalPriceMinor?: number | null;
  priceReason?: string;
  categoryCode?: string;
  imagePatch?: { imageId: string; isCover?: boolean; sortOrder?: number };
}

export interface ListingDraftPublishInput {
  expectedGenerationVersion?: number;
  specOverrides?: Array<{ propertyId: string; propertyName: string; text: string; catId: string; catName: string; channelCatId: string }>;
  imageIds?: string[];
  confirmPriceDeviation?: boolean;
  categoryCode?: string;
  postageMode?: 'free' | 'distance' | 'fixed' | 'none';
  postageMinor?: number;
  location?: string;
}

export interface ListingDraftPublishResult {
  draft: ListingDraftVM;
  productId: string;
  itemId: string;
  itemUrl: string;
  priceMinor: number;
  imageCount: number;
}

export interface ListingDraftsPageVM {
  items: ListingDraftVM[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
