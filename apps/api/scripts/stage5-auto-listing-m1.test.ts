import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { MemoryObjectStorage } from '../src/object-storage.js';
import { ProductService, ServiceError } from '../src/services.js';
import { ProductPublishService } from '../src/product-publish.js';
import type { MtopResult, XianyuMtopClient } from '../src/xianyu-mtop.js';
import type { ModelClient } from '../src/model-client.js';
import { AutoListingGenerationWorker } from '../src/auto-listing-worker.js';
import {
  AUTO_LISTING_DAILY_LIMIT,
  ListingDraftService,
  buildReferenceSummary,
  parseGeneratedCopy,
  parseGoofishItemId,
  priceDeviationWarnings,
  sanitizeListingCopy,
} from '../src/auto-listing.js';

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
});

interface Fixture {
  store: MemoryStore;
  service: ListingDraftService;
  adminId: string;
  accountId: string;
  otherAccountId: string;
  otherAdminId: string;
  publishCalls: number;
  publishItemIds: string[];
  now: { current: number };
}

async function fixture(modelContent: string | null = GOOD_COPY): Promise<Fixture> {
  const store = new MemoryStore();
  const storage = new MemoryObjectStorage();
  const audit = async () => 'audit-1';
  const products = new ProductService(store, audit);
  const publishCalls = { count: 0, itemIds: [] as string[] };
  const xianyu = {
    async uploadChatImage() { return { success: true, accountInvalid: false, cookieHeader: 'redacted', url: 'https://img.example/1.jpg', width: 800, height: 600 }; },
    async callApi(_adminId: string, _accountId: string, api: string) {
      if (api === 'mtop.taobao.idle.kgraph.property.recommend') return ok({ data: { categoryPredictResult: { catId: 'cat-1', catName: '耳机', channelCatId: 'channel-1' }, cardList: [] } });
      publishCalls.count += 1;
      const itemId = `item-${publishCalls.count}`;
      publishCalls.itemIds.push(itemId);
      return ok({ data: { itemId } });
    },
  } as unknown as XianyuMtopClient;
  const publisher = new ProductPublishService(xianyu, products, async () => undefined, audit);
  const admin = await store.createAdmin({ email: `stage5-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 5' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage5-${Date.now()}-${Math.random()}` });
  const otherAccount = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage5-other-${Date.now()}-${Math.random()}` });
  const otherAdmin = await store.createAdmin({ email: `stage5-other-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 5 Other' });
  const now = { current: Date.parse('2026-12-26T08:00:00.000Z') };
  const service = new ListingDraftService(
    store,
    products,
    publisher,
    async () => (modelContent === null ? undefined : modelClient(modelContent)),
    audit,
    storage,
    () => now.current,
  );
  return { store, service, adminId: admin.id, accountId: account.id, otherAccountId: otherAccount.id, otherAdminId: otherAdmin.id, publishCalls: publishCalls.count, publishItemIds: publishCalls.itemIds, now };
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
  return { adminId: fixtureValue.adminId, requestId: 'stage5', traceId: 'stage5' };
}

async function generatedDraft(fixtureValue: Fixture, overrides: Record<string, unknown> = {}) {
  const { draft } = await fixtureValue.service.generate({
    ...req(fixtureValue),
    accountId: fixtureValue.accountId,
    promptText: '9成新索尼 WH-1000XM5 黑色，带原装盒，无维修，急出',
    imageMode: 'own',
    referencePriceMinor: 150000,
    images: [{ filename: 'sony.jpg', contentType: 'image/jpeg', dataBase64: TINY_PNG_BASE64 }],
    ...overrides,
  });
  const processed = await fixtureValue.service.processGeneration(draft.id);
  assert.equal(processed.status, 'draft');
  return processed;
}

