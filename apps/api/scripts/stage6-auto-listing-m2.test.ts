import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { MemoryObjectStorage } from '../src/object-storage.js';
import { ProductService, ServiceError } from '../src/services.js';
import { ProductPublishService } from '../src/product-publish.js';
import type { MtopResult, XianyuMtopClient } from '../src/xianyu-mtop.js';
import type { ModelClient } from '../src/model-client.js';
import { ApiKeyCredentialService } from '../src/credential-store.js';
import { OpenAISettingsService } from '../src/openai-settings.js';
import { ImageProviderSettingsService } from '../src/image-provider-settings.js';
import {
  AUTO_LISTING_IMAGE_BUDGET,
  ListingDraftService,
} from '../src/auto-listing.js';
import {
  ImageGenerationError,
  buildImagePrompts,
  generateImage,
  isNonNewCondition,
} from '../src/image-generation.js';

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG = Buffer.from(TINY_PNG_BASE64, 'base64');

const ok = (response: Record<string, unknown>): MtopResult => ({ success: true, accountInvalid: false, cookieHeader: 'redacted', response });

function modelClient(content: string): ModelClient {
  return { model: 'model-x', async complete() { return { content, model: 'model-x' }; } } as unknown as ModelClient;
}

const GOOD_COPY = JSON.stringify({
  title: '索尼 WH-1000XM5 黑色耳机',
  sellingPoints: ['9成新，无维修', '带原装盒', '续航正常'],
  description: '商品概况：索尼 WH-1000XM5 黑色，9成新。\n成色与瑕疵：轻微使用痕迹，无维修。\n配件清单：原装盒、充电线。\n适用场景：通勤、办公。\n发货与售后：当天发货。',
  priceMinor: 150000,
  priceReason: '参考价中位数 150000 分，用户区间内',
  imagePrompts: [
    'Studio product photo of Sony WH-1000XM5 black headphones, front three-quarter view, plain light background, no text',
    'Close-up detail of Sony WH-1000XM5 black headphones ear cushions, plain light background, no text',
    'Sony WH-1000XM5 black headphones with original box and charging cable arranged beside it, plain light background, no text',
  ],
});

interface Fixture {
  store: MemoryStore;
  storage: MemoryObjectStorage;
  service: ListingDraftService;
  adminId: string;
  accountId: string;
  now: { current: number };
  imageCalls: { count: number; prompts: string[] };
  imageBehavior: { failWith?: ImageGenerationError };
  imageProviderConfigured: { value: boolean };
  publishCalls: { count: number };
}

async function fixture(modelContent: string | null = GOOD_COPY): Promise<Fixture> {
  const store = new MemoryStore();
  const storage = new MemoryObjectStorage();
  const audit = async () => 'audit-1';
  const products = new ProductService(store, audit);
  const publishCalls = { count: 0 };
  const xianyu = {
    async uploadChatImage() { return { success: true, accountInvalid: false, cookieHeader: 'redacted', url: 'https://img.example/1.jpg', width: 800, height: 600 }; },
    async callApi(_adminId: string, _accountId: string, api: string) {
      if (api === 'mtop.taobao.idle.kgraph.property.recommend') return ok({ data: { categoryPredictResult: { catId: 'cat-1', catName: '耳机', channelCatId: 'channel-1' }, cardList: [] } });
      publishCalls.count += 1;
      return ok({ data: { itemId: `item-${publishCalls.count}` } });
    },
  } as unknown as XianyuMtopClient;
  const publisher = new ProductPublishService(xianyu, products, async () => undefined, audit);
  const admin = await store.createAdmin({ email: `stage6-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 6' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage6-${Date.now()}-${Math.random()}` });
  const now = { current: Date.parse('2026-12-26T09:00:00.000Z') };
  const imageCalls = { count: 0, prompts: [] as string[] };
  const imageBehavior: { failWith?: ImageGenerationError; returnData?: Buffer } = {};
  const imageProviderConfigured = { value: true };
  const service = new ListingDraftService(
    store,
    products,
    publisher,
    async () => (modelContent === null ? undefined : modelClient(modelContent)),
    audit,
    storage,
    () => now.current,
    async () => (imageProviderConfigured.value
      ? { id: 'img-config-1', accountId: account.id, provider: 'openai', alias: 'image', baseUrl: 'https://images.example/v1', model: 'gpt-image-test', timeoutMs: 10_000, status: 'active', version: 1, apiKeyConfigured: true, apiKey: 'img-key-12345678', canReveal: false as const }
      : undefined),
    async (input) => {
      imageCalls.count += 1;
      imageCalls.prompts.push(input.prompt);
      if (imageBehavior.failWith) throw imageBehavior.failWith;
      const data = imageBehavior.returnData ?? TINY_PNG;
      return { data, mimeType: 'image/png' };
    },
  );
  return { store, storage, service, adminId: admin.id, accountId: account.id, now, imageCalls, imageBehavior, imageProviderConfigured, publishCalls };
}

