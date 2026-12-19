import { useEffect, useState } from 'react';
import type { ProductsApi } from '../api';
import type { HotTrend, HotProductsVM, Watches, WatchInput } from '../types';
import './trends.css';

export function TrendPanel({ trend }: { trend: HotTrend }) {
  const [selected, setSelected] = useState('');
  const [percent, setPercent] = useState(false);
  const row = trend.series.find((i) => i.item === selected) ?? trend.series[0];
  if (!row) return null;
  const max = Math.max(1, ...row.values.map((n) => n ?? 0));
  const rising = trend.series
    .filter((i) => i.change != null && i.change > 0 && (!percent || i.rate != null))
    .sort((a, b) => (percent ? b.rate! - a.rate! : b.change! - a.change!))
    .slice(0, 10);
  return (
    <section className="trend-block">
      <h3>近 7 天 · 想要人数</h3>
      <select aria-label="趋势商品" value={row.item} onChange={(e) => setSelected(e.target.value)}>
        {trend.series.map((i) => (
          <option key={i.item} value={i.item}>
            {i.title}
          </option>
        ))}
      </select>
      <div className="trend-bars">
        {trend.days.map((day, i) => {
          const n = row.values[i];
          return (
            <div key={day}>
              <b>{n ?? '—'}</b>
              <div style={{ height: n == null ? 0 : Math.max(2, (80 * n) / max) }} />
              <small>{day.slice(5)}</small>
            </div>
          );
        })}
      </div>
      <p>北京时间每日最后一次有效记录。空白日期没有样本，刷新旧详情不会增加观测天数。</p>
      <header>
        <h3>涨幅榜</h3>
        <div className="trend-sort">
          <button aria-pressed={!percent} onClick={() => setPercent(false)}>
            新增人数
          </button>
          <button aria-pressed={percent} onClick={() => setPercent(true)}>
            增长率
          </button>
        </div>
      </header>
      <p>比较窗口内同一商品最早与最近的有效记录，至少需要两天。起点为 0 时不计算百分比。</p>
      {rising.length ? (
        rising.map((i) => (
          <button
            key={i.item}
            className="trend-rise"
            onClick={(e) => {
              setSelected(i.item);
              e.currentTarget.closest('section')?.scrollIntoView({ block: 'start' });
            }}
          >
            <span>
              {i.title}
              <small>
                {i.from?.slice(5)} 至 {i.to.slice(5)}
              </small>
            </span>
            <b>
              +{i.change} 人 · {i.rate == null ? '—' : '+' + i.rate + '%'}
            </b>
          </button>
        ))
      ) : (
        <p className="hot-empty">暂无可比较的上涨商品</p>
      )}
    </section>
  );
}
type Props = { api: ProductsApi; accountId: string; data?: HotProductsVM };
export function WatchPanel({ api, accountId, data }: Props) {
  const [list, setList] = useState<Watches>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    api
      .watches(accountId)
      .then((v) => {
        if (active) setList(v);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [accountId, api, reload]);
  async function save(input: WatchInput) {
    setBusy(true);
    setError('');
    try {
      setList(await api.watches(accountId, input));
    } catch (e) {
      setError(e instanceof Error ? e.message : '监控保存失败');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="trend-block">
      <header>
        <h3>市场监控</h3>
        <button className="btn ghost" disabled={busy} onClick={() => setReload((n) => n + 1)}>
          刷新监控
        </button>
      </header>
      <p>
        开启后，后台每 6
        小时检查一次，账号离线时暂停。每个监控每天最多推送一条微信。开启微信后，商品名称、链接和变动数据会发送至
        PushPlus。
      </p>
      {error && <p role="alert">{error}</p>}
      {list && (
        <>
          {!list.wechat && <p>微信未启用。可先保存监控，配置「设置 → 消息通知 → 微信」后再开启提醒。</p>}
          {data && <WatchForm key={data.keyword} data={data} list={list} busy={busy} save={save} />}
          <h3>正在监控 · {list.items.length}</h3>
          {list.items.map((w) => {
            const prices = w.prices ?? [],
              first = w.baseline ?? prices[0]?.price,
              last = prices.at(-1)?.price;
            return (
              <div className="watch-row" key={w.kind + w.topic}>
                <header>
                  <strong>
                    {w.kind === 'price' ? '竞品' : '品类'} · {w.title}
                  </strong>
                  <button
                    className="btn ghost"
                    disabled={busy}
                    onClick={() => save({ kind: w.kind, topic: w.topic, action: 'remove' })}
                  >
                    停止监控
                  </button>
                </header>
                {prices.length > 0 && (
                  <p>
                    {prices.map((p) => p.day.slice(5) + ' ¥' + (p.price / 100).toFixed(2)).join(' → ')}
                    {last != null && first != null && ' · 较开启时变化 ¥' + ((last - first) / 100).toFixed(2)}
                  </p>
                )}
                <p>
                  {w.threshold && list.wechat
                    ? (w.kind === 'price'
                        ? '与上次相比涨跌 ≥ ¥' + (w.threshold / 100).toFixed(2)
                        : '比上个采样日新增 ≥ ' + w.threshold + ' 人想要') + ' 时微信提醒'
                    : '仅记录数据'}{' '}
                  · {w.checked ? '上次检查 ' + new Date(w.checked).toLocaleString('zh-CN') : '等待首次检查'}
                </p>
                {w.problem && <p role="alert">{w.problem}</p>}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
function WatchForm({
  data,
  list,
  busy,
  save,
}: {
  data: HotProductsVM;
  list: Watches;
  busy: boolean;
  save: (input: WatchInput) => void;
}) {
  const [item, setItem] = useState('');
  const kind = item ? 'price' : 'market';
  const topic = item || data.keyword!;
  const old = list.items.find((i) => i.kind === kind && i.topic === topic);
  return (
    <form
      className="watch-form"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        save({
          kind,
          topic,
          action: 'save',
          threshold: fields.has('alert')
            ? Math.round(Number(fields.get('threshold')) * (item ? 100 : 1))
            : null,
        });
      }}
    >
      <select aria-label="监控对象" value={item} onChange={(e) => setItem(e.target.value)}>
        <option value="">品类 · {data.keyword}</option>
        {list.items
          .filter(
            (w) =>
              w.kind === 'price' &&
              !data.products.some((p) => p.productId === w.topic && p.priceMinor != null),
          )
          .map((w) => (
            <option key={w.topic} value={w.topic}>
              已监控 · {w.title}
            </option>
          ))}
        {data.products
          .filter((p) => p.priceMinor != null)
          .map((p) => (
            <option value={p.productId} key={p.productId}>
              竞品 · {p.title}
            </option>
          ))}
      </select>
      <div key={topic + kind + String(old?.threshold) + list.wechat}>
        <label>
          <input
            name="alert"
            type="checkbox"
            defaultChecked={!!old?.threshold && list.wechat}
            disabled={!list.wechat}
          />{' '}
          微信提醒
        </label>
        <label>
          {item ? '变价至少（元）' : '新增想要至少（人）'}
          <input
            name="threshold"
            type="number"
            required
            min={item ? 0.01 : 1}
            max={item ? 10000 : 1000000}
            step={item ? 0.01 : 1}
            defaultValue={old?.threshold ? old.threshold / (item ? 100 : 1) : item ? 1 : 20}
          />
        </label>
      </div>
      <button className="btn primary" disabled={busy}>
        {old ? '更新监控' : '开启监控'}
      </button>
    </form>
  );
}
