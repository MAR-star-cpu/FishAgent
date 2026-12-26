import type { AccountRecord, ConversationRecord, Store } from './domain.js';
import type { DashboardBucket, DashboardMetrics } from './dashboard-metrics.js';
import { messageConnectionStatus } from './account-connection.js';
import { ServiceError } from './services.js';

export interface DashboardTrendPoint {
  label: string;
  orderAmount: number;
  salesAmount: number;
  autoProcessRate: number;
  autoDeliveryAttempts: number;
  autoDeliverySuccesses: number;
}

export type DashboardRange = 'today' | '3d' | '7d' | '1m' | 'custom';

export interface DashboardQuery {
  accountId?: string;
  range?: DashboardRange;
  from?: string;
  to?: string;
}

export interface DashboardSnapshot {
  totalSales: number;
  todayOrderAmount: number;
  selectedRangeSales: number;
  autoProcessRate: number;
  autoDeliveryAttempts: number;
  autoDeliverySuccesses: number;
  pendingManualCount: number;
  trend: DashboardTrendPoint[];
  health: Array<{ label: string; value: string; tone: 'ok' | 'warn' | 'danger' | 'info' | 'gray' }>;
  productRank: Array<{ title: string; subtitle: string; orders: string; deliveryConfig: '已就绪' | '待配置'; status: string; tone: 'ok' | 'warn' | 'danger' | 'info' | 'gray' }>;
  recentActivity: Array<{ time: string; text: string; status: string; tone: 'ok' | 'warn' | 'danger' | 'info' | 'gray'; href?: string }>;
  riskTodos: Array<{ id: string; title: string; detail?: string; severity: 'high' | 'medium' | 'low'; href: string }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const ACTIVITY_LIMIT = 8;
const RISK_LIMIT = 8;
const DASHBOARD_RANGES: readonly DashboardRange[] = ['today', '3d', '7d', '1m', 'custom'];

/**
 * Read-only dashboard projection. The service deliberately composes Store
 * queries instead of reaching into PostgreSQL so MemoryStore and Postgres
 * share the exact same aggregation behavior and authorization boundary.
 */
export class DashboardService {
  constructor(private readonly store: Store) {}