test('stage5 M1: generate validates prompt, image mode, reference links and prices', async () => {
  const value = await fixture();
  await rejectsWithCode(
    value.service.generate({ ...req(value), accountId: value.accountId, promptText: '   ', imageMode: 'own' }),
    'VALIDATION_FAILED', 422,
  );
  await rejectsWithCode(
    value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own', referenceLinks: ['https://example.com/not-goofish'] }),
    'VALIDATION_FAILED', 422,
  );
  await rejectsWithCode(
    value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own', referenceLinks: ['https://www.goofish.com/item?id=1', 'https://www.goofish.com/item?id=2', 'https://www.goofish.com/item?id=3', 'https://www.goofish.com/item?id=4'] }),
    'VALIDATION_FAILED', 422,
  );
  await rejectsWithCode(
    value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own', priceRangeMinMinor: 200000, priceRangeMaxMinor: 100000 }),
    'VALIDATION_FAILED', 422,
  );
  await rejectsWithCode(
    value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own', images: [{ filename: 'x.bmp', contentType: 'image/bmp', dataBase64: 'AAAA' }] }),
    'VALIDATION_FAILED', 422,
  );
});

test('stage5 M1: generate stores the prompt and own images, draft starts generating', async () => {
  const value = await fixture();
  const { draft, images } = await value.service.generate({
    ...req(value),
    accountId: value.accountId,
    promptText: '9成新索尼 WH-1000XM5 黑色',
    imageMode: 'own',
    referenceLinks: ['https://www.goofish.com/item?id=1082899415753'],
    referencePriceMinor: 150000,
    images: [{ filename: 'sony.jpg', contentType: 'image/jpeg', dataBase64: TINY_PNG_BASE64 }],
  });
  assert.equal(draft.status, 'generating');
  assert.equal(draft.prompt.promptText, '9成新索尼 WH-1000XM5 黑色');
  assert.equal(draft.referenceSummary?.source, 'manual');
  assert.deepEqual(draft.referenceSummary?.itemIds, ['1082899415753']);
  assert.equal(draft.referenceSummary?.medianMinor, 150000);
  assert.equal(images.length, 1);
  assert.equal(images[0]?.source, 'own');
  assert.equal(images[0]?.isCover, true);
  assert.ok(images[0]?.storageKey?.startsWith('auto-listing/'));
  const dataUrl = await value.service.getDraftImageDataUrl({ adminId: value.adminId, draftId: draft.id, imageId: images[0]!.id });
  assert.ok(dataUrl.dataUrl.startsWith('data:image/jpeg;base64,'));
});

test('stage5 M1: generation fills copy, clamps price into the user range and sanitizes banned words', async () => {
  const value = await fixture(JSON.stringify({
    title: '全网最低索尼 WH-1000XM5 黑色耳机正品保证',
    sellingPoints: ['9成新', '带原装盒'],
    description: '全网最低，假一赔十。9成新索尼耳机，带原装盒。',
    priceMinor: 999999,
    priceReason: '模型建议',
  }));
  const { draft } = await value.service.generate({
    ...req(value),
    accountId: value.accountId,
    promptText: '索尼 WH-1000XM5 黑色',
    imageMode: 'own',
    priceRangeMinMinor: 100000,
    priceRangeMaxMinor: 160000,
    referencePriceMinor: 150000,
  });
  const processed = await value.service.processGeneration(draft.id);
  assert.equal(processed.status, 'draft');
  // Price clamped to the user's range ceiling; banned words replaced.
  assert.equal(processed.priceMinor, 160000);
  assert.match(processed.title ?? '', /价格实惠/);
  assert.doesNotMatch(processed.title ?? '', /全网最低/);
  assert.match(processed.description ?? '', /来源可靠/);
  assert.doesNotMatch(processed.description ?? '', /假一赔十/);
  assert.ok(processed.warnings.some((warning) => warning.includes('价格区间')));
  assert.ok(processed.warnings.some((warning) => warning.includes('绝对化用语')));
});

test('stage5 M1: duplicate title against existing products warns, missing model fails the draft', async () => {
  const value = await fixture();
  const products = new ProductService(value.store, async () => 'audit-1');
  await products.create({ adminId: value.adminId, accountId: value.accountId, title: '索尼 WH-1000XM5 黑色耳机', requestId: 'stage5', traceId: 'stage5' });
  const draft = await generatedDraft(value);
  assert.ok(draft.warnings.some((warning) => warning.includes('标题与已有商品') && warning.includes('重复')));

  const noModel = await fixture(null);
  const { draft: failedDraft } = await noModel.service.generate({ ...req(noModel), accountId: noModel.accountId, promptText: '耳机', imageMode: 'own' });
  const failed = await noModel.service.processGeneration(failedDraft.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, 'MODEL_PROVIDER_NOT_CONFIGURED');
});

