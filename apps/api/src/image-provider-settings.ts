import { decryptCredentialValueWithLegacyFallback } from './credential-crypto.js';
import type { CredentialRefRecord, Store } from './domain.js';
import { ServiceError } from './services.js';
import type { ApiKeyCredentialService } from './credential-store.js';
import { listProviderModels, ModelProviderError } from './model-provider.js';

/**
 * Stage 6 M2 — image-provider settings (OVERALL_PLAN D-11, AUTO_LISTING_DESIGN
 * §3.3/§6). One OpenAI-compatible image config per account (baseUrl +
 * apiKey + model), decoupled from the text Provider: text may use model A
 * while images use model B.
 *
 * Storage reuses the existing credential system — credential refs with
 * purpose 'image_model_client' (migration 087 widened the CHECK), encrypted
 * with the same master key via ApiKeyCredentialService. No new key
 * management is invented here. Unlike the text provider there is no
 * primary/backup failover: a single image provider per account; a failed
 * generation degrades to "upload your own photo" instead of failing over
 * to a second paid provider.
 */

export interface ImageProviderConfigView {
  id?: string;
  accountId: string;
  provider: string;
  alias: string;
  label?: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  status: CredentialRefRecord['status'];
  version: number;
  fingerprint?: string;
  apiKeyConfigured: boolean;
  apiKeyHint?: string;
  createdAt?: string;
  updatedAt?: string;
  canReveal: false;
}

export interface ImageProviderConfigInput {
  adminId: string;
  accountId: string;
  configId?: string;
  provider: string;
  alias?: string;
  label?: string;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  apiKey?: string;
  expectedVersion?: number;
  requestId: string;
  traceId: string;
}

export interface ImageProviderResolvedConfig extends ImageProviderConfigView {
  apiKey: string;
}

type Audit = (input: { actorId: string; action: string; targetRef?: string; requestId: string; traceId: string; payload: unknown; accountId?: string }) => Promise<string>;

const DEFAULT_TIMEOUT_MS = 60_000;

export class ImageProviderSettingsService {
  constructor(
    private readonly store: Store,
    private readonly credentials: ApiKeyCredentialService,
    private readonly encryptionKey: string,
    private readonly audit: Audit,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly legacyFallbackEnabled = true,
  ) {}

  async get(input: { adminId: string; accountId: string }): Promise<ImageProviderConfigView | undefined> {
    if (!(await this.store.hasAccountScope(input.adminId, input.accountId))) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    const refs = await this.store.listCredentialRefs(input.adminId, input.accountId);
    const ref = refs.find((item) => item.kind === 'api_key' && item.purpose === 'image_model_client' && item.status === 'active');
    return ref ? toView(ref) : undefined;
  }

  async save(input: ImageProviderConfigInput): Promise<ImageProviderConfigView> {
    const normalized = normalizeInput(input);
    // N-6: server-side minimum length, matching the frontend (new config
    // requires >= 8 chars). Without this, a direct API call could store a
    // 2-char key whose hint used to leak the full key (see maskApiKey).
    if (normalized.apiKey && normalized.apiKey.length < 8) throw new ServiceError(422, 'VALIDATION_FAILED', 'API Key 长度至少 8 位');
    if (!(await this.store.hasAccountScope(input.adminId, input.accountId))) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    const current = input.configId ? await this.store.getCredentialRef(input.adminId, input.configId) : undefined;
    if (input.configId && (!current || current.accountId !== input.accountId || current.purpose !== 'image_model_client')) throw new ServiceError(404, 'NOT_FOUND', '图片模型配置不存在');
    const existing = await this.get({ adminId: input.adminId, accountId: input.accountId });
    if (!current && existing) throw new ServiceError(409, 'CONFLICT', '该账号已配置图片模型，请编辑已有配置');

    const metadata = metadataFor(normalized, current?.metadata);
    let saved: CredentialRefRecord;
    if (!current) {
      if (!normalized.apiKey) throw new ServiceError(422, 'VALIDATION_FAILED', 'apiKey is required for a new image provider configuration');
      saved = await this.credentials.create({
        adminId: input.adminId,
        accountId: input.accountId,
        provider: normalized.provider,
        alias: normalized.alias,
        label: normalized.label,
        apiKey: normalized.apiKey,
        metadata,
        purpose: 'image_model_client',
        requestId: input.requestId,
        traceId: input.traceId,
      });
    } else {
      if (!Number.isInteger(input.expectedVersion) || input.expectedVersion! < 1) throw new ServiceError(422, 'VALIDATION_FAILED', 'expectedVersion must be a positive integer');
      saved = await this.credentials.update({
        adminId: input.adminId,
        credentialId: current.id,
        expectedVersion: input.expectedVersion!,
        provider: normalized.provider,
        alias: normalized.alias,
        label: normalized.label,
        metadata,
        requestId: input.requestId,
        traceId: input.traceId,
      });
      if (normalized.apiKey) {
        saved = await this.credentials.rotate({ adminId: input.adminId, credentialId: saved.id, expectedVersion: saved.version, apiKey: normalized.apiKey, requestId: input.requestId, traceId: input.traceId });
      }
    }
    await this.audit({ actorId: input.adminId, action: 'settings.image_provider.saved', targetRef: saved.id, requestId: input.requestId, traceId: input.traceId, payload: { provider: normalized.provider, model: normalized.model, baseUrl: normalized.baseUrl, timeoutMs: normalized.timeoutMs, version: saved.version }, accountId: saved.accountId });
    return toView(saved);
  }

