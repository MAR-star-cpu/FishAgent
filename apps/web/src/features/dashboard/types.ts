import type { DashboardSnapshot } from '../../api/contracts';

export type DashboardTone = 'ok' | 'warn' | 'danger' | 'info' | 'gray';

export type DashboardRange = 'today' | '3d' | '7d' | '1m' | 'custom';

export interface DashboardQuery {
  range: DashboardRange;
  from?: string;
  to?: string;
  accountId?: string;
}

export interface DashboardKpiVM {
  key: 'totalSales' | 'orderAmount' | 'autoProcessRate' | 'pendingManual';
  label: string;
  value: string;
  delta: string;
  context: string;
  tone: DashboardTone;
}

export interface DashboardHealthVM {
  label: string;
  value: string;
  tone: DashboardTone;
}

export interface DashboardProductRankVM {
  title: string;
  subtitle: string;
  orders: string;
  deliveryConfig: '已就绪' | '待配置';
  status: string;
  tone: DashboardTone;
}

export interface DashboardActivityVM {
  time: string;
  text: string;
  status: string;
  tone: DashboardTone;
  href?: string;
}

export interface DashboardRiskTodoVM {
  id: string;
  title: string;
  detail: string;
  severity: 'high' | 'medium' | 'low';
  tone: DashboardTone;
  href: string;
}

export interface DashboardVM {
  kpis: DashboardKpiVM[];
  selectedRangeSales: number;
  trend: Array<{ label: string; sales: number; secondary: number; attempts?: number }>;
  health: DashboardHealthVM[];
  productRank: DashboardProductRankVM[];
  recentActivity: DashboardActivityVM[];
  riskTodos: DashboardRiskTodoVM[];
  updatedAt: string;
}

export type DashboardLoadPhase = 'idle' | 'loading' | 'success' | 'empty' | 'error' | 'forbidden' | 'timeout';

export interface DashboardLoadError {
  code: 'NETWORK_ERROR' | 'FORBIDDEN' | 'TIMEOUT' | 'UNKNOWN' | 'ACCOUNT_CONTEXT_REQUIRED';
  message: string;
  retryable: boolean;
}

export interface DashboardState {
  phase: DashboardLoadPhase;
  data: DashboardVM | null;
  error: DashboardLoadError | null;
  refreshing: boolean;
}

export function toDashboardVM(snapshot: DashboardSnapshot): DashboardVM {
  const kpis: DashboardKpiVM[] = [
    { key: 'totalSales', label: '总销售额', value: `¥${snapshot.totalSales.toLocaleString('zh-CN')}`, delta: '累计', context: '全部已付款订单', tone: 'info' },
    { key: 'orderAmount', label: '今日订单金额', value: `¥${snapshot.todayOrderAmount.toLocaleString('zh-CN')}`, delta: '实时', context: '今日已支付汇总', tone: 'ok' },
    { key: 'autoProcessRate', label: '自动发货成功率',
      value: snapshot.autoDeliveryAttempts === 0 ? '—' : `${snapshot.autoProcessRate}%`,
      delta: '今日', context: snapshot.autoDeliveryAttempts === 0 ? '暂无自动发货记录'
        : snapshot.autoDeliveryAttempts === undefined ? '当前账号' : `成功 ${snapshot.autoDeliverySuccesses ?? 0} / ${snapshot.autoDeliveryAttempts} 单`,
      tone: snapshot.autoDeliveryAttempts === 0 ? 'gray' : 'info' },
    { key: 'pendingManual', label: '待人工处理', value: String(snapshot.pendingManualCount), delta: '待处理', context: '风险待办', tone: 'warn' },
  ];

  const health = snapshot.health ?? [];

  const productRank = snapshot.productRank ?? [];
  const recentActivity = snapshot.recentActivity ?? [];
  const riskTodos = snapshot.riskTodos.map((todo) => ({
    ...todo,
    detail: todo.detail ?? '需要运营管理员继续处理。',
    tone: todo.severity === 'high' ? 'danger' as DashboardTone : todo.severity === 'medium' ? 'warn' as DashboardTone : 'info' as DashboardTone,
  }));

  return {
    kpis,
    selectedRangeSales: snapshot.selectedRangeSales,
    trend: snapshot.trend.map((item) => ({ label: item.label, sales: item.salesAmount ?? item.orderAmount, secondary: item.autoProcessRate, ...(item.autoDeliveryAttempts === undefined ? {} : { attempts: item.autoDeliveryAttempts }) })),
    health,
    productRank,
    recentActivity,
    riskTodos,
    updatedAt: new Date().toISOString(),
  };
}