test('stage5 M1: unparseable model output retries once then fails the draft, no half draft', async () => {
  const value = await fixture('这不是 JSON，也没有标题字段');
  const { draft } = await value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own' });
  const failed = await value.service.processGeneration(draft.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, 'MODEL_PROVIDER_EMPTY');
  assert.equal(failed.title, undefined);
  assert.equal(failed.description, undefined);
});

test('stage5 M1: regenerate-copy bumps the version and re-queues; generating drafts cannot regenerate', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  const regenerated = await value.service.regenerateCopy({ ...req(value), draftId: draft.id });
  assert.equal(regenerated.status, 'generating');
  assert.equal(regenerated.generationVersion, draft.generationVersion + 1);
  await rejectsWithCode(value.service.regenerateCopy({ ...req(value), draftId: draft.id }), 'DRAFT_NOT_REGENERABLE', 409);
});

test('stage5 M1: edit requires the current generation version and recomputes price warnings', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  await rejectsWithCode(
    value.service.updateDraft({ ...req(value), draftId: draft.id, expectedGenerationVersion: draft.generationVersion + 1, patch: { title: '改标题' } }),
    'DRAFT_VERSION_CONFLICT', 409,
  );
  const edited = await value.service.updateDraft({ ...req(value), draftId: draft.id, expectedGenerationVersion: draft.generationVersion, patch: { priceMinor: 100000 } });
  assert.equal(edited.draft.priceMinor, 100000);
  assert.ok(edited.draft.warnings.some((warning) => warning.includes('定价偏离参考价') && warning.includes('±30%')));
  await rejectsWithCode(
    value.service.updateDraft({ ...req(value), draftId: draft.id, expectedGenerationVersion: draft.generationVersion, patch: { title: '' } }),
    'VALIDATION_FAILED', 422,
  );
});

test('stage5 M1: manual reference update validates links and stores the summary', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  await rejectsWithCode(
    value.service.updateReference({ ...req(value), draftId: draft.id, links: ['https://www.taobao.com/item?id=1'] }),
    'VALIDATION_FAILED', 422,
  );
  const updated = await value.service.updateReference({ ...req(value), draftId: draft.id, links: ['https://www.goofish.com/item?id=1082899415753', 'https://www.goofish.com/item?id=1082899415754'], referencePriceMinor: 120000 });
  assert.equal(updated.referenceSummary?.source, 'manual');
  assert.deepEqual(updated.referenceSummary?.itemIds, ['1082899415753', '1082899415754']);
  assert.equal(updated.referenceSummary?.medianMinor, 120000);
  // 150000 vs 120000 = +25%: no deviation warning at the new median.
  assert.equal(updated.warnings.some((warning) => warning.includes('定价偏离参考价')), false);
});

test('stage5 M1: publish happy path backfills itemId and a second publish is refused', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  const result = await value.service.publish({ ...req(value), draftId: draft.id });
  assert.equal(result.itemId, 'item-1');
  assert.equal(result.itemUrl, 'https://www.goofish.com/item?id=item-1');
  assert.equal(result.draft.status, 'published');
  assert.equal(result.draft.publishProductId !== undefined, true);
  assert.equal(result.draft.externalProductRef, 'item-1');
  assert.ok(result.draft.publishedAt);
  const stored = await value.store.getProduct(value.adminId, result.productId);
  assert.equal(stored?.status, 'published');
  assert.equal(stored?.externalProductRef, 'item-1');
  await rejectsWithCode(value.service.publish({ ...req(value), draftId: draft.id }), 'DRAFT_ALREADY_PUBLISHED', 409);
});

