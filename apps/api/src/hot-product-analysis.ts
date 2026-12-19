import type { Pool } from 'pg';
import { history, saveSamples } from './hot-history.js';
import type { ProductRecord, Store } from './domain.js';
import { ServiceError, type ProductService } from './services.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';

function obj(x: unknown): Record<string, unknown> {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}
function count(x: unknown) {
  const n = typeof x === 'string' && /^\d+$/.test(x.trim()) ? Number(x) : x;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function label(x: unknown) {
  return typeof x === 'string' ? x.trim() : count(x) !== null ? String(x) : '';
}
function storeItem(product: ProductRecord) {
  const detail = obj(obj(product.attributes.xianyu).detail),
    s = obj(detail.summary);
  // Historical summary.soldCount sometimes contains the seller's lifetime total.
  const raw = obj(obj(obj(detail.rawResponse).data).itemDO);
  return {
    productId: product.id,
    itemId: product.externalProductRef,
    title: product.title,
    categoryCode: product.categoryCode?.trim() || label(s.categoryId) || '未分类',
    priceMinor: product.priceMinor,
    browseCount: count(s.browseCount),
    wantCount: count(s.wantCount),
    favoriteCount: count(s.collectCount) ?? count(s.favoriteCount) ?? count(s.interactFavoriteCount),
    soldCount: count(raw.soldCnt),
    detailSyncedAt: label(detail.syncedAt) || undefined,
  };
}
type Item = ReturnType<typeof storeItem>;
function summarize(items: Item[], market: boolean, limit: number) {
  const measured = items.filter((i) =>
    market
      ? i.wantCount !== null
      : [i.wantCount, i.browseCount, i.favoriteCount, i.soldCount].some((n) => n !== null),
  );
  function total(key: 'wantCount' | 'browseCount' | 'favoriteCount' | 'soldCount') {
    const values = measured.map((i) => i[key]).filter((v) => v !== null);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  }
  const prices = items
    .map((i) => i.priceMinor)
    .filter((n): n is number => n != null)
    .sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const medianPriceMinor = prices.length
    ? Math.round((prices[mid] + prices[Math.floor((prices.length - 1) / 2)]) / 2)
    : null;
  const products = measured
    .sort(
      (a, b) =>
        (b.wantCount ?? -1) - (a.wantCount ?? -1) ||
        (b.browseCount ?? -1) - (a.browseCount ?? -1) ||
        a.productId.localeCompare(b.productId),
    )
    .slice(0, limit);
  return {
    totalProductCount: items.length,
    measuredProductCount: measured.length,
    medianPriceMinor,
    priceCount: prices.length,
    wantCount: total('wantCount'),
    browseCount: total('browseCount'),
    favoriteCount: total('favoriteCount'),
    soldCount: total('soldCount'),
    products,
  };
}
export function analyzeHotProducts(
  products: readonly ProductRecord[],
  options: { accountId: string; categoryCode?: string; limit?: number },
) {
  const items = products
    .filter((p) => p.accountId === options.accountId && p.status === 'published')
    .map(storeItem);
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const group = groups.get(item.categoryCode) ?? [];
    group.push(item);
    groups.set(item.categoryCode, group);
  }
  const categories = Array.from(groups, ([categoryCode, g]) => ({
    categoryCode,
    productCount: g.length,
  })).sort((a, b) => b.productCount - a.productCount);
  return {
    source: 'synced-product-details',
    categories,
    ...summarize(
      options.categoryCode ? (groups.get(options.categoryCode) ?? []) : items,
      false,
      options.limit ?? 10,
    ),
  };
}
function parseMarket(
  cards: unknown[],
  keyword: string,
  own: Set<string>,
  sellers: Set<string>,
  limit: number,
) {
  const items = new Map<string, Item>();
  let recognized = 0;
  for (const card of cards) {
    const main = obj(obj(obj(obj(card).data).item).main),
      ex = obj(main.exContent),
      args = obj(obj(main.clickParam).args);
    const id = label(args.item_id) || label(ex.itemId) || label(args.id),
      title = label(ex.title);
    if (!/^\d+$/.test(id) || !title) continue;
    recognized++;
    if (own.has(id) || sellers.has(label(args.seller_id)) || items.has(id)) continue;
    const price =
      label(args.displayPrice) ||
      label(args.price) ||
      (Array.isArray(ex.price) ? ex.price.map((p) => label(obj(p).text)).join('') : '');
    const amount = price.replace(/^[¥￥]/, '');
    const priceMinor = /^\d{1,10}(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : undefined;
    const tags = JSON.stringify(ex.fishTags ?? ex.tags ?? []).match(/(\d+(?:\.\d+)?)(万)?人想要/);
    const wantCount =
      count(args.wantNum) ??
      count(ex.wantCount) ??
      (tags ? count(Math.round(Number(tags[1]) * (tags[2] ? 10000 : 1))) : null);
    items.set(id, {
      productId: id,
      itemId: id,
      title,
      categoryCode: keyword,
      priceMinor,
      wantCount,
      browseCount: null,
      favoriteCount: null,
      soldCount: null,
      detailSyncedAt: undefined,
    });
  }
  if (cards.length && !recognized) throw new ServiceError(502, 'MARKET_FORMAT', '暂时无法识别闲鱼搜索结果');
  return {
    source: 'market-search',
    samples: [...items.values()],
    keyword,
    categories: [],
    ...summarize([...items.values()], true, limit),
  };
}
export async function hotProducts(
  store: Store,
  products: ProductService,
  client: XianyuMtopClient,
  admin: string,
  q: Record<string, string>,
  pool?: Pool,
) {
  const accountId = q.accountId?.trim(),
    keyword = q.keyword?.trim(),
    limit = Number(q.limit ?? 10);
  if (
    !accountId ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !['shop', 'market'].includes(q.source ?? 'shop') ||
    (q.source === 'market' && (!keyword || keyword.length > 60 || /[\u0000-\u001f]/.test(keyword)))
  )
    throw new ServiceError(422, 'VALIDATION_FAILED', '请选择账号、数据来源及有效的查询条件');
  const catalog = new Map<string, ProductRecord>();
  for (let page = 1; ; page++) {
    const result = await products.list(admin, {
      accountId,
      status: 'published',
      page,
      pageSize: 100,
      sortBy: 'createdAt',
      sortOrder: 'asc',
    });
    for (const p of result.items) catalog.set(p.id, p);
    if (page >= result.totalPages || !result.items.length) break;
  }
  const list = [...catalog.values()];
  const meta = { accountId, generatedAt: new Date().toISOString() };
  if (q.source !== 'market' || !keyword) {
    const result = analyzeHotProducts(list, { accountId, categoryCode: q.categoryCode, limit });
    if (!pool) return { ...meta, ...result };
    const samples = list.map(storeItem);
    await saveSamples(pool, [admin, accountId], 'shop', '', samples, meta.generatedAt);
    const ids = samples
      .filter((i) => !q.categoryCode || i.categoryCode === q.categoryCode)
      .map((p) => p.productId);
    return {
      ...meta,
      ...result,
      trend: await history(pool, [admin, accountId], 'shop', q.categoryCode ?? '', ids),
    };
  }
  const account = await store.getAccount(admin, accountId);
  if (!account) throw new ServiceError(403, 'FORBIDDEN', '无权访问该账号');
  const result = await client.callApi(
    admin,
    accountId,
    'mtop.taobao.idlemtopsearch.pc.search',
    '1.0',
    {
      keyword,
      pageNumber: 1,
      rowsPerPage: 30,
      fromFilter: false,
      sortField: '',
      sortValue: '',
      customDistance: '',
      gps: '',
      customGps: '',
      propValueStr: {},
      searchReqFromPage: 'pcSearch',
      extraFilterValue: '{}',
      userPositionJson: '{}',
    },
    {},
    { referer: 'https://www.goofish.com/search?q=' + encodeURIComponent(keyword) },
  );
  if (!result.success)
    throw new ServiceError(
      result.accountInvalid ? 409 : 502,
      'MARKET_UNAVAILABLE',
      result.accountInvalid ? '请先在账号管理检查登录与验证状态' : '闲鱼搜索暂不可用，请稍后重试',
    );
  const cards = obj(result.response?.data).resultList;
  if (!Array.isArray(cards)) throw new ServiceError(502, 'MARKET_FORMAT', '未获取到闲鱼搜索列表');
  const sellers = new Set(
    [account.sellerRef, account.platformUserId ?? '']
      .filter(Boolean)
      .map((id) => id.replace(/@goofish$/, '')),
  );
  const market = parseMarket(
    cards,
    keyword,
    new Set(list.map((p) => p.externalProductRef ?? '')),
    sellers,
    50,
  );
  const { samples, ...ranking } = market;
  if (!pool) return { ...meta, ...ranking, products: ranking.products.slice(0, limit) };
  await saveSamples(pool, [admin, accountId], 'market', keyword, samples, meta.generatedAt);
  return {
    ...meta,
    ...ranking,
    products: ranking.products.slice(0, limit),
    trend: await history(
      pool,
      [admin, accountId],
      'market',
      keyword,
      samples.map((p) => p.productId),
    ),
  };
}