function rejectsWithCode(promise: Promise<unknown>, code: string, statusCode?: number) {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ServiceError, `expected ServiceError, got ${String(error)}`);
    assert.equal(error.code, code);
    if (statusCode !== undefined) assert.equal(error.statusCode, statusCode);
    return true;
  });
}

function req(fixtureValue: Fixture) {
  return { adminId: fixtureValue.adminId, requestId: 'stage6', traceId: 'stage6' };
}

async function generatedAiDraft(fixtureValue: Fixture, overrides: Record<string, unknown> = {}) {
  const { draft } = await fixtureValue.service.generate({
    ...req(fixtureValue),
    accountId: fixtureValue.accountId,
    promptText: '全新未拆封索尼 WH-1000XM5 黑色，带原装盒',
    condition: '全新未拆封',
    imageMode: 'ai',
    referencePriceMinor: 150000,
    ...overrides,
  });
  const processed = await fixtureValue.service.processGeneration(draft.id);
  return processed;
}

// ---------------------------------------------------------------------------
// image-generation client (OpenAI-compatible images/generations)
// ---------------------------------------------------------------------------

test('stage6 M2: generateImage reads b64_json and falls back to downloading url', async () => {
  const seen: Array<{ url: string; body: string }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (target === 'https://cdn.example/img.png') return new Response(TINY_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
    seen.push({ url: target, body: String(init?.body ?? '') });
    return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_BASE64, revised_prompt: 'revised' }] }), { status: 200 });
  }) as typeof fetch;
  const first = await generateImage({ config: { baseUrl: 'https://images.example/v1/', apiKey: 'k-12345678', model: 'gpt-image-test' }, prompt: 'a black headphone', fetchImpl });
  assert.deepEqual(first.data, TINY_PNG);
  assert.equal(first.mimeType, 'image/png');
  assert.equal(first.revisedPrompt, 'revised');
  const body = JSON.parse(seen[0]!.body) as Record<string, unknown>;
  assert.equal(seen[0]!.url, 'https://images.example/v1/images/generations');
  assert.equal(body.model, 'gpt-image-test');
  assert.equal(body.n, 1);
  assert.equal(body.size, '1024x1024');
  assert.equal(body.response_format, 'b64_json');

  const viaUrl = await generateImage({
    config: { baseUrl: 'https://images.example/v1', apiKey: 'k-12345678', model: 'gpt-image-test' },
    prompt: 'a black headphone',
    fetchImpl: (async (url: string | URL | Request) => (String(url) === 'https://cdn.example/img.png'
      ? new Response(TINY_PNG, { status: 200 })
      : new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/img.png' }] }), { status: 200 }))) as typeof fetch,
  });
  assert.deepEqual(viaUrl.data, TINY_PNG);
});