  async getSnapshot(adminId: string, query?: DashboardQuery): Promise<DashboardSnapshot>;
  async getSnapshot(adminId: string, now?: Date, query?: DashboardQuery): Promise<DashboardSnapshot>;
  async getSnapshot(adminId: string, nowOrQuery: Date | DashboardQuery = new Date(), query: DashboardQuery = {}): Promise<DashboardSnapshot> {
    const now = nowOrQuery instanceof Date ? nowOrQuery : new Date();
    const resolvedQuery = nowOrQuery instanceof Date ? query : nowOrQuery;
    const accountId = resolvedQuery.accountId?.trim();
    if (!accountId) throw new ServiceError(422, 'VALIDATION_FAILED', 'accountId is required for dashboard snapshot');
    if (!(await this.store.hasAccountScope(adminId, accountId))) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    const trendWindow = resolveTrendWindow(now, resolvedQuery);
    const bucketMs = trendWindow.granularity === 'hour' ? HOUR_MS : DAY_MS;
    const [account, metrics, coupons, conversationsResult, reply] = await Promise.all([
      this.store.getAccount(adminId, accountId),
      this.store.dashboardMetrics(adminId, { accountId, todayStart: startOfUtcDay(now), start: trendWindow.start, end: trendWindow.end, bucketMs }),
      this.store.listCouponBatches(adminId, { accountId, page: 1, pageSize: 1, status: 'active' }),
      this.store.listConversations(adminId, { accountId, limit: ACTIVITY_LIMIT, unreadOnly: true }),
      this.store.getAutoReplyAgentConfig(adminId, accountId),
    ]);
    if (!account) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    const trend: DashboardTrendPoint[] = [];
    let selectedMinor = 0;
    for (let at = trendWindow.start, k = 0; at < trendWindow.end; at += bucketMs, k++) {
      const bucket = metrics.buckets[k];
      selectedMinor += bucket?.salesMinor ?? 0;
      const date = new Date(at);
      trend.push({
        label: trendWindow.granularity === 'hour' ? hourLabel(date) : dayLabel(date, trendWindow.dayCount),
        orderAmount: (bucket?.orderMinor ?? 0) / 100,
        salesAmount: (bucket?.salesMinor ?? 0) / 100,
        ...automationRate(bucket),
      });
    }
    const needsAttention = ['expired', 'disconnected', 'degraded', 'verification_required'].includes(account.status)
      || (account.status === 'connected' && messageConnectionStatus(account, now.getTime()) === 'offline');
    const accountRisks = needsAttention ? [account] : [];
    return {
      totalSales: metrics.totalSalesMinor / 100,
      todayOrderAmount: metrics.today.salesMinor / 100,
      selectedRangeSales: selectedMinor / 100,
      ...automationRate(metrics.today),
      pendingManualCount: metrics.pendingCount + metrics.unreadCount + accountRisks.length,
      trend,
      health: buildHealth(account, coupons.total > 0, now, reply?.enabled),
      productRank: buildProductRank(metrics.rank),
      recentActivity: buildRecentActivity(metrics.recent, conversationsResult.items, now),
      riskTodos: buildRiskTodos(accountRisks, metrics.pending, conversationsResult.items),
    };
  }
}

function automationRate(bucket?: DashboardBucket) {
  const autoDeliveryAttempts = bucket?.attempts ?? 0;
  const autoDeliverySuccesses = bucket?.successes ?? 0;
  return { autoDeliveryAttempts, autoDeliverySuccesses,
    autoProcessRate: autoDeliveryAttempts ? round(autoDeliverySuccesses * 100 / autoDeliveryAttempts, 1) : 0 };
}

function resolveTrendWindow(now: Date, query: DashboardQuery): { start: number; end: number; granularity: 'hour' | 'day'; dayCount: number } {
  const rawRange = query.range ?? (query.from || query.to ? 'custom' : '7d');
  const range = DASHBOARD_RANGES.includes(rawRange as DashboardRange) ? rawRange as DashboardRange : '7d';
  const todayStart = startOfUtcDay(now);
  if (range === 'today') return { start: todayStart, end: todayStart + DAY_MS, granularity: 'hour', dayCount: 1 };
  if (range === '3d') return { start: todayStart - (3 - 1) * DAY_MS, end: todayStart + DAY_MS, granularity: 'day', dayCount: 3 };
  if (range === '1m') return { start: todayStart - (30 - 1) * DAY_MS, end: todayStart + DAY_MS, granularity: 'day', dayCount: 30 };
  if (range === 'custom') {
    const custom = resolveCustomWindow(query.from, query.to, now);
    const dayCount = Math.max(1, Math.ceil((custom.end - custom.start) / DAY_MS));
    return { ...custom, granularity: dayCount === 1 && custom.end - custom.start <= DAY_MS ? 'hour' : 'day', dayCount };
  }
  return { start: todayStart - (7 - 1) * DAY_MS, end: todayStart + DAY_MS, granularity: 'day', dayCount: 7 };
}

function resolveCustomWindow(from: string | undefined, to: string | undefined, now: Date): { start: number; end: number } {
  if (!from || !to) return { start: startOfUtcDay(now), end: startOfUtcDay(now) + DAY_MS };
  const start = parseBoundary(from, false);
  const end = parseBoundary(to, true);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { start: startOfUtcDay(now), end: startOfUtcDay(now) + DAY_MS };
  return { start, end };
}

function parseBoundary(value: string, endOfDate: boolean): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return Number.NaN;
  if (endOfDate && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return startOfUtcDay(new Date(parsed)) + DAY_MS;
  return parsed;
}

function buildHealth(account: AccountRecord, hasCoupons: boolean, now: Date, replyEnabled?: boolean): DashboardSnapshot['health'] {
  const connection = messageConnectionStatus(account, now.getTime());
  const value = account.status === 'verification_required' ? '需验证'
    : account.status === 'disabled' ? '已停用' : ({ online: '在线', offline: '已断开', connecting: '连接中', expired: '登录已过期', unknown: '待确认' })[connection];
  return [
    { label: '消息连接', value, tone: connection === 'online' ? 'ok' : connection === 'connecting' ? 'info' : 'warn' },
    { label: '自动回复', value: replyEnabled === undefined ? '使用默认设置' : replyEnabled ? '已启用' : '已关闭', tone: 'info' },
    { label: '卡券批次', value: hasCoupons ? '有启用批次' : '暂无启用批次', tone: hasCoupons ? 'ok' : 'gray' },
  ];
}

function buildProductRank(products: DashboardMetrics['rank']): DashboardSnapshot['productRank'] {
  return products.map(product => {
    const published = product.status === 'published' || product.status === 'ready';
    const ready = published && product.configured;
    return {
      title: product.title,
      subtitle: `虚拟资源 · ${product.configured ? '交付配置已就绪' : '待配置交付内容'}`,
      orders: String(product.count),
      deliveryConfig: product.configured ? '已就绪' : '待配置',
      status: ready ? '可交付' : published ? '待配置' : '未发布',
      tone: ready ? 'ok' : published ? 'warn' : 'gray',
    };
  });
}

function buildRecentActivity(orders: DashboardMetrics['recent'], conversations: ConversationRecord[], now: Date): DashboardSnapshot['recentActivity'] {
  const activity = [
    ...orders.map((order) => {
      const status = order.deliveryStatus === 'delivered' ? '已发货' : order.deliveryStatus === 'failed' ? '发货失败' : '待处理';
      const tone = order.deliveryStatus === 'delivered' ? 'ok' as const : order.deliveryStatus === 'failed' ? 'danger' as const : 'warn' as const;
      return { at: parseTime(order.updatedAt), time: formatTime(order.updatedAt), text: `订单 ${order.orderNo} ${status}`, status, tone, href: '/orders' };
    }),
    ...conversations.filter((conversation) => conversation.unreadCount > 0).map((conversation) => ({
      at: parseTime(conversation.lastMessageAt || conversation.updatedAt),
      time: formatTime(conversation.lastMessageAt || conversation.updatedAt),
      text: `${conversation.buyerDisplayName || conversation.buyerRef} 有 ${conversation.unreadCount} 条未读消息`,
      status: '待回复',
      tone: 'warn' as const,
      href: '/messages',
    })),
  ];
  const cutoff = now.getTime() - DAY_MS;
  return activity.filter((item) => item.at >= cutoff).sort((left, right) => right.at - left.at).slice(0, ACTIVITY_LIMIT).map(({ at: _at, ...item }) => item);
}

function buildRiskTodos(accounts: AccountRecord[], orders: DashboardMetrics['pending'], conversations: ConversationRecord[]): DashboardSnapshot['riskTodos'] {
  const todos: DashboardSnapshot['riskTodos'] = [];
  for (const account of accounts) {
    const risk = account.status === 'verification_required';
    if (!risk && account.status !== 'expired') {
      todos.push({ id: `account-${account.id}`, title: `${account.displayName || account.sellerRef} 消息连接异常`,
        detail: '请在账号管理中查看最近心跳和重连状态。', severity: 'medium', href: '/accounts' });
      continue;
    }
    todos.push({ id: `account-${account.id}`, title: `${account.displayName || account.sellerRef} ${risk ? '需要安全验证' : '需要重新授权'}`, detail: risk ? `闲鱼触发风控（${account.riskCode ?? '验证要求'}），请检查账号。` : '登录态不可用，消息监听与自动处理可能已暂停。', severity: risk || account.status === 'expired' ? 'high' : 'medium', href: '/accounts' });
  }
  for (const order of orders) {
    const failed = order.deliveryStatus === 'failed';
    todos.push({ id: `order-${order.id}`, title: `${order.itemTitle} ${failed ? '发货失败' : '待人工处理'}`, detail: failed ? (order.deliveryFailReason || '外部发货未成功，需要复核。') : '订单已付款但还没有完成交付。', severity: failed ? 'high' : 'medium', href: '/orders' });
  }
  for (const conversation of conversations.filter((item) => item.unreadCount > 0)) {
    todos.push({ id: `conversation-${conversation.id}`, title: `${conversation.buyerDisplayName || conversation.buyerRef} 有待回复消息`, detail: `${conversation.unreadCount} 条消息等待处理。`, severity: 'low', href: '/messages' });
  }
  return todos.slice(0, RISK_LIMIT);
}

function startOfUtcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function parseTime(value: string | undefined): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatTime(value: string | undefined): string {
  const parsed = parseTime(value);
  if (!parsed) return '--:--';
  return new Date(parsed).toISOString().slice(11, 16);
}

function weekdayLabel(date: Date): string {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getUTCDay()]!;
}

function hourLabel(date: Date): string {
  return `${String(date.getUTCHours()).padStart(2, '0')}:00`;
}

function dayLabel(date: Date, dayCount: number): string {
  return dayCount === 7 ? weekdayLabel(date) : `${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
