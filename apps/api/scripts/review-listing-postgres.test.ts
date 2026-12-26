import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PostgresStore } from '../src/store-postgres.js';
import { MemoryObjectStorage } from '../src/object-storage.js';
import { ProductService } from '../src/services.js';
import { ProductPublishService } from '../src/product-publish.js';
import { ListingDraftService } from '../src/auto-listing.js';
import type { XianyuMtopClient } from '../src/xianyu-mtop.js';
import type { ModelClient } from '../src/model-client.js';

const url = process.env.FISH_FIX_TEST_DATABASE_URL;
if (!url) throw new Error('Set FISH_FIX_TEST_DATABASE_URL to an isolated migrated PostgreSQL database');

test('PostgreSQL saves and publishes one exact revision, one cover and one account slot', async t => {
  const store = new PostgresStore(url);
  t.after(() => store.close());
  const admin = await store.createAdmin({ email: randomUUID() + '@example.test', passwordHash: 'test', displayName: 'test' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: randomUUID() });
  const req = { adminId: admin.id, accountId: account.id, requestId: randomUUID(), traceId: randomUUID() };
  const audit = async () => randomUUID();
  const products = new ProductService(store, audit);
  const storage = new MemoryObjectStorage();
  const put = storage.putObject.bind(storage);
  storage.putObject = input => store.withAccountArtifactWrite(input.key, () => put(input));
  const entered = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const calls: Array<{ itemPriceDTO: { priceInCent: string }; imageInfoDOList: Array<{ major: boolean; url: string }> }> = [];
  const client = {
    async uploadChatImage(_admin: string, _account: string, _file: string, _type: string, bytes: Buffer) {
      return { success: true, url: 'https://example.invalid/' + bytes.toString() };
    },
    async callApi(_admin: string, _account: string, api: string, _version: string, body: typeof calls[number]) {
      if (api.includes('recommend')) return { success: true, response: { data: { categoryPredictResult: { catId: '1', catName: '包', channelCatId: '1' }, cardList: [] } } };
      calls.push(body);
      entered.resolve();
      await proceed.promise;
      return { success: true, response: { data: { itemId: randomUUID() } } };
    },
  } as unknown as XianyuMtopClient;
  const publisher = new ProductPublishService(client, products, async () => undefined, audit);
  const model = { model: 'test', complete: async () => ({ content: JSON.stringify({ title: '旅行包', description: '测试', priceMinor: 3900 }) }) } as unknown as ModelClient;
  const service = new ListingDraftService(store, products, publisher, async () => model, audit, storage);
  async function draft() {
    const created = await service.generate({ ...req, promptText: '旅行包', imageMode: 'own',
      images: ['first', 'second'].map(id => ({ filename: id + '.png', contentType: 'image/png', dataBase64: Buffer.from(id).toString('base64') })) });
    return { draft: await service.processGeneration(created.draft.id), images: created.images };
  }
  const [first, second] = await Promise.all([draft(), draft()]);
  const edit = { ...req, draftId: first.draft.id, expectedGenerationVersion: first.draft.generationVersion };
  await assert.rejects(service.updateDraft({ ...edit, patch: { priceMinor: 10 }, imagePatch: { imageId: second.images[0]!.id, isCover: true } }), { code: 'NOT_FOUND' });
  const saved = await service.updateDraft({ ...edit, patch: { priceMinor: 8800 }, imagePatch: { imageId: first.images[1]!.id, isCover: true } });
  await assert.rejects(service.updateDraft({ ...edit, patch: { priceMinor: 10 } }), { code: 'DRAFT_VERSION_CONFLICT' });
  await assert.rejects(service.publish(edit), { code: 'DRAFT_VERSION_CONFLICT' });
  assert.equal(saved.images.filter(image => image.isCover).length, 1);
  const publishing = service.publish({ ...edit, expectedGenerationVersion: saved.draft.generationVersion });
  await Promise.race([entered.promise, publishing.then(() => assert.fail('publisher never entered'))]);
  try {
    await assert.rejects(service.publish({ ...req, draftId: second.draft.id }), { code: 'DRAFT_PUBLISHING' });
  } finally { proceed.resolve(); }
  const result = await publishing;
  assert.equal(result.draft.status, 'published');
  assert.equal(calls.length, 1);
  assert.equal(Number(calls[0]!.itemPriceDTO.priceInCent), 8800);
  assert.deepEqual(calls[0]!.imageInfoDOList.map(img => [img.url, img.major]),
    [['https://example.invalid/second', true], ['https://example.invalid/first', false]]);
  assert.equal((await store.getListingDraft(admin.id, second.draft.id))?.status, 'draft');
  await assert.rejects(service.publish({ ...req, draftId: second.draft.id }), { code: 'PUBLISH_TOO_SOON' });
  await store.deleteAccount(admin.id, account.id, async resources => {
    assert.equal(resources.listingDraftIds.length, 2);
    await assert.rejects(store.withAccountArtifactWrite(`auto-listing/${first.draft.id}/late.png`, async () => 'bad'), /DELETION_IN_PROGRESS/);
  });
  assert.equal(await store.getListingDraft(admin.id, second.draft.id), undefined);
});
