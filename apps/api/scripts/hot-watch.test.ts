import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './invite-registration/test-support.mjs';
import { HotWatchWorker } from '../src/hot-watch-worker.js';
import { NotificationWorker } from '../src/notification-worker.js';
import { trends, today } from '../src/hot-history.js';

test('zero baseline, gaps, negative and positive trends', () => {
  const days = ['01', '02', '03'];
  const rows = [0, 20, 30].flatMap((wants, i) => [
    { item: String(i), title: 'A', wants, day: '01', price: null },
    { item: String(i), title: 'A', wants: 25, day: '03', price: null },
  ]);
  const { series } = trends(days, rows);
  assert.deepEqual(
    series.map((s) => s.change),
    [25, 5, -5],
  );
  assert.equal(series[0].rate, null);
  assert.equal(series[1].rate, 25);
  assert.deepEqual(series[0].values, [0, null, 25]);
});
test('scoped subscriptions, scheduled samples, exact item pricing, daily dedupe and cancellation', async () => {
  const f = await fixture('postgres');
  try {
    const owner = await f.actor('tracker@example.test'),
      other = await f.actor('outsider@example.test');
    const a = await f.runtime.store.createAccount({
      adminId: owner.id,
      platform: 'xianyu',
      sellerRef: 'seller',
    });
    await f.runtime.store.setAccountTransport({ adminId: owner.id, accountId: a.id, status: 'connected' });
    const pool = f.db.pool;
    const product = await f.runtime.store.createProduct({
      adminId: owner.id,
      accountId: a.id,
      title: '店铺商品',
      categoryCode: '数码',
      status: 'published',
    });
    for (const days of [2, 0]) {
      await f.runtime.store.persistXianyuItemDetail({
        adminId: owner.id,
        productId: product.id,
        itemId: '987',
        summary: { wantCount: days ? 0 : 8 },
        rawResponse: {},
        assets: [],
        imageUrls: [],
        syncedAt: new Date(Date.now() - days * 86400000).toISOString(),
        sourcePayloadDigest: 'test',
      });
    }
    const shop = await f.request('/api/v1/products/hot?accountId=' + a.id, owner);
    assert.equal(shop.body.data.trend.series[0].change, 8);
    assert.equal(shop.body.data.trend.series[0].rate, null);
    const path = '/api/v1/products/hot/watches?accountId=' + a.id;
    const query = '/api/v1/products/hot?accountId=' + a.id + '&source=market&keyword=耳机';
    const post = (body: object, url = path) =>
      f.request(url, { ...owner, method: 'POST', key: crypto.randomUUID(), body });
    const watch = { action: 'save', kind: 'market', topic: '耳机', threshold: 10 };
    assert.equal((await f.request(path, other)).status, 403);
    assert.equal((await post(watch)).status, 422);
    assert.equal(
      (
        await post(
          { action: 'save', revision: 0, wechat: true, email: false, token: 'fixture-only-token' },
          '/api/v1/accounts/' + a.id + '/notifications',
        )
      ).status,
      200,
    );
    let wants = 10;
    f.runtime.xianyu.callApi = async () => ({
      success: true,
      accountInvalid: false,
      cookieHeader: '',
      response: {
        data: {
          resultList: [
            {
              data: {
                item: {
                  main: {
                    clickParam: { args: { item_id: '123', wantNum: wants, displayPrice: '89' } },
                    exContent: { title: '耳机' },
                  },
                },
              },
            },
          ],
        },
      },
    });
    f.runtime.xianyu.fetchItemDetail = async () => ({
      success: true,
      accountInvalid: false,
      cookieHeader: '',
      summary: { itemId: '123', priceMinor: 7500 },
    });
    const result = await f.request(query, owner);
    assert.equal(result.body.data.trend.days.length, 7);
    assert.equal(result.body.data.trend.series[0].change, null);
    assert.equal((await post(watch)).status, 200);
    const price = { ...watch, kind: 'price', topic: '123', threshold: 100 };
    assert.equal((await post(price)).status, 200);
    await pool.query(
      `update products.hot_samples set day=${today}-1,observed=now()-interval '1 day' where kind<>'shop'`,
    );
    wants = 28;
    const poll = () => new HotWatchWorker(pool, f.runtime).poll();
    await Promise.all([poll(), poll()]);
    const jobs = async () =>
      (await pool.query('select event,status,hot_message from accounts.notification_jobs order by event'))
        .rows;
    assert.deepEqual(
      (await jobs()).map((j) => j.event),
      ['breakout', 'price'],
      JSON.stringify((await f.request(path, owner)).body),
    );
    assert.match((await jobs())[0].hot_message, /18/);
    assert.match((await jobs())[1].hot_message, /75.00/);
    assert.equal((await f.request(query, owner)).body.data.trend.series[0].rate, 180);
    await pool.query('update products.hot_watches set due=now()');
    await Promise.all([poll(), poll()]);
    assert.equal((await jobs()).length, 2);
    await post({ ...price, action: 'remove' });
    assert.equal((await jobs())[1].status, 'cancelled');
    const sent: string[] = [];
    await new NotificationWorker(
      pool,
      f.runtime.config.credentialEncryptionKey,
      async (_p, c, e, _name, _date, msg) => {
        sent.push(c + e + msg);
      },
    ).poll();
    assert.equal(sent.length, 1);
    assert.match(sent[0], /wechatbreakout.*耳机/);
    await f.runtime.store.setAccountTransport({ adminId: owner.id, accountId: a.id, status: 'disconnected' });
    await pool.query('update products.hot_watches set due=now(),checked=null');
    await poll();
    assert.equal((await f.request(path, owner)).body.data.items[0].checked, null);
    await f.runtime.store.revokeScope(owner.id, a.id, 'manage');
    assert.equal((await f.request(path, owner)).status, 403);
  } finally {
    await f.close();
  }
});