test('stage6 M2: generateImage maps auth/quota/empty/invalid failures to distinct codes', async () => {
  const fails = async (status: number, body: string) => {
    await assert.rejects(
      generateImage({ config: { baseUrl: 'https://images.example/v1', apiKey: 'k-12345678', model: 'm' }, prompt: 'x', fetchImpl: (async () => new Response(body, { status })) as typeof fetch }),
      (error: unknown) => error instanceof ImageGenerationError && (status === 401 ? error.code === 'IMAGE_PROVIDER_AUTH_FAILED' : status === 429 ? error.code === 'IMAGE_PROVIDER_QUOTA_EXCEEDED' : error.code === 'IMAGE_PROVIDER_FAILED'),
    );
  };
  await fails(401, '{"error":"bad key"}');
  await fails(429, '{"error":"quota"}');
  await fails(500, '{"error":"boom"}');
  await assert.rejects(
    generateImage({ config: { baseUrl: 'https://images.example/v1', apiKey: 'k-12345678', model: 'm' }, prompt: 'x', fetchImpl: (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as typeof fetch }),
    (error: unknown) => error instanceof ImageGenerationError && error.code === 'IMAGE_PROVIDER_EMPTY',
  );
  await assert.rejects(
    generateImage({ config: { baseUrl: 'https://images.example/v1', apiKey: 'k-12345678', model: 'm' }, prompt: 'x', fetchImpl: (async () => new Response('not json', { status: 200 })) as typeof fetch }),
    (error: unknown) => error instanceof ImageGenerationError && error.code === 'IMAGE_PROVIDER_EMPTY',
  );
  await assert.rejects(
    generateImage({ config: { baseUrl: 'not a url', apiKey: 'k-12345678', model: 'm' }, prompt: 'x' }),
    (error: unknown) => error instanceof ImageGenerationError && error.code === 'IMAGE_PROVIDER_FAILED',
  );
});

test('stage6 M2: generateImage timeout aborts the request (10s floor)', async () => {
  const started = Date.now();
  await assert.rejects(
    generateImage({
      config: { baseUrl: 'https://images.example/v1', apiKey: 'k-12345678', model: 'm', timeoutMs: 10_000 },
      prompt: 'x',
      fetchImpl: ((url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      })) as typeof fetch,
    }),
    (error: unknown) => error instanceof ImageGenerationError && error.code === 'IMAGE_PROVIDER_TIMEOUT',
  );
  assert.ok(Date.now() - started >= 10_000, 'timeout must wait for the 10s floor');
});

test('stage6 M2: buildImagePrompts prefers model prompts, falls back to draft facts', () => {
  const draft = { prompt: { promptText: '全新未拆封索尼 WH-1000XM5 黑色', name: '索尼 WH-1000XM5', condition: '全新未拆封', imageMode: 'ai' as const }, title: '索尼 WH-1000XM5 黑色耳机' } as unknown as Parameters<typeof buildImagePrompts>[0];
  assert.deepEqual(
    buildImagePrompts(draft, { imagePrompts: ['  one  ', '', 'two', 'three', 'four'] }, 3),
    ['one', 'two', 'three'],
  );
  const fallback = buildImagePrompts(draft, {}, 3);
  assert.equal(fallback.length, 3);
  assert.match(fallback[0]!, /索尼 WH-1000XM5/);
  assert.match(fallback[0]!, /no text/);
  assert.equal(isNonNewCondition('全新未拆封'), false);
  assert.equal(isNonNewCondition('全新仅拆封'), false);
  assert.equal(isNonNewCondition('9成新'), true);
  assert.equal(isNonNewCondition('二手'), true);
  assert.equal(isNonNewCondition(undefined), false);
});

// ---------------------------------------------------------------------------
// image provider settings (credential refs, purpose image_model_client)
// ---------------------------------------------------------------------------

async function settingsFixture() {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: `stage6-img-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 6 Image' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage6-img-${Date.now()}-${Math.random()}` });
  const key = 'test-encryption-key';
  const credentials = new ApiKeyCredentialService(store, key, async () => 'audit');
  const service = new ImageProviderSettingsService(store, credentials, key, async () => 'audit');
  const textService = new OpenAISettingsService(store, credentials, key, async () => 'audit');
  return { store, credentials, admin, account, service, textService };
}

function imageInput(adminId: string, accountId: string, overrides: Record<string, unknown> = {}) {
  return {
    adminId,
    accountId,
    provider: 'openai',
    baseUrl: 'https://images.example/v1',
    model: 'gpt-image-test',
    timeoutMs: 30_000,
    apiKey: 'image-secret-key-12345678',
    requestId: 'stage6-img',
    traceId: 'stage6-img',
    ...overrides,
  };
}