test('stage5 M1: publish hard-blocks reference images and refuses drafts without publishable images', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  // Simulate a bypass attempt: a reference image row attached to the draft.
  const referenceImage = await value.store.addListingDraftImage({ adminId: value.adminId, draftId: draft.id, source: 'reference', sourceUrl: 'https://www.goofish.com/item?id=999', sourceSeller: 'someone-else', sortOrder: 99 });
  await rejectsWithCode(
    value.service.publish({ ...req(value), draftId: draft.id, imageIds: [referenceImage.id] }),
    'REFERENCE_IMAGE_BLOCKED', 409,
  );
  // Draft is back to editable 'draft' after the block, with the error recorded.
  const afterBlock = await value.service.getDraft({ adminId: value.adminId, draftId: draft.id });
  assert.equal(afterBlock.draft.status, 'draft');
  assert.equal(afterBlock.draft.errorCode, 'REFERENCE_IMAGE_BLOCKED');
  // A draft with only a reference image cannot publish at all: the
  // reference image in the publish set trips the hard block first.
  const { draft: imageLess } = await value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own' });
  await value.service.processGeneration(imageLess.id);
  await value.store.addListingDraftImage({ adminId: value.adminId, draftId: imageLess.id, source: 'reference', sourceUrl: 'https://www.goofish.com/item?id=999', sortOrder: 0 });
  await rejectsWithCode(value.service.publish({ ...req(value), draftId: imageLess.id }), 'REFERENCE_IMAGE_BLOCKED', 409);
  // A draft with no images at all fails validation instead.
  const { draft: noImages } = await value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own' });
  await value.service.processGeneration(noImages.id);
  await rejectsWithCode(value.service.publish({ ...req(value), draftId: noImages.id }), 'VALIDATION_FAILED', 422);
});

test('stage5 M1: price deviation beyond +-50% blocks publish unless the human confirms', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  // Generated price 150000 vs manual reference median 150000: no block. Move the median down.
  await value.service.updateReference({ ...req(value), draftId: draft.id, links: ['https://www.goofish.com/item?id=1082899415753'], referencePriceMinor: 50000 });
  await rejectsWithCode(value.service.publish({ ...req(value), draftId: draft.id }), 'PRICE_DEVIATION_BLOCKED', 409);
  const afterBlock = await value.service.getDraft({ adminId: value.adminId, draftId: draft.id });
  assert.equal(afterBlock.draft.status, 'draft');
  const confirmed = await value.service.publish({ ...req(value), draftId: draft.id, confirmPriceDeviation: true });
  assert.equal(confirmed.itemId, 'item-1');
});

test('stage5 M1: daily cap 10 and 60s interval are enforced per account', async () => {
  const value = await fixture();
  for (let index = 0; index < AUTO_LISTING_DAILY_LIMIT; index++) {
    const draft = await generatedDraft(value);
    const result = await value.service.publish({ ...req(value), draftId: draft.id });
    assert.equal(result.itemId, `item-${index + 1}`);
    value.now.current += 61_000;
  }
  const eleventh = await generatedDraft(value);
  await rejectsWithCode(value.service.publish({ ...req(value), draftId: eleventh.id }), 'DAILY_LIMIT_REACHED', 409);

  // Interval: two publishes 30s apart on a fresh account are refused.
  const interval = await fixture();
  const first = await generatedDraft(interval);
  await interval.service.publish({ ...req(interval), draftId: first.id });
  const second = await generatedDraft(interval);
  await rejectsWithCode(interval.service.publish({ ...req(interval), draftId: second.id }), 'PUBLISH_TOO_SOON', 409);
  interval.now.current += 61_000;
  const retried = await interval.service.publish({ ...req(interval), draftId: second.id });
  assert.equal(retried.itemId, 'item-2');
});

test('stage5 M1: drafts are isolated per admin and per account', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  // Another admin cannot see the draft at all.
  await rejectsWithCode(value.service.getDraft({ adminId: value.otherAdminId, draftId: draft.id }), 'NOT_FOUND', 404);
  // Listing by the other account returns nothing.
  const otherList = await value.service.listDrafts(value.adminId, { accountId: value.otherAccountId, page: 1, pageSize: 20 });
  assert.equal(otherList.total, 0);
  const ownList = await value.service.listDrafts(value.adminId, { accountId: value.accountId, page: 1, pageSize: 20 });
  assert.equal(ownList.total, 1);
  // A draft of account A never publishes under account B: publish uses the draft's own account.
  const result = await value.service.publish({ ...req(value), draftId: draft.id });
  assert.equal(result.draft.accountId, value.accountId);
});

