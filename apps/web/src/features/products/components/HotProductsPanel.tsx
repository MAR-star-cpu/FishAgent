import { TrendPanel, WatchPanel } from './TrendPanel';
import { useState, useEffect } from 'react';
import type { ProductsApi } from '../api';
import type { HotProductsVM } from '../types';
import './hot-products.css';

const format = (n?: number | null) => (n == null ? '—' : n.toLocaleString('zh-CN'));
const price = (n?: number | null) => (n == null ? '—' : '¥' + (n / 100).toFixed(2));
type Props = { api: ProductsApi; accountId: string; onBack: () => void };
export function HotProductsPanel({ api, accountId, onBack }: Props) {
  const [market, setMarket] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState<{ keyword?: string; categoryCode?: string }>({});
  const [data, setData] = useState<HotProductsVM>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setError('');
    setBusy(true);
    api
      .getHotProducts({ accountId, source: query.keyword ? 'market' : 'shop', ...query, limit: 10 })
      .then((value) => {
        if (active) setData(value);
      })
      .catch((e) => {
        if (active) setError(e.message || '读取失败，请稍后重试');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [api, accountId, query]);
  const visible =
    data && (market ? data.source === 'market-search' : data.source === 'synced-product-details');
  const search = (word: string) => {
    setKeyword(word);
    setQuery({ keyword: word.trim() });
  };
  return (
    <article className="card hot-panel">
      <header>
        <h2>热点商品</h2>
        <button className="btn ghost" onClick={onBack}>
          返回商品目录
        </button>
      </header>
      <div className="hot-tabs">
        {['我的店铺', '闲鱼市场'].map((label, i) => (
          <button
            key={label}
            aria-pressed={market === !!i}
            disabled={busy}
            onClick={() => {
              if (market === !!i) return;
              setMarket(!!i);
              setError('');
              setData(undefined);
              if (!i) setQuery({ categoryCode: category });
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {market ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (keyword.trim() && !busy) search(keyword);
            }}
          >
            <input
              aria-label="市场品类或关键词"
              value={keyword}
              maxLength={60}
              placeholder="输入品类或关键词，如降噪耳机"
              onChange={(e) => setKeyword(e.target.value)}
            />
            <button className="btn primary" disabled={busy || !keyword.trim()}>
              查询市场
            </button>
          </form>
          <div className="hot-tags">
            {['手机', '蓝牙耳机', '相机', '游戏机', '自行车', '家居', '办公用品'].map((k) => (
              <button key={k} disabled={busy} onClick={() => search(k)}>
                {k}
              </button>
            ))}
          </div>
          <p>使用当前账号搜索品类关键词，取首屏去重样本，排除可识别的本店商品。仅代表本次搜索结果。</p>
        </>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQuery({ categoryCode: category });
            }}
          >
            <select
              aria-label="店铺分类"
              value={category}
              disabled={busy}
              onChange={(e) => {
                setCategory(e.target.value);
                setQuery({ categoryCode: e.target.value });
              }}
            >
              <option value="">全部分类</option>
              {data?.categories.map((c) => (
                <option key={c.categoryCode} value={c.categoryCode}>
                  {c.categoryCode} · {c.productCount} 件
                </option>
              ))}
            </select>
            <button className="btn ghost" disabled={busy}>
              刷新统计
            </button>
          </form>
          <p>仅统计当前账号已发布商品。请在商品目录同步闲鱼并刷新商品详情，随后刷新统计。</p>
        </>
      )}
      {busy ? (
        <p role="status">正在读取数据…</p>
      ) : error ? (
        <p role="alert">
          {error}{' '}
          <button className="btn" onClick={() => setQuery({ ...query })}>
            重试
          </button>
        </p>
      ) : visible && data ? (
        <>
          {' '}
          <Ranking data={data} market={market} category={category} />
          {data.trend && <TrendPanel key={data.generatedAt} trend={data.trend} />}
        </>
      ) : null}
      {market && (
        <WatchPanel api={api} accountId={accountId} data={!busy && !error && visible ? data : undefined} />
      )}
    </article>
  );
}
function Ranking({ data, market, category }: { data: HotProductsVM; market: boolean; category: string }) {
  const metrics = [
    [market ? '市场样本' : '已发布商品', format(data.totalProductCount)],
    ['可参与排名', format(data.measuredProductCount)],
    ['想要合计', format(data.wantCount)],
    ['挂牌价中位数', price(data.medianPriceMinor)],
    ...(market
      ? []
      : [
          ['浏览合计', format(data.browseCount)],
          ['收藏合计', format(data.favoriteCount)],
          ['单品已售合计', format(data.soldCount)],
        ]),
  ];
  return (
    <section>
      <h3>{data.keyword || category || '全部分类'} · 热度排行</h3>
      <div className="hot-stats">
        {metrics.map(([k, v]) => (
          <div key={k}>
            {k}
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <p>
        按累计想要人数降序，最多显示 10 件。缺失值显示为 —，合计仅含已知值。中位价基于 {data.priceCount}{' '}
        件有价格的商品。
      </p>
      {!data.products.length ? (
        <p className="hot-empty">
          {!data.totalProductCount
            ? '暂无匹配商品'
            : market
              ? '样本未提供想要人数，暂无法排名。'
              : '暂无互动指标，请先刷新商品详情。'}
        </p>
      ) : (
        <ol>
          {data.products.map((item, i) => (
            <li key={item.productId}>
              <b>{i + 1}</b>
              <div className="hot-title">
                {item.itemId && /^\d+$/.test(item.itemId) ? (
                  <a href={'https://www.goofish.com/item?id=' + item.itemId} target="_blank" rel="noreferrer">
                    {item.title}
                  </a>
                ) : (
                  item.title
                )}
                {!market && (
                  <small>
                    {item.categoryCode} ·{' '}
                    {item.detailSyncedAt
                      ? new Date(item.detailSyncedAt).toLocaleString('zh-CN')
                      : '详情时间未知'}
                  </small>
                )}
              </div>
              <span>{price(item.priceMinor)}</span>
              <div className="hot-counts">
                <strong>想要 {format(item.wantCount)}</strong>
                {!market && (
                  <>
                    <span>浏览 {format(item.browseCount)}</span>
                    <span>收藏 {format(item.favoriteCount)}</span>
                    <span>已售 {format(item.soldCount)}</span>
                  </>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      <p>统计时间 {new Date(data.generatedAt).toLocaleString('zh-CN')}</p>
    </section>
  );
}