test('stage6 M2: image provider config saves encrypted, resolves with key, never leaks it in views', async () => {
  const { store, admin, account, service, textService } = await settingsFixture();
  // A text primary config must coexist: image purpose never collides with model_client roles.
  await textService.save({ adminId: admin.id, accountId: account.id, role: 'primary', provider: 'openai', alias: 'primary', baseUrl: 'https://text.example/v1', model: 'text-model', wireApi: 'responses', timeoutMs: 5_000, apiKey: 'text-secret-key-12345678', requestId: 'stage6-img', traceId: 'stage6-img' });
  const saved = await service.save(imageInput(admin.id, account.id));
  assert.equal(saved.provider, 'openai');
  assert.equal(saved.model, 'gpt-image-test');
  assert.equal(saved.apiKeyConfigured, true);
  assert.equal('apiKey' in saved, false);
  assert.equal(JSON.stringify(saved).includes('image-secret-key'), false);
  assert.equal(saved.apiKeyHint?.includes('image-secret-key'), false);

  const got = await service.get({ adminId: admin.id, accountId: account.id });
  assert.equal(got?.id, saved.id);
  const resolved = await service.resolve({ adminId: admin.id, accountId: account.id });
  assert.equal(resolved?.apiKey, 'image-secret-key-12345678');
  assert.equal(resolved?.baseUrl, 'https://images.example/v1');
  const stored = await store.getCredentialRefSecret(admin.id, saved.id!);
  assert.equal(stored?.ref.purpose, 'image_model_client');
  assert.ok(stored && stored.secretCiphertext !== 'image-secret-key-12345678');
});

test('stage6 M2: image provider save rejects short keys and fully masks short-key hints (N-6)', async () => {
  const { admin, account, service } = await settingsFixture();
  await rejectsWithCode(service.save(imageInput(admin.id, account.id, { apiKey: 'ab' })), 'VALIDATION_FAILED', 422);
  await rejectsWithCode(service.save(imageInput(admin.id, account.id, { apiKey: '1234567' })), 'VALIDATION_FAILED', 422);
  // 8 chars is the minimum: saved, and the hint is all asterisks — the key
  // itself must never appear in any view.
  const saved = await service.save(imageInput(admin.id, account.id, { apiKey: 'abcd1234' }));
  assert.equal(saved.apiKeyHint, '********');
  assert.equal(saved.apiKeyHint?.includes('abcd1234'), false);
  assert.equal(JSON.stringify(saved).includes('abcd1234'), false);
  const got = await service.get({ adminId: admin.id, accountId: account.id });
  assert.equal(got?.apiKeyHint, '********');
  assert.equal(JSON.stringify(got).includes('abcd1234'), false);
});

test('stage6 M2: image provider config is one per account, validates input, tests connectivity without generating', async () => {
  const { store, credentials, admin, account, service } = await settingsFixture();
  await service.save(imageInput(admin.id, account.id));
  await rejectsWithCode(service.save(imageInput(admin.id, account.id)), 'CONFLICT', 409);
  await rejectsWithCode(service.save(imageInput(admin.id, account.id, { baseUrl: 'ftp://bad.example' })), 'VALIDATION_FAILED', 422);
  await rejectsWithCode(service.save(imageInput(admin.id, account.id, { model: '   ' })), 'VALIDATION_FAILED', 422);

  const calls: string[] = [];
  const testService = new ImageProviderSettingsService(
    store, credentials, 'test-encryption-key', async () => 'audit',
    (async (url: string | URL | Request) => { calls.push(String(url)); return new Response(JSON.stringify({ data: [{ id: 'gpt-image-test' }] }), { status: 200 }); }) as typeof fetch,
  );
  const tested = await testService.test(imageInput(admin.id, account.id));
  assert.equal(tested.ok, true);
  assert.deepEqual(tested.models, [{ id: 'gpt-image-test' }]);
  assert.deepEqual(calls, ['https://images.example/v1/models']);
});