test('stage5 M1: worker claims a generating draft once and processes it', async () => {
  const value = await fixture();
  const { draft } = await value.service.generate({ ...req(value), accountId: value.accountId, promptText: '耳机', imageMode: 'own' });
  const worker = new AutoListingGenerationWorker(value.store, value.service, { pollMs: 10_000, batchSize: 5 });
  const first = await worker.pollOnce();
  assert.deepEqual(first, { claimed: 1, succeeded: 1, failed: 0 });
  const second = await worker.pollOnce();
  assert.deepEqual(second, { claimed: 0, succeeded: 0, failed: 0 });
  const processed = await value.service.getDraft({ adminId: value.adminId, draftId: draft.id });
  assert.equal(processed.draft.status, 'draft');
  // The claim lease fences a second claim while the first lease is live.
  const { draft: leased } = await value.service.generate({ ...req(value), accountId: value.accountId, promptText: '另一件', imageMode: 'own' });
  assert.equal(await value.store.claimListingDraftForGeneration(leased.id, 300_000), leased.generationVersion);
  assert.equal(await value.store.claimListingDraftForGeneration(leased.id, 300_000), undefined);
  await worker.stop();
});

test('stage5 M1: helpers — goofish item ids, reference summary, copy parsing, deviation', () => {
  assert.equal(parseGoofishItemId('https://www.goofish.com/item?id=1082899415753'), '1082899415753');
  assert.equal(parseGoofishItemId('https://www.goofish.com/item?id=1082899415753&spm=xxx'), '1082899415753');
  assert.equal(parseGoofishItemId('https://example.com/item?id=1'), undefined);
  const summary = buildReferenceSummary(['https://www.goofish.com/item?id=111', 'https://www.goofish.com/item?id=222'], 90000);
  assert.equal(summary.source, 'manual');
  assert.deepEqual(summary.itemIds, ['111', '222']);
  assert.equal(summary.medianMinor, 90000);
  assert.equal(summary.count, 2);
  assert.deepEqual(parseGeneratedCopy('```json\n{"title":"t","description":"d"}\n```'), { title: 't', description: 'd' });
  assert.equal(parseGeneratedCopy('not json'), undefined);
  assert.deepEqual(sanitizeListingCopy('全网最低 正品保证 好物'), { text: '价格实惠 来源可靠 好物', replaced: ['全网最低', '正品保证|保证正品|假一赔十'] });
  assert.deepEqual(priceDeviationWarnings(130000, 100000), []);
  assert.equal(priceDeviationWarnings(140000, 100000).length, 1);
  assert.equal(priceDeviationWarnings(160000, 100000).length, 1);
  assert.match(priceDeviationWarnings(160000, 100000)[0]!, /±50%/);
  assert.deepEqual(priceDeviationWarnings(undefined, 100000), []);
  assert.deepEqual(priceDeviationWarnings(100000, undefined), []);
});

test('stage5 M1: archive only works from editable states', async () => {
  const value = await fixture();
  const draft = await generatedDraft(value);
  const archived = await value.service.archiveDraft({ ...req(value), draftId: draft.id });
  assert.equal(archived.status, 'archived');
  await rejectsWithCode(value.service.archiveDraft({ ...req(value), draftId: draft.id }), 'DRAFT_NOT_ARCHIVABLE', 409);
  const published = await generatedDraft(value);
  await value.service.publish({ ...req(value), draftId: published.id });
  await rejectsWithCode(value.service.archiveDraft({ ...req(value), draftId: published.id }), 'DRAFT_NOT_ARCHIVABLE', 409);
});

