import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createImageProviderSettingsApi, createMockImageProviderSettingsApi } from '../image-provider-api';
import { ImageProviderPanel } from './ImageProviderPanel';

const settingsDir = dirname(fileURLToPath(import.meta.url));

describe('image provider settings api (mock)', () => {
  it('starts unconfigured, saves one config per account, and never returns the secret', async () => {
    const api = createMockImageProviderSettingsApi();
    expect((await api.get('acc-1')).config).toBeNull();

    const saved = await api.save({ accountId: 'acc-1', provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model', apiKey: 'sk-image-secret-123456' });
    expect(saved.id).toBeTruthy();
    expect(saved.version).toBe(1);
    expect(saved.apiKeyConfigured).toBe(true);
    expect(saved.apiKeyHint).toBeTruthy();
    expect(saved.apiKeyHint).not.toContain('sk-image-secret-123456');
    expect(JSON.stringify(saved)).not.toContain('sk-image-secret-123456');

    const loaded = (await api.get('acc-1')).config;
    expect(loaded?.model).toBe('provider-image-model');
    expect(loaded?.baseUrl).toBe('https://images.example.com/v1');
  });

  it('rejects a second config for the same account and a stale version on update', async () => {
    const api = createMockImageProviderSettingsApi();
    const saved = await api.save({ accountId: 'acc-1', provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model', apiKey: 'sk-image-secret-123456' });
    await expect(api.save({ accountId: 'acc-1', provider: 'openai-compatible', baseUrl: 'https://other.example.com/v1', model: 'other-model', apiKey: 'sk-other-secret-123456' })).rejects.toThrow('该账号已配置图片模型');
    await expect(api.save({ accountId: 'acc-1', configId: saved.id, expectedVersion: 99, provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model' })).rejects.toThrow('版本冲突');

    const updated = await api.save({ accountId: 'acc-1', configId: saved.id, expectedVersion: saved.version, provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model-v2' });
    expect(updated.version).toBe(2);
    expect(updated.model).toBe('provider-image-model-v2');
    // A different account is independent.
    expect((await api.get('acc-2')).config).toBeNull();
  });

  it('connectivity test reports ok without generating an image', async () => {
    const api = createMockImageProviderSettingsApi();
    const result = await api.test({ accountId: 'acc-1', provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model', apiKey: 'sk-image-secret-123456' });
    expect(result.ok).toBe(true);
    expect(result.provider).toBe('openai-compatible');
    expect(result.model).toBe('provider-image-model');
    expect(result.models).toEqual([{ id: 'provider-image-model' }]);
  });
});

describe('image provider settings api (transport adapter)', () => {
  it('calls the image-provider routes and sends an Idempotency-Key on save', async () => {
    const seen: Array<{ method: string; path: string; headers?: Record<string, string> }> = [];
    const transport = {
      async get<T>(path: string): Promise<T> { seen.push({ method: 'GET', path }); return { success: true, data: { accountId: 'acc-1', config: null } } as T; },
      async post<T>(path: string, _body?: unknown, init?: RequestInit): Promise<T> { seen.push({ method: 'POST', path, headers: init?.headers as Record<string, string> }); return { success: true, data: { ok: true, provider: 'openai-compatible', model: 'provider-image-model', latencyMs: 12, models: [{ id: 'provider-image-model' }] } } as T; },
      async patch<T>(path: string, _body?: unknown, init?: RequestInit): Promise<T> { seen.push({ method: 'PATCH', path, headers: init?.headers as Record<string, string> }); return { success: true, data: { id: 'cfg-1', accountId: 'acc-1', provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model', timeoutMs: 60_000, status: 'active', version: 2, apiKeyConfigured: true, canReveal: false } } as T; },
    };
    const api = createImageProviderSettingsApi(transport);
    await api.get('acc-1');
    expect(seen[0]).toEqual({ method: 'GET', path: '/api/v1/settings/image-provider?accountId=acc-1' });
    await api.save({ accountId: 'acc-1', provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model', apiKey: 'sk-image-secret-123456' });
    expect(seen[1].method).toBe('POST');
    expect(seen[1].path).toBe('/api/v1/settings/image-provider');
    expect(seen[1].headers?.['Idempotency-Key']).toMatch(/^image-provider-settings-/);
    const tested = await api.test({ accountId: 'acc-1', provider: 'openai-compatible', baseUrl: 'https://images.example.com/v1', model: 'provider-image-model' });
    expect(tested.ok).toBe(true);
    expect(seen[2]).toEqual({ method: 'POST', path: '/api/v1/settings/image-provider/test', headers: undefined });
  });
});

describe('ImageProviderPanel', () => {
  it('renders the loading state on first paint', () => {
    const html = renderToStaticMarkup(createElement(ImageProviderPanel, { accountId: 'acc-1', api: createMockImageProviderSettingsApi() }));
    expect(html).toContain('正在读取图片模型配置');
    expect(html).toContain('data-testid="image-provider-panel"');
  });

  it('states the unconfigured fallback, the new-goods honesty rule, and that testing generates no image', () => {
    const source = readFileSync(join(settingsDir, 'ImageProviderPanel.tsx'), 'utf8');
    expect(source).toContain('当前账号未配置图片模型');
    expect(source).toContain('未配置时自动上架照常生成文案');
    expect(source).toContain('AI 图仅适用于全新、标准化的商品');
    expect(source).toContain('测试不生成图片，不计费');
    expect(source).toContain('单草稿生图上限 6 张');
    expect(source).toContain('API Key（留空则保持不变）');
    expect(source).toContain('apiKeyHint');
    // The panel never renders the raw key: it only ever shows the masked hint.
    expect(source).not.toMatch(/\{config\.apiKey\}/);
  });
});
