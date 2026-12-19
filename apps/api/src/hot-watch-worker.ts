import type { Pool } from 'pg';
import type { AppRuntime } from './app.js';
import { hotProducts } from './hot-product-analysis.js';
import { saveSamples, today, type Sample, type Scope } from './hot-history.js';
import { audience, decode, transaction } from './notification-settings.js';

export class HotWatchWorker {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private cleanup = 0;
  constructor(
    private pool: Pool,
    private app: AppRuntime,
  ) {}
  start() {
    const tick = () => {
      void this.poll().catch(() => console.error('HOT_WATCH_FAILED'));
    };
    this.timer = setInterval(tick, 30000);
    tick();
  }
  async stop() {
    clearInterval(this.timer);
    await this.running;
  }
  poll() {
    return (this.running ??= this.run().finally(() => {
      this.running = undefined;
    }));
  }
  private async run() {
    if (Date.now() > this.cleanup) {
      await this.pool.query(`delete from products.hot_samples where day<${today}-6`);
      this.cleanup = Date.now() + 3600000;
    }
    const job = (
      await this.pool
        .query(`with candidate as (select s.id from products.hot_watches s join accounts.accounts a on a.id=s.account_id
 where s.due<=now() and a.status='connected' and a.transport_status='connected' and a.transport_seen_at between now()-interval '15 seconds' and now() and ${audience} order by s.due limit 1 for update of s skip locked)
 update products.hot_watches w set lease=gen_random_uuid(),due=now()+interval '5 minutes' from candidate where candidate.id=w.id returning w.*`)
    ).rows[0];
    if (!job) return;
    const { admin_id: admin, account_id: account, topic, kind } = job;
    const ids: Scope = [admin, account];
    const at = new Date().toISOString();
    try {
      let items: Sample[];
      if (kind === 'market') {
        const result = await hotProducts(this.app.store, this.app.products, this.app.xianyu, admin, {
          accountId: account,
          source: 'market',
          keyword: topic,
          limit: '50',
        });
        items = result.products;
      } else {
        const r = await this.app.xianyu.fetchItemDetail(admin, account, topic);
        if (
          !r.success ||
          String(r.summary.itemId) !== topic ||
          r.summary.priceMinor == null ||
          !Number.isSafeInteger(r.summary.priceMinor) ||
          r.summary.priceMinor < 0
        )
          throw Error('NO_PRICE');
        items = [
          {
            productId: topic,
            title: job.title,
            categoryCode: '',
            priceMinor: r.summary.priceMinor,
            wantCount: null,
          },
        ];
      }
      await transaction(this.pool, async (db) => {
        const valid = await db.query(
          `select s.id from products.hot_watches s join accounts.accounts a on a.id=s.account_id where s.id=$1 and s.lease=$2 and ${audience} for update of s`,
          [job.id, job.lease],
        );
        if (!valid.rowCount) return;
        const previous = (
          await db.query(
            `select distinct on(item) item,wants::float8,price::float8 from products.hot_samples
 where admin_id=$1 and account_id=$2 and kind=$3 and topic=$4 and day>=${today}-6
 and ($3='price' or (day<${today} and wants is not null)) order by item,day desc`,
            [...ids, kind, topic],
          )
        ).rows;
        await saveSamples(db, ids, kind, topic, items, at);
        let message = '';
        if (job.threshold != null) {
          if (kind === 'price') {
            const before = previous[0]?.price ?? job.baseline,
              after = items[0].priceMinor!;
            if (before != null && Math.abs(after - before) >= job.threshold)
              message =
                job.title +
                ' · ¥' +
                (before / 100).toFixed(2) +
                ' → ¥' +
                (after / 100).toFixed(2) +
                '\nhttps://www.goofish.com/item?id=' +
                topic;
          } else {
            const hits = items
              .map((i) => ({ i, base: previous.find((r) => r.item === i.productId)?.wants }))
              .filter(
                ({ i, base }) => base != null && i.wantCount != null && i.wantCount - base >= job.threshold,
              )
              .sort((a, b) => b.i.wantCount! - b.base - (a.i.wantCount! - a.base));
            if (hits.length)
              message =
                topic +
                ' · ' +
                hits.length +
                ' 件达到阈值\n' +
                hits
                  .slice(0, 3)
                  .map(
                    ({ i, base }) =>
                      i.title.slice(0, 40) +
                      ' 新增 ' +
                      (i.wantCount! - base) +
                      ' 人想要\nhttps://www.goofish.com/item?id=' +
                      i.productId,
                  )
                  .join('\n');
          }
        }
        if (message) {
          const s = (
            await db.query(
              'select revision,secret from accounts.notification_settings where admin_id=$1 and account_id=$2 for share',
              ids,
            )
          ).rows[0];
          let enabled = false;
          if (s) {
            try {
              enabled = decode(s.secret, this.app.config.credentialEncryptionKey).wechat;
            } catch {
              console.error('HOT_WATCH_NOTIFICATION_KEY_INVALID');
            }
          }
          if (enabled)
            await db.query(
              `insert into accounts.notification_jobs(admin_id,account_id,revision,channel,event,watch_id,hot_day,hot_message)
 values($1,$2,$3,'wechat',$4,$5,${today},$6) on conflict do nothing`,
              [...ids, s.revision, kind === 'price' ? 'price' : 'breakout', job.id, message],
            );
        }
        await db.query(
          "update products.hot_watches set due=now()+interval '6 hours',checked=now(),problem=$2,lease=null where id=$1",
          [job.id, items.length ? null : '本次无有效样本'],
        );
      });
    } catch {
      await this.pool.query(
        "update products.hot_watches set due=now()+interval '6 hours',checked=now(),problem='读取失败，请检查登录状态或商品是否在售',lease=null where id=$1 and lease=$2",
        [job.id, job.lease],
      );
    }
  }
}