// ---------------------------------------------------------------------------
// ListingDraftService M2: initial generation, degrade, regenerate, publish
// ---------------------------------------------------------------------------

test('stage6 M2: processGeneration stores AI images as source=ai with prompts and counts budget', async () => {
  const value = await fixture();
  const processed = await generatedAiDraft(value);
  assert.equal(processed.status, 'draft');
  assert.equal(processed.imageGenerationCount, 3);
  assert.equal(value.imageCalls.count, 3);
  assert.deepEqual(value.imageCalls.prompts, [
    'Studio product photo of Sony WH-1000XM5 black headphones, front three-quarter view, plain light background, no text',
    'Close-up detail of Sony WH-1000XM5 black headphones ear cushions, plain light background, no text',
    'Sony WH-1000XM5 black headphones with original box and charging cable arranged beside it, plain light background, no text',
  ]);
  const images = await value.store.listListingDraftImages(value.adminId, processed.id);
  assert.equal(images.length, 3);
  assert.ok(images.every((image) => image.source === 'ai'));
  assert.ok(images.every((image) => Boolean(image.storageKey)));
  assert.equal(images[0]!.isCover, true);
  assert.equal(images[1]!.isCover, false);
  assert.equal(images[0]!.generationPrompt, value.imageCalls.prompts[0]);
  assert.ok(images.every((image) => Boolean(image.checksum)));
  assert.equal(images[0]!.mimeType, 'image/png');
  const stored = await value.storage.getObject(images[0]!.storageKey!);
  assert.deepEqual(stored?.body, TINY_PNG);
  assert.equal(processed.warnings.some((warning) => warning.includes('AI 生图为 M2 功能')), false);
});

test('stage6 M2: no image provider configured degrades to a warning, draft still lands with copy', async () => {
  const value = await fixture();
  value.imageProviderConfigured.value = false;
  const processed = await generatedAiDraft(value);
  assert.equal(processed.status, 'draft');
  assert.ok(processed.title);
  assert.equal(value.imageCalls.count, 0);
  assert.equal(processed.imageGenerationCount, 0);
  assert.ok(processed.warnings.some((warning) => warning.includes('未配置图片模型，请先配置或上传自己的图片')));
  const images = await value.store.listListingDraftImages(value.adminId, processed.id);
  assert.equal(images.length, 0);
});

test('stage6 M2: image provider failure degrades per image, counts attempts, never fails the draft', async () => {
  const value = await fixture();
  value.imageBehavior.failWith = new ImageGenerationError('IMAGE_PROVIDER_QUOTA_EXCEEDED', '图片模型配额不足或请求过于频繁，请稍后再试', 429);
  const processed = await generatedAiDraft(value);
  assert.equal(processed.status, 'draft');
  assert.ok(processed.title);
  assert.equal(value.imageCalls.count, 3);
  assert.equal(processed.imageGenerationCount, 3);
  assert.ok(processed.warnings.some((warning) => warning.includes('第 1 张 AI 图生成失败') && warning.includes('配额不足')));
  assert.ok(processed.warnings.some((warning) => warning.includes('AI 图一张也没生成成功')));
  const images = await value.store.listListingDraftImages(value.adminId, processed.id);
  assert.equal(images.length, 0);
});

test('stage6 M2: second-hand condition warns to use real photos; own mode generates nothing', async () => {
  const value = await fixture();
  const secondHand = await generatedAiDraft(value, { condition: '9成新', promptText: '9成新索尼 WH-1000XM5 黑色，带原装盒，无维修' });
  assert.ok(secondHand.warnings.some((warning) => warning.includes('二手/非全新，建议用实拍图')));
  assert.equal(value.imageCalls.count, 3);

  const ownValue = await fixture();
  const { draft } = await ownValue.service.generate({ ...req(ownValue), accountId: ownValue.accountId, promptText: '全新耳机', condition: '全新未拆封', imageMode: 'own', images: [{ filename: 'own.jpg', contentType: 'image/jpeg', dataBase64: TINY_PNG_BASE64 }] });
  const processed = await ownValue.service.processGeneration(draft.id);
  assert.equal(processed.status, 'draft');
  assert.equal(ownValue.imageCalls.count, 0);
  assert.equal(processed.imageGenerationCount, 0);
});