  /** Connectivity test only: lists the provider's models (GET {baseUrl}/models). No image is generated, so testing costs nothing. */
  async test(input: ImageProviderConfigInput): Promise<{ ok: true; provider: string; model: string; latencyMs: number; models: Array<{ id: string }> }> {
    const normalized = normalizeInput(input);
    if (!(await this.store.hasAccountScope(input.adminId, input.accountId))) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    const secret = await this.resolveSecret(input.adminId, input.accountId, input.configId, normalized.apiKey);
    const started = Date.now();
    try {
      const models = await listProviderModels({ baseUrl: normalized.baseUrl, apiKey: secret, timeoutMs: normalized.timeoutMs, fetchImpl: this.fetchImpl });
      return { ok: true, provider: normalized.provider, model: normalized.model, latencyMs: Date.now() - started, models };
    } catch (error) {
      if (error instanceof ModelProviderError) {
        const statusCode = error.code === 'MODEL_PROVIDER_BASE_URL_REQUIRED' || error.code === 'MODEL_PROVIDER_INVALID_URL' ? 422 : 502;
        throw new ServiceError(statusCode, error.code, error.message);
      }
      throw new ServiceError(502, 'EXTERNAL_TIMEOUT', error instanceof Error ? error.message : '图片模型连接失败，请检查 Base URL、API Key 或网络');
    }
  }

  /** Resolved config with the decrypted key, for the generation path. Returns undefined when nothing is configured. */
  async resolve(input: { adminId: string; accountId: string }): Promise<ImageProviderResolvedConfig | undefined> {
    if (!(await this.store.hasAccountScope(input.adminId, input.accountId))) return undefined;
    const refs = await this.store.listCredentialRefs(input.adminId, input.accountId);
    const ref = refs.find((item) => item.kind === 'api_key' && item.purpose === 'image_model_client' && item.status === 'active');
    if (!ref) return undefined;
    const secret = await this.store.getCredentialRefSecret(input.adminId, ref.id);
    if (!secret) return undefined;
    return { ...toView(ref), apiKey: decryptCredentialValueWithLegacyFallback(secret.secretCiphertext, this.encryptionKey, this.legacyFallbackEnabled) };
  }

  private async resolveSecret(adminId: string, accountId: string, configId: string | undefined, provided: string | undefined): Promise<string> {
    if (provided?.trim()) return provided.trim();
    if (!configId) throw new ServiceError(422, 'VALIDATION_FAILED', 'apiKey is required');
    const secret = await this.store.getCredentialRefSecret(adminId, configId);
    if (!secret || secret.ref.accountId !== accountId || secret.ref.status !== 'active' || secret.ref.purpose !== 'image_model_client') throw new ServiceError(404, 'NOT_FOUND', '图片模型配置不存在');
    return decryptCredentialValueWithLegacyFallback(secret.secretCiphertext, this.encryptionKey, this.legacyFallbackEnabled);
  }
}

function normalizeInput(input: ImageProviderConfigInput) {
  const provider = input.provider.trim();
  const alias = input.alias?.trim() || 'image';
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const model = input.model.trim();
  const timeoutMs = Number.isFinite(input.timeoutMs) && (input.timeoutMs ?? 0) > 0 ? Math.min(Math.max(Math.trunc(input.timeoutMs!), 10_000), 120_000) : DEFAULT_TIMEOUT_MS;
  if (!provider || !model) throw new ServiceError(422, 'VALIDATION_FAILED', 'provider and model are required');
  return { ...input, provider, alias, baseUrl, model, timeoutMs, apiKey: input.apiKey?.trim() || undefined };
}

function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { throw new ServiceError(422, 'VALIDATION_FAILED', 'baseUrl must be a valid http(s) URL'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ServiceError(422, 'VALIDATION_FAILED', 'baseUrl must use http or https');
  return parsed.toString().replace(/\/+$/, '');
}

function metadataFor(input: { baseUrl: string; model: string; timeoutMs: number; apiKey?: string }, previous: Record<string, string> = {}): Record<string, string> {
  return {
    ...previous,
    baseUrl: input.baseUrl,
    model: input.model,
    timeoutMs: String(input.timeoutMs),
    ...(input.apiKey ? { apiKeyHint: maskApiKey(input.apiKey) } : {}),
  };
}

function toView(ref: CredentialRefRecord): ImageProviderConfigView {
  return {
    id: ref.id,
    accountId: ref.accountId,
    provider: ref.provider,
    alias: ref.alias,
    label: ref.label,
    baseUrl: ref.metadata.baseUrl ?? '',
    model: ref.metadata.model ?? '',
    timeoutMs: Number(ref.metadata.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    status: ref.status,
    version: ref.version,
    fingerprint: ref.fingerprint,
    apiKeyConfigured: true,
    apiKeyHint: ref.metadata.apiKeyHint || `••••${ref.fingerprint.slice(-4)}`,
    createdAt: ref.createdAt,
    updatedAt: ref.updatedAt,
    canReveal: false,
  };
}

function maskApiKey(value: string): string {
  const key = value.trim();
  if (!key) return '';
  // N-6: short keys must never leak plaintext in apiKeyHint. Keys of 8
  // chars or fewer are fully masked (same length, all asterisks); longer
  // keys keep first/last up to 4 chars visible with the middle masked.
  if (key.length <= 8) return '*'.repeat(key.length);
  const visibleEach = Math.min(4, Math.max(1, Math.floor((key.length - 1) / 2)));
  const middleLength = key.length - visibleEach * 2;
  return `${key.slice(0, visibleEach)}${'*'.repeat(middleLength)}${key.slice(-visibleEach)}`;
}
