import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeHotProducts } from '../src/hot-product-analysis.js';
import type { ProductRecord } from '../src/domain.js';
import { fixture } from './invite-registration/test-support.mjs';

const product = (id: string, categoryCode: string, summary: Record<string, unknown>): ProductRecord => ({
  id,
  accountId: 'account-1',
  title: id,
  categoryCode,
  attributes: { xianyu: { detail: { summary } } },
  configVersion: 1,
  status: 'published',
  source: 'xianyu',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

test('ranks by wants and ignores historical seller sales', () => {
  const result = analyzeHotProducts(
    [
      product('a', 'digital', { browseCount: 100, wantCount: 5, collectCount: 2, soldCount: 1 }),
      product('b', 'digital', { browseCount: 20, wantCount: 10, favoriteCount: 5, soldCount: 2 }),
      product('c', 'audio', { browseCount: 10, wantCount: 0, soldCount: 0 }),
      product('d', 'audio', {}),
    ],
    { accountId: 'account-1', now: '2026-01-02T00:00:00.000Z' },
  );
  assert.equal(result.totalProductCount, 4);
  assert.equal(result.measuredProductCount, 3);
  assert.equal(result.products[0].productId, 'b');
  assert.equal(result.soldCount, null);
  assert.equal(result.favoriteCount, 7);
  assert.equal(result.wantCount, 15);
  assert.equal(result.categories[1].productCount, 2);
});

test('category filter is scoped and products without metrics are excluded', () => {
  const result = analyzeHotProducts(
    [product('a', 'digital', { browseCount: 2 }), product('b', 'audio', { browseCount: 20 })],
    { accountId: 'account-1', categoryCode: 'digital', limit: 1 },
  );
  assert.deepEqual(
    result.products.map((item) => item.productId),
    ['a'],
  );
  assert.equal(result.totalProductCount, 1);
});

test('hot endpoint reads only the scoped account catalog', async () => {
  const f = await fixture('postgres');
  try {
    const owner = await f.actor('hot-route@example.test');
    const account = await f.runtime.store.createAccount({
      adminId: owner.id,
      platform: 'xianyu',
      sellerRef: 'hot-route',
    });
    await f.runtime.store.createProduct({
      adminId: owner.id,
      accountId: account.id,
      title: '数字资料',
      categoryCode: 'digital',
      status: 'published',
      attributes: { xianyu: { detail: { summary: { browseCount: 30, wantCount: 4, soldCount: 1 } } } },
    });
    const response = await f.request('/api/v1/products/hot?accountId=' + account.id, owner);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.data.measuredProductCount, 1);
    assert.equal(response.body.data.categories[0].categoryCode, 'digital');
    const url = '/api/v1/products/hot?source=market&keyword=耳机&accountId=' + account.id;
    const other = await f.actor('other@example.test');
    assert.equal((await f.request(url, other)).status, 403);
    const card = (id: string, n?: number, seller = 'other') => ({
      data: {
        item: {
          main: {
            clickParam: { args: { item_id: id, seller_id: seller, wantNum: n, displayPrice: '15.80' } },
            exContent: { title: '耳机' + id },
          },
        },
      },
    });
    f.runtime.xianyu.callApi = async () => ({
      success: true,
      accountInvalid: false,
      cookieHeader: 'private',
      response: {
        data: {
          resultList: [card('1', 0), card('2', 22), card('2', 22), card('3', 99, 'hot-route'), card('4')],
        },
      },
    });
    const market = await f.request(url, owner);
    assert.equal(market.status, 200);
    assert.equal(market.body.data.totalProductCount, 3);
    assert.equal(market.body.data.medianPriceMinor, 1580);
    assert.deepEqual(
      market.body.data.products.map((p: any) => p.itemId),
      ['2', '1'],
    );
    assert.doesNotMatch(JSON.stringify(market.body), /private|seller_id/);
    f.runtime.xianyu.callApi = async () => ({
      success: true,
      accountInvalid: false,
      cookieHeader: '',
      response: {},
    });
    assert.equal((await f.request(url, owner)).status, 502);
    assert.equal((await f.request(url + '&limit=100', owner)).status, 422);
  } finally {
    await f.close();
  }
});
