import type { AutomationExecutionLedgerRecord, OrderRecord, ProductRecord } from './domain.js';
import type { Pool } from 'pg';

export interface DashboardPeriod {
  accountId: string;
  todayStart: number;
  start: number;
  end: number;
  bucketMs: number;
}

export interface DashboardBucket {
  orderMinor: number;
  salesMinor: number;
  attempts: number;
  successes: number;
}

export interface DashboardMetrics {
  totalSalesMinor: number;
  today: DashboardBucket;
  buckets: Record<string, DashboardBucket>;
  pendingCount: number;
  unreadCount: number;
  rank: Array<{ title: string; status: string; configured: boolean; count: number }>;
  recent: Array<Pick<OrderRecord, 'orderNo' | 'updatedAt' | 'deliveryStatus'>>;
  pending: Array<Pick<OrderRecord, 'id' | 'itemTitle' | 'deliveryStatus' | 'deliveryFailReason'>>;
}

const DAY_MS = 86_400_000;
const empty = (): DashboardBucket => ({ orderMinor: 0, salesMinor: 0, attempts: 0, successes: 0 });

export function memoryDashboardMetrics(period: DashboardPeriod, orders: OrderRecord[], products: ProductRecord[],
  executions: ReadonlyMap<string, AutomationExecutionLedgerRecord>, unreadCount: number): DashboardMetrics {
  const counts = new Map<string, number>();
  const byTitle = new Map<string, string | undefined>();
  for (const p of products) byTitle.set(p.title, byTitle.has(p.title) ? undefined : p.id);
  const metrics: DashboardMetrics = { totalSalesMinor: 0, today: empty(), buckets: {}, pendingCount: 0,
    unreadCount, rank: [], recent: [], pending: [] };
  orders.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
  metrics.recent = orders.slice(0, 8).map(({ orderNo, updatedAt, deliveryStatus }) => ({ orderNo, updatedAt, deliveryStatus }));
  for (const order of orders) {
    const at = Date.parse(order.createdAt);
    const productId = order.productId || byTitle.get(order.itemTitle);
    if (productId) counts.set(productId, (counts.get(productId) ?? 0) + 1);
    const paid = order.paymentStatus === 'paid';
    if (paid) metrics.totalSalesMinor += order.amountMinor;
    const ledger = executions.get(`paid_auto_delivery:${period.accountId}:${order.orderNo}`);
    const outcome = ledger?.status === 'completed' ? (ledger.result as { status?: string } | undefined)?.status : undefined;
    if (paid && order.deliveryStatus !== 'delivered' && order.deliveryStatus !== 'cancelled') {
      metrics.pendingCount++;
      if (metrics.pending.length < 8) metrics.pending.push({ id: order.id, itemTitle: order.itemTitle,
        deliveryStatus: order.deliveryStatus, deliveryFailReason: order.deliveryFailReason });
    }
    const add = (bucket: DashboardBucket) => {
      bucket.orderMinor += order.amountMinor;
      if (!paid) return;
      bucket.salesMinor += order.amountMinor;
      if (order.deliveryStatus === 'cancelled' || !outcome || !['succeeded', 'failed', 'manual_review', 'unknown'].includes(outcome)) return;
      bucket.attempts++;
      if (outcome === 'succeeded' && order.deliveryStatus === 'delivered') bucket.successes++;
    };
    if (at >= period.todayStart && at < period.todayStart + DAY_MS) add(metrics.today);
    if (at >= period.start && at < period.end) add(metrics.buckets[Math.floor((at - period.start) / period.bucketMs)] ??= empty());
  }
  metrics.rank = products.sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0)
    || b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    .slice(0, 5).map(p => ({ title: p.title, status: p.status, configured: Boolean(p.couponBatches?.length), count: counts.get(p.id) ?? 0 }));
  return metrics;
}

