import type { Pool, PoolClient } from 'pg';
import { audience, decode, transaction } from './notification-settings.js';
import { ServiceError } from './services.js';

export type Scope = [string, string];
export type Sample = {
  productId: string;
  title: string;
  wantCount: number | null;
  priceMinor?: number;
  detailSyncedAt?: string;
  categoryCode: string;
};
export type Kind = 'shop' | 'market' | 'price';
type Db = Pool | PoolClient;
export const today = "(now() at time zone 'Asia/Shanghai')::date";
export async function saveSamples(
  db: Db,
  ids: Scope,
  kind: Kind,
  topic: string,
  items: Sample[],
  at: string,
) {
  const rows = items
    .map((p) => ({
      item: p.productId,
      title: p.title.slice(0, 200),
      topic: kind === 'shop' ? p.categoryCode : topic,
      wants: p.wantCount,
      price: p.priceMinor,
      observed: kind === 'shop' ? p.detailSyncedAt : at,
    }))
    .filter(
      (r) => r.observed && Number.isFinite(Date.parse(r.observed)) && (r.wants != null || r.price != null),
    );
  if (!rows.length) return;
  await db.query(
    `insert into products.hot_samples as h(admin_id,account_id,kind,topic,item,day,observed,title,wants,price)
 select $1,$2,$3,topic,item,(observed at time zone 'Asia/Shanghai')::date,observed,title,wants,price
 from jsonb_to_recordset($4::jsonb) r(topic text,item text,observed timestamptz,title text,wants bigint,price bigint)
 where observed<=clock_timestamp() and (observed at time zone 'Asia/Shanghai')::date >= ${today}-6
 on conflict(admin_id,account_id,kind,topic,day,item) do update set
 observed=excluded.observed,title=excluded.title,wants=coalesce(excluded.wants,h.wants),price=coalesce(excluded.price,h.price)
 where excluded.observed>h.observed`,
    [...ids, kind, JSON.stringify(rows)],
  );
}
type Point = { day: string; item: string; title: string; wants: number | null; price: number | null };
export function trends(days: string[], rows: Point[]) {
  const map = new Map<string, Point[]>();
  for (const p of rows) {
    const arr = map.get(p.item) ?? [];
    arr.push(p);
    map.set(p.item, arr);
  }
  const series = Array.from(map, ([item, points]) => {
    const last = points.filter((p) => p.wants !== null).at(-1) ?? points[points.length - 1];
    const first = points.find((p) => p.wants !== null);
    const change = first && first.day !== last.day && last.wants != null ? last.wants - first.wants! : null;
    const rate = change !== null && first?.wants ? Math.round((change * 1000) / first.wants) / 10 : null;
    return {
      item,
      title: last.title,
      change,
      rate,
      from: first?.day,
      to: last.day,
      values: days.map((day) => points.find((p) => p.day === day)?.wants ?? null),
    };
  });
  return {
    days,
    series: series.sort(
      (a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity) || a.title.localeCompare(b.title),
    ),
  };
}
export async function history(db: Db, ids: Scope, kind: Kind, topic: string, items: string[]) {
  const days = (await db.query(`select (${today}-i)::text as day from generate_series(6,0,-1) i`)).rows.map(
    (r) => String(r.day),
  );
  const rows = await db.query(
    `select distinct on(day,item) day::text,item,title,wants::float8,price::float8 from products.hot_samples
 where admin_id=$1 and account_id=$2 and kind=$3 and ($4='' or topic=$4) and day>=${today}-6 and item=any($5::text[]) order by day,item,observed desc`,
    [...ids, kind, topic, items],
  );
  return trends(days, rows.rows);
}
export async function watches(pool: Pool, ids: Scope, key: string, body?: Record<string, unknown>) {
  return transaction(pool, async (db) => {
    const grant = await db.query(
      `select a.id from accounts.accounts a join (select $1::uuid admin_id,$2::uuid account_id) s on s.account_id=a.id where ${audience} for update of a`,
      ids,
    );
    if (!grant.rowCount) throw new ServiceError(403, 'FORBIDDEN', '需要账号管理权限');
    const settings = (
      await db.query(
        'select secret from accounts.notification_settings where admin_id=$1 and account_id=$2',
        ids,
      )
    ).rows[0];
    let wechat = false;
    if (settings) {
      try {
        wechat = decode(settings.secret, key).wechat;
      } catch {
        console.error('HOT_WATCH_NOTIFICATION_KEY_INVALID');
      }
    }
    if (body) {
      const { kind, action, threshold } = body;
      const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
      if (
        /[\u0000-\u001f]/.test(topic) ||
        (kind !== 'price' && kind !== 'market') ||
        !topic ||
        topic.length > 60 ||
        (kind === 'price' && !/^\d{1,24}$/.test(topic)) ||
        (action !== 'save' && action !== 'remove')
      )
        throw new ServiceError(422, 'VALIDATION_FAILED', '监控条件无效');
      const params = [...ids, kind, topic];
      const old = (
        await db.query(
          'select id,title from products.hot_watches where admin_id=$1 and account_id=$2 and kind=$3 and topic=$4',
          params,
        )
      ).rows[0];
      if (old) await db.query('select id from products.hot_watches where id=$1 for update', [old.id]);
      if (old)
        await db.query(
          "update accounts.notification_jobs set status='cancelled' where watch_id=$1 and status='queued'",
          [old.id],
        );
      if (action === 'remove') {
        await db.query(
          'delete from products.hot_watches where admin_id=$1 and account_id=$2 and kind=$3 and topic=$4',
          params,
        );
      } else {
        if (
          threshold != null &&
          (!Number.isInteger(threshold) || Number(threshold) < 1 || Number(threshold) > 1000000 || !wechat)
        )
          throw new ServiceError(422, 'INVALID_ALERT', '请先配置微信，并填写有效阈值');
        const n = await db.query(
          'select count(*)::int n from products.hot_watches where admin_id=$1 and account_id=$2',
          ids,
        );
        if (!old && n.rows[0].n >= 20) throw new ServiceError(422, 'WATCH_LIMIT', '每个账号最多 20 个监控');
        let title = topic,
          baseline = null;
        if (kind === 'price') {
          const prior = (
            await db.query(
              `select title,observed,price::float8 from products.hot_samples where admin_id=$1 and account_id=$2 and kind='market' and item=$3 and price is not null and day>=${today}-6 order by observed desc limit 1`,
              [...ids, topic],
            )
          ).rows[0];
          if (!prior && !old) throw new ServiceError(422, 'NO_PRICE', '请先查询带价格的市场商品');
          title = prior?.title ?? old.title;
          baseline = prior?.price ?? null;
          if (!old)
            await saveSamples(
              db,
              ids,
              'price',
              topic,
              [{ productId: topic, title, categoryCode: '', wantCount: null, priceMinor: prior.price }],
              prior.observed.toISOString(),
            );
        }
        await db.query(
          `insert into products.hot_watches(admin_id,account_id,kind,topic,title,threshold,baseline) values($1,$2,$3,$4,$5,$6,$7)
 on conflict(admin_id,account_id,kind,topic) do update set threshold=excluded.threshold,lease=null,due=now(),problem=null`,
          [...params, title, threshold ?? null, baseline],
        );
      }
    }
    const list = await db.query(
      `select w.kind,w.topic,w.title,w.threshold,w.checked,w.problem,w.due,w.baseline::float8 as baseline,
 (select json_agg(json_build_object('day',day,'price',price) order by day) from products.hot_samples h where w.kind='price' and h.kind=w.kind and h.admin_id=w.admin_id and h.account_id=w.account_id and h.topic=w.topic and day>=${today}-6) prices
 from products.hot_watches w where admin_id=$1 and account_id=$2 order by w.title`,
      ids,
    );
    return { wechat, items: list.rows };
  });
}
