/**
 * Stage 6 M2 — image provider settings API (one OpenAI-compatible image
 * config per account, for auto-listing AI images). Mirrors the OpenAI
 * settings API shape; the secret never comes back from the server.
 */

interface Transport {
  get<T>(path: string): Promise<T>;
  post?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  patch?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
}

interface ApiEnvelope<T> { success: boolean; data: T | null; message?: string | null; error?: { code?: string } }

function unwrap<T>(payload: T | ApiEnvelope<T>): T {
  if (payload && typeof payload === 'object' && 'success' in payload && 'data' in payload) {
    const envelope = payload as ApiEnvelope<T>;
    if (!envelope.success || envelope.data === null) throw new Error(envelope.message ?? envelope.error?.code ?? 'IMAGE_PROVIDER_REQUEST_FAILED');
    return envelope.data;
  }
  return payload as T;
}

function requirePost(transport: Transport) { if (!transport.post) throw new Error('IMAGE_PROVIDER_MUTATION_UNAVAILABLE'); return transport.post.bind(transport); }
function requirePatch(transport: Transport) { if (!transport.patch) throw new Error('IMAGE_PROVIDER_MUTATION_UNAVAILABLE'); return transport.patch.bind(transport); }
function idempotency(prefix: string): string { return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }

export interface ImageProviderConfigVM {
  id?: string;
  accountId: string;
  provider: string;
  alias: string;
  label?: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  status: 'active' | 'disabled' | 'revoked';
  version: number;
  fingerprint?: string;
  apiKeyConfigured: boolean;
  apiKeyHint?: string;
  createdAt?: string;
  updatedAt?: string;
  canReveal: false;
}

export interface ImageProviderSaveInput {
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
}

export interface ImageProviderSettingsApi {
  get(accountId: string): Promise<{ accountId: string; config: ImageProviderConfigVM | null }>;
  save(input: ImageProviderSaveInput): Promise<ImageProviderConfigVM>;
  test(input: ImageProviderSaveInput): Promise<{ ok: true; provider: string; model: string; latencyMs: number; models: Array<{ id: string }> }>;
}

export function createImageProviderSettingsApi(transport: Transport): ImageProviderSettingsApi {
  return {
    async get(accountId) {
      const params = new URLSearchParams({ accountId });
      return unwrap(await transport.get<{ accountId: string; config: ImageProviderConfigVM | null } | ApiEnvelope<{ accountId: string; config: ImageProviderConfigVM | null }>>(`/api/v1/settings/image-provider?${params.toString()}`));
    },
    async save(input) {
      const method = input.configId ? requirePatch(transport) : requirePost(transport);
      return unwrap(await method<ImageProviderConfigVM | ApiEnvelope<ImageProviderConfigVM>>('/api/v1/settings/image-provider', input, { headers: { 'Idempotency-Key': idempotency('image-provider-settings') } }));
    },
    async test(input) {
      const post = requirePost(transport);
      return unwrap(await post<{ ok: true; provider: string; model: string; latencyMs: number; models: Array<{ id: string }> } | ApiEnvelope<{ ok: true; provider: string; model: string; latencyMs: number; models: Array<{ id: string }> }>>('/api/v1/settings/image-provider/test', input));
    },
  };
}

export function createMockImageProviderSettingsApi(): ImageProviderSettingsApi {
  const rows = new Map<string, ImageProviderConfigVM>();
  return {
    async get(accountId) {
      const config = [...rows.values()].find((item) => item.accountId === accountId) ?? null;
      return { accountId, config };
    },
    async save(input) {
      const current = input.configId ? rows.get(input.configId) : undefined;
      if (current && current.version !== input.expectedVersion) throw new Error('版本冲突');
      if (!current && [...rows.values()].some((item) => item.accountId === input.accountId)) throw new Error('该账号已配置图片模型');
      const timestamp = new Date().toISOString();
      const value: ImageProviderConfigVM = {
        id: current?.id ?? `image_${Date.now()}`,
        accountId: input.accountId,
        provider: input.provider,
        alias: input.alias ?? 'image',
        label: input.label,
        baseUrl: input.baseUrl,
        model: input.model,
        timeoutMs: input.timeoutMs ?? 60_000,
        status: 'active',
        version: current ? current.version + 1 : 1,
        fingerprint: current?.fingerprint ?? 'mock-fingerprint',
        apiKeyConfigured: true,
        apiKeyHint: input.apiKey ? maskApiKey(input.apiKey) : current?.apiKeyHint ?? maskApiKey('mock-api-key'),
        createdAt: current?.createdAt ?? timestamp,
        updatedAt: timestamp,
        canReveal: false,
      };
      rows.set(value.id!, value);
      return value;
    },
    async test(input) {
      return { ok: true, provider: input.provider, model: input.model, latencyMs: 12, models: [{ id: input.model }] };
    },
  };
}

function maskApiKey(value: string): string {
  const key = value.trim();
  if (!key) return '';
  const visibleEach = Math.min(4, Math.max(1, Math.floor((key.length - 1) / 2)));
  const middleLength = Math.max(1, key.length - visibleEach * 2);
  return `${key.slice(0, visibleEach)}${'*'.repeat(middleLength)}${key.slice(-visibleEach)}`;
}
