import { describe, expect, it } from 'vitest';
import { createMockAutoListingApi, toAutoListingError } from './api';
import type { ListingDraftVM } from './types';

function seedDraft(): ListingDraftVM {
  return {
    id: 'draft-seed-1',
    accountId: 'acc-1',
    promptText: '9成新耳机',
    imageMode: 'own',
    title: '耳机',
    description: '9成新耳机',
    priceMinor: 150000,
    warnings: [],
    status: 'draft',
    generationVersion: 1,
    imageGenerationCount: 0,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
    images: [{ id: 'img-1', source: 'own', isCover: true, sortOrder: 0, createdAt: '2026-12-26T00:00:00.000Z' }],
  };
}

describe('toAutoListingError', () => {
  it('maps the publish guard codes to human-readable messages', () => {
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'REFERENCE_IMAGE_BLOCKED' } } }).message).toContain('参考图禁止上架');
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'PRICE_DEVIATION_BLOCKED' } } }).message).toContain('±50%');
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'DAILY_LIMIT_REACHED' } } }).message).toContain('10 件');
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'PUBLISH_TOO_SOON' } } }).retryable).toBe(true);
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'DRAFT_VERSION_CONFLICT' } } }).message).toContain('刷新');
    expect(toAutoListingError({ status: 404, payload: { error: { code: 'NOT_FOUND' } } }).message).toContain('不存在');
  });

  it('treats a missing model provider as a settings problem, not retryable', () => {
    const mapped = toAutoListingError({ status: 500, payload: { error: { code: 'MODEL_PROVIDER_NOT_CONFIGURED' } } });
    expect(mapped.retryable).toBe(false);
    expect(mapped.message).toContain('模型');
  });

  it('maps the stage 6 image codes to actionable messages', () => {
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'IMAGE_PROVIDER_NOT_CONFIGURED' } } }).message).toContain('未配置图片模型');
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'IMAGE_PROVIDER_NOT_CONFIGURED' } } }).retryable).toBe(false);
    expect(toAutoListingError({ status: 502, payload: { error: { code: 'IMAGE_PROVIDER_AUTH_FAILED' } } }).message).toContain('API Key');
    expect(toAutoListingError({ status: 502, payload: { error: { code: 'IMAGE_PROVIDER_QUOTA_EXCEEDED' } } }).message).toContain('配额不足');
    expect(toAutoListingError({ status: 502, payload: { error: { code: 'IMAGE_PROVIDER_TIMEOUT' } } }).retryable).toBe(true);
    expect(toAutoListingError({ status: 502, payload: { error: { code: 'IMAGE_PROVIDER_EMPTY' } } }).message).toContain('未返回图片');
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'IMAGE_BUDGET_EXCEEDED' } } }).message).toContain('6 张');
    expect(toAutoListingError({ status: 409, payload: { error: { code: 'IMAGE_NOT_REGENERABLE' } } }).message).toContain('AI 生成图');
  });
});

describe('createMockAutoListingApi', () => {
  it('generates a draft, then publishes it once and blocks the second publish', async () => {
    const api = createMockAutoListingApi();
    const draft = await api.generate({ accountId: 'acc-1', promptText: '9成新耳机', imageMode: 'own', images: [{ filename: 'a.jpg', contentType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AAA' }] });
    expect(draft.status).toBe('draft');
    const result = await api.publish(draft.id);
    expect(result.itemUrl).toContain('goofish.com/item');
    expect(result.draft.status).toBe('published');
    await expect(api.publish(draft.id)).rejects.toMatchObject({ payload: { error: { code: 'DRAFT_ALREADY_PUBLISHED' } } });
  });

  it('blocks a reference-only draft from publishing', async () => {
    const referenceDraft: ListingDraftVM = { ...seedDraft(), images: [{ id: 'img-ref', source: 'reference', isCover: true, sortOrder: 0, createdAt: '2026-12-26T00:00:00.000Z' }] };
    const api = createMockAutoListingApi([referenceDraft]);
    await expect(api.publish(referenceDraft.id)).rejects.toMatchObject({ payload: { error: { code: 'REFERENCE_IMAGE_BLOCKED' } } });
  });

  it('enforces optimistic versioning on updateDraft (only regenerate bumps the version)', async () => {
    const api = createMockAutoListingApi([seedDraft()]);
    const updated = await api.updateDraft('draft-seed-1', { title: '新标题' }, { expectedGenerationVersion: 1 });
    expect(updated.title).toBe('新标题');
    expect(updated.generationVersion).toBe(1);
    // A stale writer that still holds the pre-regenerate version (2) conflicts.
    await expect(api.updateDraft('draft-seed-1', { title: '旧版本' }, { expectedGenerationVersion: 2 })).rejects.toMatchObject({ payload: { error: { code: 'DRAFT_VERSION_CONFLICT' } } });
    // The same version still edits after a plain save, mirroring the server.
    const again = await api.updateDraft('draft-seed-1', { title: '再改一次' }, { expectedGenerationVersion: 1 });
    expect(again.title).toBe('再改一次');
  });

  it('updates the manual reference summary', async () => {
    const api = createMockAutoListingApi([seedDraft()]);
    const updated = await api.updateReference('draft-seed-1', { links: ['https://www.goofish.com/item?id=1082899415753'], referencePriceMinor: 149900 });
    expect(updated.referenceSummary?.source).toBe('manual');
    expect(updated.referenceSummary?.referencePriceMinor).toBe(149900);
  });

  it('regenerates one AI image in place and appends one without an imageId', async () => {
    const aiDraft: ListingDraftVM = { ...seedDraft(), imageMode: 'ai', images: [
      { id: 'img-ai-1', source: 'ai', isCover: true, checksum: 'aaa', sortOrder: 0, createdAt: '2026-12-26T00:00:00.000Z' },
      { id: 'img-ai-2', source: 'ai', isCover: false, checksum: 'bbb', sortOrder: 1, createdAt: '2026-12-26T00:00:00.000Z' },
    ] };
    const api = createMockAutoListingApi([aiDraft]);
    const replaced = await api.regenerateImage('draft-seed-1', 'img-ai-2');
    expect(replaced.imageGenerationCount).toBe(1);
    expect(replaced.images.find((image) => image.id === 'img-ai-2')?.checksum).not.toBe('bbb');
    expect(replaced.images.find((image) => image.id === 'img-ai-1')?.checksum).toBe('aaa');
    expect(replaced.title).toBe('耳机');
    const appended = await api.regenerateImage('draft-seed-1');
    expect(appended.images).toHaveLength(3);
    expect(appended.images[2]?.source).toBe('ai');
    expect(appended.imageGenerationCount).toBe(2);
  });

  it('refuses to regenerate an own image and enforces the 6-image budget', async () => {
    const api = createMockAutoListingApi([seedDraft()]);
    await expect(api.regenerateImage('draft-seed-1', 'img-1')).rejects.toMatchObject({ payload: { error: { code: 'IMAGE_NOT_REGENERABLE' } } });
    const aiDraft: ListingDraftVM = { ...seedDraft(), imageMode: 'ai', imageGenerationCount: 6, images: [
      { id: 'img-ai-1', source: 'ai', isCover: true, checksum: 'aaa', sortOrder: 0, createdAt: '2026-12-26T00:00:00.000Z' },
    ] };
    const capped = createMockAutoListingApi([aiDraft]);
    await expect(capped.regenerateImage('draft-seed-1', 'img-ai-1')).rejects.toMatchObject({ payload: { error: { code: 'IMAGE_BUDGET_EXCEEDED' } } });
  });
});