// Use one snapshot for amounts, ledger results and ranks. Only the displayed
// rows leave PostgreSQL. Keep amounts in minor units until the API boundary.
export async function postgresDashboardMetrics(pool: Pool, adminId: string, period: DashboardPeriod): Promise<DashboardMetrics> {
  const { rows } = await pool.query<{ metrics: DashboardMetrics }>(`
    with scoped as (
      select distinct account_id from auth.account_scopes where admin_id=$1 and account_id=$2 and status='active'
        and (expires_at is null or expires_at>now())
    ), facts as (
      select o.id, o.order_no, o.product_id, o.item_title, o.amount_minor, o.created_at, o.updated_at,
        o.payment_status='paid' as paid, o.delivery_status, o.delivery_fail_reason,
        o.payment_status='paid' and o.delivery_status not in ('delivered','cancelled') as pending,
        case when o.payment_status='paid' and o.delivery_status<>'cancelled' and l.status='completed'
          then l.result_json->>'status' end as outcome
      from orders.orders o join scoped s on s.account_id=o.account_id
      left join automation.execution_ledger l on l.execution_key=('paid_auto_delivery:' || o.account_id::text || ':' || o.order_no)
        and (o.created_at >= $3 and o.created_at < $4 or o.created_at >= $5 and o.created_at < $6)
    ), periods as (
      select 'today' as k, f.* from facts f where created_at >= $3 and created_at < $4
      union all
      select floor(extract(epoch from (created_at - $5::timestamptz))*1000 / $7::numeric)::text, f.*
        from facts f where created_at >= $5 and created_at < $6
    ), buckets as (
      select k, jsonb_build_object('orderMinor', sum(amount_minor),
        'salesMinor', coalesce(sum(amount_minor) filter (where paid),0),
        'attempts', count(*) filter (where outcome in ('succeeded','failed','manual_review','unknown')),
        'successes', count(*) filter (where outcome='succeeded' and delivery_status='delivered')) as value
      from periods group by k
    ), visible_products as (
      select p.id,p.title,p.status,p.updated_at,count(*) over (partition by p.title) as title_count
      from products.products p join scoped s on s.account_id=p.account_id
      where p.deleted_at is null and p.archived_at is null and p.status<>'archived'
    ), totals as (
      select product_id,case when product_id is null then item_title end as fallback_title,count(*) as n
      from facts group by 1,2
    ), ranking as (
      select p.title,p.status,p.id,p.updated_at,coalesce(m.n,0)+coalesce(u.n,0) as count,
        exists (select 1 from coupons.coupon_bindings b join coupons.coupon_batches cb on cb.id=b.coupon_batch_id
          where b.product_id=p.id and b.status='active' and cb.status<>'voided') as configured
      from visible_products p left join totals m on p.id::text=m.product_id
        left join totals u on u.product_id is null and u.fallback_title=p.title and p.title_count=1
      order by count desc, p.updated_at desc, p.title, p.id limit 5
    ), recent as (
      select order_no as "orderNo", updated_at as "updatedAt", delivery_status as "deliveryStatus"
      from facts order by updated_at desc, id desc limit 8
    ), pending_orders as (
      select id,item_title as "itemTitle",delivery_status as "deliveryStatus",delivery_fail_reason as "deliveryFailReason"
      from facts where pending order by updated_at desc, id desc limit 8
    )
    select jsonb_build_object(
      'totalSalesMinor',coalesce(sum(amount_minor) filter (where paid),0),
      'today',coalesce((select value from buckets where k='today'), '{"orderMinor":0,"salesMinor":0,"attempts":0,"successes":0}'::jsonb),
      'buckets',coalesce((select jsonb_object_agg(k,value) from buckets where k<>'today'),'{}'),
      'pendingCount',count(*) filter (where pending),
      'unreadCount',(select count(*) from messages.conversations c join scoped s on s.account_id=c.account_id where c.deleted_at is null and c.unread_count>0),
      'rank',coalesce((select jsonb_agg(to_jsonb(r)-'id'-'updated_at' order by count desc,updated_at desc,title,id) from ranking r),'[]'),
      'recent',coalesce((select jsonb_agg(r) from recent r),'[]'),
      'pending',coalesce((select jsonb_agg(p) from pending_orders p),'[]')
    ) as metrics from facts`, [adminId, period.accountId, new Date(period.todayStart), new Date(period.todayStart + DAY_MS),
      new Date(period.start), new Date(period.end), period.bucketMs]);
  return rows[0]!.metrics;
}