test('stage6 M2: regenerate-image replaces only that image, keeps copy and other images', async () => {
  const value = await fixture();
  const processed = await generatedAiDraft(value);
  const before = await value.store.listListingDraftImages(value.adminId, processed.id);
  assert.equal(before.length, 3);
  const target = before[1]!;
  const otherChecksum = before[0]!.checksum;
  const otherStorageKey = before[0]!.storageKey;

  // A different byte payload proves the row was really replaced.
  value.imageBehavior.returnData = Buffer.from('replacement-image-bytes');
  const view = await value.service.regenerateImage({ ...req(value), draftId: processed.id, imageId: target.id });
  assert.equal(view.draft.imageGenerationCount, 4);
  const after = await value.store.listListingDraftImages(value.adminId, processed.id);
  assert.equal(after.length, 3);
  assert.equal(after[0]!.checksum, otherChecksum);
  assert.equal(after[0]!.storageKey, otherStorageKey);
  assert.notEqual(after[1]!.checksum, target.checksum);
  assert.notEqual(after[1]!.storageKey, target.storageKey);
  assert.equal(after[1]!.sortOrder, target.sortOrder);
  assert.equal(after[1]!.isCover, target.isCover);
  assert.equal(after[1]!.source, 'ai');
  assert.equal(view.draft.title, processed.title);
  assert.equal(view.draft.description, processed.description);
});

test('stage6 M2: regenerate-image refuses own images, missing provider, exhausted budget, and failed drafts', async () => {
  const value = await fixture();
  const own = await value.service.generate({ ...req(value), accountId: value.accountId, promptText: '全新耳机', condition: '全新未拆封', imageMode: 'own', images: [{ filename: 'own.jpg', contentType: 'image/jpeg', dataBase64: TINY_PNG_BASE64 }] });
  const ownProcessed = await value.service.processGeneration(own.draft.id);
  const ownImages = await value.store.listListingDraftImages(value.adminId, ownProcessed.id);
  await rejectsWithCode(
    value.service.regenerateImage({ ...req(value), draftId: ownProcessed.id, imageId: ownImages[0]!.id }),
    'IMAGE_NOT_REGENERABLE', 409,
  );

  const ai = await generatedAiDraft(value);
  value.imageProviderConfigured.value = false;
  await rejectsWithCode(
    value.service.regenerateImage({ ...req(value), draftId: ai.id, imageId: (await value.store.listListingDraftImages(value.adminId, ai.id))[0]!.id }),
    'IMAGE_PROVIDER_NOT_CONFIGURED', 409,
  );
  value.imageProviderConfigured.value = true;

  await value.store.updateListingDraft({ adminId: value.adminId, draftId: ai.id, patch: { imageGenerationCount: AUTO_LISTING_IMAGE_BUDGET } });
  await rejectsWithCode(
    value.service.regenerateImage({ ...req(value), draftId: ai.id }),
    'IMAGE_BUDGET_EXCEEDED', 409,
  );
});

test('stage6 M2: regenerate-image failure leaves the old image in place and consumes budget', async () => {
  const value = await fixture();
  const processed = await generatedAiDraft(value);
  const before = await value.store.listListingDraftImages(value.adminId, processed.id);
  const target = before[0]!;
  value.imageBehavior.failWith = new ImageGenerationError('IMAGE_PROVIDER_TIMEOUT', '图片模型 60 秒内无响应，请重试');
  await rejectsWithCode(
    value.service.regenerateImage({ ...req(value), draftId: processed.id, imageId: target.id }),
    'IMAGE_PROVIDER_TIMEOUT', 502,
  );
  const after = await value.store.listListingDraftImages(value.adminId, processed.id);
  assert.equal(after[0]!.checksum, target.checksum);
  assert.equal(after[0]!.storageKey, target.storageKey);
  const draft = await value.store.getListingDraft(value.adminId, processed.id);
  assert.equal(draft?.imageGenerationCount, 4);
});