test('save advances the reviewed revision, rejects stale edits/publish, and rolls back a missing cover', async () => {
  const f = await fixture();
  const draft = await generatedDraft(f);
  const input = { ...req(f), draftId: draft.id, expectedGenerationVersion: draft.generationVersion };
  const saved = await f.service.updateDraft({ ...input, patch: { priceMinor: 8800 } });
  assert.equal(saved.draft.generationVersion, input.expectedGenerationVersion + 1);
  await rejectsWithCode(f.service.updateDraft({ ...input, patch: { priceMinor: 2200 } }), 'DRAFT_VERSION_CONFLICT', 409);
  await rejectsWithCode(f.service.publish({ ...input, confirmPriceDeviation: true }), 'DRAFT_VERSION_CONFLICT', 409);
  await rejectsWithCode(f.service.updateDraft({ ...input, expectedGenerationVersion: saved.draft.generationVersion,
    patch: { priceMinor: 100 }, imagePatch: { imageId: f.otherAccountId, isCover: true } }), 'NOT_FOUND', 404);
  const latest = await f.service.getDraft(input);
  assert.equal(latest.draft.priceMinor, 8800);
  assert.equal(latest.draft.generationVersion, saved.draft.generationVersion);
  assert.equal(f.publishItemIds.length, 0);
});

test('an archived generation cannot be completed or failed by a late worker', async () => {
  const f = await fixture();
  const created = await f.service.generate({ ...req(f), accountId: f.accountId, promptText: '耳机', imageMode: 'own' });
  const input = { ...req(f), draftId: created.draft.id };
  await f.service.archiveDraft(input);
  for (const status of ['draft', 'failed'] as const) {
    await assert.rejects(f.store.updateListingDraft({ ...input, expectedStatus: 'generating',
      expectedGenerationVersion: created.draft.generationVersion, patch: { status } }), /LISTING_DRAFT_VERSION_CONFLICT/);
  }
  assert.equal((await f.service.getDraft(input)).draft.status, 'archived');
});

test('artifacts respect owner and deletion fences for both new prefixes', async () => {
  const f = await fixture();
  const draft = await generatedDraft(f);
  const work = async () => 'ok';
  const listingKey = `auto-listing/${draft.id}/a.jpg`;
  const archiveKey = `message-retention/${f.accountId}/day/a.json`;
  for (const key of [listingKey, archiveKey]) assert.equal(await f.store.withAccountArtifactWrite(key, work), 'ok');
  await assert.rejects(f.store.withAccountArtifactWrite(`auto-listing/${f.accountId}/a`, work), /OWNER_MISSING/);
  for (const key of [listingKey + '/../b', `other/${draft.id}/bad`]) await assert.rejects(f.store.withAccountArtifactWrite(key, work), /KEY_INVALID/);
  await f.store.deleteAccount(f.adminId, f.accountId, async resources => {
    assert.deepEqual(resources.listingDraftIds, [draft.id]);
    for (const key of [listingKey, archiveKey]) await assert.rejects(f.store.withAccountArtifactWrite(key, work), /DELETION_IN_PROGRESS/);
  });
  assert.equal(await f.store.getListingDraft(f.adminId, draft.id), undefined);
});

test('leased drafts are loaded by id even with more than 100 queued drafts and expired leases are fenced', async () => {
  const f = await fixture();
  for (let i = 0; i < 101; i++) {
    await f.store.createListingDraft({ adminId: f.adminId, accountId: f.accountId, prompt: { promptText: String(i), imageMode: 'own' } });
  }
  const worker = new AutoListingGenerationWorker(f.store, f.service, { batchSize: 1 });
  assert.deepEqual(await worker.pollOnce(), { claimed: 1, succeeded: 1, failed: 0 });
  const [next] = await f.store.listGeneratingListingDrafts(1);
  const first = await f.store.claimListingDraftForGeneration(next!.id, 60_000);
  const second = await f.store.claimListingDraftForGeneration(next!.id, 0);
  assert.ok(first && second && second > first);
  await rejectsWithCode(f.service.processGeneration(next!.id, first), 'DRAFT_VERSION_CONFLICT', 409);
  assert.equal((await f.service.processGeneration(next!.id, second)).status, 'draft');
  await worker.stop();
});