test('stage6 M2: regenerate-image without imageId appends one AI image (retry for failed initial generation)', async () => {
  const value = await fixture();
  value.imageBehavior.failWith = new ImageGenerationError('IMAGE_PROVIDER_EMPTY', '图片模型未返回图片，请重试');
  const failed = await generatedAiDraft(value);
  assert.equal(failed.imageGenerationCount, 3);
  assert.equal((await value.store.listListingDraftImages(value.adminId, failed.id)).length, 0);
  value.imageBehavior.failWith = undefined;
  const view = await value.service.regenerateImage({ ...req(value), draftId: failed.id });
  assert.equal(view.images.length, 1);
  assert.equal(view.images[0]!.source, 'ai');
  assert.equal(view.images[0]!.isCover, true);
  assert.equal(view.draft.imageGenerationCount, 4);
  assert.equal(view.draft.title, failed.title);
});

test('stage6 M2: publish uses AI images through the existing guards (reference still blocked)', async () => {
  const value = await fixture();
  const processed = await generatedAiDraft(value);
  const result = await value.service.publish({ ...req(value), draftId: processed.id });
  assert.equal(result.imageCount, 3);
  assert.equal(result.itemId, 'item-1');
  assert.equal(value.publishCalls.count, 1);
  assert.equal(result.draft.status, 'published');
});

test('stage6 M2: copy-regen does not duplicate AI images', async () => {
  const value = await fixture();
  const processed = await generatedAiDraft(value);
  assert.equal((await value.store.listListingDraftImages(value.adminId, processed.id)).length, 3);
  const callsBefore = value.imageCalls.count;
  await value.service.regenerateCopy({ ...req(value), draftId: processed.id });
  const reprocessed = await value.service.processGeneration(processed.id);
  assert.equal(reprocessed.status, 'draft');
  assert.equal((await value.store.listListingDraftImages(value.adminId, processed.id)).length, 3);
  assert.equal(value.imageCalls.count, callsBefore);
});

test('two simultaneous retries with one budget slot only call the image provider once', async () => {
  const f = await fixture();
  const draft = await generatedAiDraft(f);
  const input = { ...req(f), draftId: draft.id };
  await f.store.updateListingDraft({ ...input, patch: { imageGenerationCount: AUTO_LISTING_IMAGE_BUDGET - 1 } });
  const before = f.imageCalls.count;
  const results = await Promise.allSettled([f.service.regenerateImage(input), f.service.regenerateImage(input)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(f.imageCalls.count - before, 1);
  assert.equal((await f.service.getDraft(input)).draft.imageGenerationCount, AUTO_LISTING_IMAGE_BUDGET);
});

test('image model deadline still aborts a stalled JSON body after headers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reading = Promise.withResolvers<void>();
  const pending = generateImage({
    config: { baseUrl: 'https://images.example/v1', apiKey: 'test', model: 'test', timeoutMs: 10_000 }, prompt: 'headphones',
    fetchImpl: async (_url, options) => new Response(new ReadableStream({
      start(controller) {
        options?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true });
        reading.resolve();
      },
    })),
  });
  await reading.promise;
  await Promise.resolve();
  t.mock.timers.tick(10_001);
  await assert.rejects(pending, (error: unknown) => error instanceof ImageGenerationError && error.code === 'IMAGE_PROVIDER_TIMEOUT');
});

test('a stale browser cannot rebase a local price by regenerating an image or copy', async () => {
  const f = await fixture();
  const draft = await generatedAiDraft(f);
  const stale = { ...req(f), draftId: draft.id, expectedGenerationVersion: draft.generationVersion };
  await f.service.updateDraft({ ...stale, patch: { priceMinor: 8800 } });
  const before = f.imageCalls.count;
  await rejectsWithCode(f.service.regenerateImage(stale), 'DRAFT_VERSION_CONFLICT', 409);
  await rejectsWithCode(f.service.regenerateCopy(stale), 'DRAFT_VERSION_CONFLICT', 409);
  await rejectsWithCode(f.service.archiveDraft(stale), 'DRAFT_VERSION_CONFLICT', 409);
  assert.equal(f.imageCalls.count, before);
  assert.equal((await f.service.getDraft(stale)).draft.priceMinor, 8800);
});
