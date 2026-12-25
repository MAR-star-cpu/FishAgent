import type {
  AutoReplyRunListItem,
  ConversationRecord,
  CouponBatchRecord,
  OrderRecord,
  ProductRecord,
} from './domain.js';
import type { DashboardRange, DashboardSnapshot } from './dashboard.js';
import { ServiceError } from './services.js';
import type { WorkspaceCommandDependencies, WorkspaceCommandInput, WorkspaceModelToolResult } from './workspace-commands.js';

export type WorkspaceAnalyticsReport =
  | 'overview'
  | 'orders_analysis'
  | 'products_analysis'
  | 'coupons_analysis'
  | 'customer_service_analysis'
  | 'full_diagnosis';

export interface WorkspaceAnalyticsArgs {
  report: WorkspaceAnalyticsReport;
  range?: DashboardRange;
  from?: string;
  to?: string;
  paymentStatus?: OrderRecord['paymentStatus'];
  deliveryStatus?: OrderRecord['deliveryStatus'];
  afterSalesStatus?: OrderRecord['afterSalesStatus'];
  productStatus?: ProductRecord['status'];
  keyword?: string;
  limit?: number;
}

export interface OperationalAnomaly {
  priority: 'P0' | 'P1' | 'P2';
  domain: 'account' | 'orders' | 'products' | 'coupons' | 'customer_service';
  title: string;
  detail: string;
  suggestedAction?: string;
  entityRefs?: Array<{ type: string; id: string }>;
}

const VALID_REPORTS = new Set<WorkspaceAnalyticsReport>([
  'overview',
  'orders_analysis',
  'products_analysis',
  'coupons_analysis',
  'customer_service_analysis',
  'full_diagnosis',
]);

const VALID_RANGES = new Set<DashboardRange>(['today', '3d', '7d', '1m', 'custom']);
const DAY_MS = 24 * 60 * 60 * 1000;
const LOW_STOCK_THRESHOLD = 5;

export async function executeWorkspaceAnalytics(
  deps: WorkspaceCommandDependencies,
  input: WorkspaceCommandInput,
  rawArgs: Record<string, unknown>,
  now = new Date(),
): Promise<WorkspaceModelToolResult> {
  await deps.assertActorAccess?.(input.adminId);
  if (!(await deps.store.hasAccountScope(input.adminId, input.accountId))) {
    throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
  }

  const reportRaw = typeof rawArgs.report === 'string' ? rawArgs.report.trim() : '';
  if (!VALID_REPORTS.has(reportRaw as WorkspaceAnalyticsReport)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `workspace_analytics report 必须是 ${[...VALID_REPORTS].join(' / ')} 之一`);
  }
  const report = reportRaw as WorkspaceAnalyticsReport;
  const rangeRaw = typeof rawArgs.range === 'string' ? rawArgs.range.trim() : '7d';
  const range: DashboardRange = VALID_RANGES.has(rangeRaw as DashboardRange) ? (rangeRaw as DashboardRange) : '7d';
  const from = typeof rawArgs.from === 'string' && rawArgs.from.trim() ? rawArgs.from.trim() : undefined;
  const to = typeof rawArgs.to === 'string' && rawArgs.to.trim() ? rawArgs.to.trim() : undefined;
  const limit = clampInt(rawArgs.limit, 1, 100, 20);
  const keyword = typeof rawArgs.keyword === 'string' && rawArgs.keyword.trim() ? rawArgs.keyword.trim() : undefined;

  const args: WorkspaceAnalyticsArgs = {
    report,
    range,
    from,
    to,
    paymentStatus: optionalString(rawArgs.paymentStatus) as OrderRecord['paymentStatus'] | undefined,
    deliveryStatus: optionalString(rawArgs.deliveryStatus) as OrderRecord['deliveryStatus'] | undefined,
    afterSalesStatus: optionalString(rawArgs.afterSalesStatus) as OrderRecord['afterSalesStatus'] | undefined,
    productStatus: optionalString(rawArgs.productStatus) as ProductRecord['status'] | undefined,
    keyword,
    limit,
  };

  if (report === 'overview') return buildOverviewReport(deps, input, args, now);
  if (report === 'orders_analysis') return buildOrdersAnalysis(deps, input, args, now);
  if (report === 'products_analysis') return buildProductsAnalysis(deps, input, args);
  if (report === 'coupons_analysis') return buildCouponsAnalysis(deps, input, args);
  if (report === 'customer_service_analysis') return buildCustomerServiceAnalysis(deps, input, args);
  return buildFullDiagnosis(deps, input, args, now);
}

async function buildOverviewReport(
  deps: WorkspaceCommandDependencies,
  input: WorkspaceCommandInput,
  args: WorkspaceAnalyticsArgs,
  now: Date,
): Promise<WorkspaceModelToolResult> {
  const snapshot = await deps.dashboard.getSnapshot(input.adminId, now, {
    accountId: input.accountId,
    range: args.range,
    from: args.from,
    to: args.to,
  });
  const rangeLabel = formatRangeLabel(args.range ?? '7d', args.from, args.to);
  const lines = [
    `### 经营概览（${rangeLabel}）`,
    `- **累计成交额**：¥${snapshot.totalSales.toFixed(2)}`,
    `- **周期内销售额**：¥${snapshot.selectedRangeSales.toFixed(2)}（今日成交 ¥${snapshot.todayOrderAmount.toFixed(2)}）`,
    `- **自动履约率**：${snapshot.autoProcessRate.toFixed(1)}% · **待人工处理**：${snapshot.pendingManualCount} 项`,
    '',
    '#### 系统健康度',
    ...snapshot.health.map((item) => `- ${item.label}：${item.value}`),
  ];
  if (snapshot.productRank.length > 0) {
    lines.push('', '#### 热销商品排行（Top 5）');
    snapshot.productRank.forEach((row, index) => {
      lines.push(`${index + 1}. **${row.title}** · 订单 ${row.orders} · 交付配置：${row.deliveryConfig} · 状态：${row.status}`);
    });
  }
  if (snapshot.riskTodos.length > 0) {
    lines.push('', '#### 当前风险待办');
    for (const todo of snapshot.riskTodos) {
      lines.push(`- [${todo.severity.toUpperCase()}] ${todo.title}${todo.detail ? `：${todo.detail}` : ''}`);
    }
  }
  return {
    kind: 'read',
    title: '经营概览分析',
    summary: `已生成${rangeLabel}经营概览：销售额 ¥${snapshot.selectedRangeSales.toFixed(2)}，自动履约率 ${snapshot.autoProcessRate.toFixed(1)}%，待人工处理 ${snapshot.pendingManualCount} 项`,
    content: lines.join('\n'),
    data: { report: 'overview', range: args.range, snapshot },
  };
}

async function buildOrdersAnalysis(
  deps: WorkspaceCommandDependencies,
  input: WorkspaceCommandInput,
  args: WorkspaceAnalyticsArgs,
  now: Date,
): Promise<WorkspaceModelToolResult> {
  const ordersResult = typeof deps.store.listOrders === 'function'
    ? await deps.store.listOrders(input.adminId, { accountId: input.accountId, page: 1, pageSize: 1000, sortBy: 'createdAt', sortOrder: 'desc' })
    : { items: [], total: 0 };

  const window = resolveTimeWindow(now, args.range ?? '7d', args.from, args.to);
  const inRange = ordersResult.items.filter((order) => {
    const ts = Date.parse(order.createdAt);
    return !Number.isFinite(ts) || (ts >= window.start && ts < window.end);
  });

  const filtered = inRange.filter((order) => {
    if (args.paymentStatus && order.paymentStatus !== args.paymentStatus) return false;
    if (args.deliveryStatus && order.deliveryStatus !== args.deliveryStatus) return false;
    if (args.afterSalesStatus && order.afterSalesStatus !== args.afterSalesStatus) return false;
    return true;
  });

  const totalCount = filtered.length;
  const paidOrders = filtered.filter((o) => o.paymentStatus === 'paid');
  const unpaidOrders = filtered.filter((o) => o.paymentStatus === 'unpaid');
  const closedOrders = filtered.filter((o) => o.paymentStatus === 'closed');
  const deliveredOrders = paidOrders.filter((o) => o.deliveryStatus === 'delivered');
  const pendingDeliveryOrders = paidOrders.filter((o) => o.deliveryStatus === 'pending' || o.deliveryStatus === 'reserving' || o.deliveryStatus === 'partially_delivered');
  const failedDeliveryOrders = paidOrders.filter((o) => o.deliveryStatus === 'failed');
  const afterSalesOrders = filtered.filter((o) => ['requested', 'refunding', 'refunded'].includes(o.afterSalesStatus));

  const paidGmvMinor = sumAmountMinor(paidOrders);
  const unpaidAmountMinor = sumAmountMinor(unpaidOrders);
  const paymentRate = totalCount > 0 ? round((paidOrders.length / totalCount) * 100, 1) : 0;
  const deliveryRate = paidOrders.length > 0 ? round((deliveredOrders.length / paidOrders.length) * 100, 1) : 0;
  const refundRate = paidOrders.length > 0 ? round((afterSalesOrders.length / paidOrders.length) * 100, 1) : 0;

  // Group by itemTitle
  const itemStatsMap = new Map<string, { itemTitle: string; productId?: string; orderCount: number; paidCount: number; revenueMinor: number; failedDeliveryCount: number }>();
  for (const order of filtered) {
    const key = order.productId ?? order.itemTitle;
    const current = itemStatsMap.get(key) ?? { itemTitle: order.itemTitle, productId: order.productId, orderCount: 0, paidCount: 0, revenueMinor: 0, failedDeliveryCount: 0 };
    current.orderCount += 1;
    if (order.paymentStatus === 'paid') {
      current.paidCount += 1;
      current.revenueMinor += Number(order.amountMinor ?? 0);
      if (order.deliveryStatus === 'failed') current.failedDeliveryCount += 1;
    }
    itemStatsMap.set(key, current);
  }
  const topItems = [...itemStatsMap.values()]
    .sort((a, b) => b.revenueMinor - a.revenueMinor || b.paidCount - a.paidCount)
    .slice(0, 10)
    .map((item) => ({ ...item, revenue: round(item.revenueMinor / 100, 2) }));

  const actionableOrders = [...failedDeliveryOrders, ...pendingDeliveryOrders, ...afterSalesOrders.filter((o) => o.deliveryStatus !== 'failed' && o.deliveryStatus !== 'pending')]
    .slice(0, args.limit ?? 20)
    .map((order) => ({
      orderNo: order.orderNo,
      productId: order.productId,
      itemTitle: order.itemTitle,
      amount: round(Number(order.amountMinor ?? 0) / 100, 2),
      paymentStatus: order.paymentStatus,
      deliveryStatus: order.deliveryStatus,
      deliveryFailReason: order.deliveryFailReason,
      afterSalesStatus: order.afterSalesStatus,
      createdAt: order.createdAt,
      redacted: true,
    }));

  const rangeLabel = formatRangeLabel(args.range ?? '7d', args.from, args.to);
  const lines = [
    `### 订单与履约分析（${rangeLabel}）`,
    `- **订单总量**：${totalCount} 笔（已支付 ${paidOrders.length} · 待支付 ${unpaidOrders.length} · 已关闭 ${closedOrders.length}），支付转化率 **${paymentRate}%**`,
    `- **已支付 GMV**：¥${(paidGmvMinor / 100).toFixed(2)}（未支付潜在金额 ¥${(unpaidAmountMinor / 100).toFixed(2)}）`,
    `- **履约交付**：已交付 ${deliveredOrders.length} · 待交付 ${pendingDeliveryOrders.length} · 交付失败 **${failedDeliveryOrders.length}**，交付成功率 **${deliveryRate}%**`,
    `- **售后退款**：${afterSalesOrders.length} 笔（售后率 ${refundRate}%）`,
  ];
  if (actionableOrders.length > 0) {
    lines.push('', `#### 待处理 / 异常订单（前 ${actionableOrders.length} 笔）`);
    for (const item of actionableOrders) {
      lines.push(`- 订单 \`${item.orderNo}\` · ${item.itemTitle} · ¥${item.amount.toFixed(2)} · 交付：${item.deliveryStatus}${item.deliveryFailReason ? `（${item.deliveryFailReason}）` : ''} · 售后：${item.afterSalesStatus}`);
    }
  }

  return {
    kind: 'read',
    title: '订单与履约分析',
    summary: `${rangeLabel}共 ${totalCount} 笔订单，已支付 ¥${(paidGmvMinor / 100).toFixed(2)}，待发货 ${pendingDeliveryOrders.length} 笔，发货失败 ${failedDeliveryOrders.length} 笔`,
    content: lines.join('\n'),
    data: {
      report: 'orders_analysis',
      range: args.range,
      metrics: {
        totalCount,
        paidCount: paidOrders.length,
        unpaidCount: unpaidOrders.length,
        closedCount: closedOrders.length,
        paidGmv: round(paidGmvMinor / 100, 2),
        unpaidAmount: round(unpaidAmountMinor / 100, 2),
        paymentRate,
        deliveredCount: deliveredOrders.length,
        pendingDeliveryCount: pendingDeliveryOrders.length,
        failedDeliveryCount: failedDeliveryOrders.length,
        deliveryRate,
        afterSalesCount: afterSalesOrders.length,
        refundRate,
      },
      topItems,
      actionableOrders,
      redacted: true,
    },
  };
}

async function buildProductsAnalysis(
  deps: WorkspaceCommandDependencies,
  input: WorkspaceCommandInput,
  args: WorkspaceAnalyticsArgs,
): Promise<WorkspaceModelToolResult> {
  const [productsResult, ordersResult] = await Promise.all([
    typeof deps.store.listProducts === 'function'
      ? deps.store.listProducts(input.adminId, { accountId: input.accountId, status: args.productStatus, keyword: args.keyword, page: 1, pageSize: 500, sortBy: 'updatedAt', sortOrder: 'desc' })
      : Promise.resolve({ items: [] as ProductRecord[], total: 0 }),
    typeof deps.store.listOrders === 'function'
      ? deps.store.listOrders(input.adminId, { accountId: input.accountId, page: 1, pageSize: 1000, sortBy: 'createdAt', sortOrder: 'desc' })
      : Promise.resolve({ items: [] as OrderRecord[], total: 0 }),
  ]);

  const orderCountByProduct = new Map<string, { paidCount: number; revenueMinor: number }>();
  for (const order of ordersResult.items) {
    if (order.paymentStatus !== 'paid') continue;
    const key = order.productId ?? order.itemTitle;
    const stat = orderCountByProduct.get(key) ?? { paidCount: 0, revenueMinor: 0 };
    stat.paidCount += 1;
    stat.revenueMinor += Number(order.amountMinor ?? 0);
    orderCountByProduct.set(key, stat);
  }

  const statusCounts: Record<string, number> = {};
  const analyzed = await Promise.all(productsResult.items.map(async (product) => {
    statusCounts[product.status] = (statusCounts[product.status] ?? 0) + 1;
    const orderStat = orderCountByProduct.get(product.id) ?? orderCountByProduct.get(product.title) ?? { paidCount: 0, revenueMinor: 0 };
    const hasKnowledgeBase = Boolean(product.knowledgeBase?.trim());
    const couponBindingCount = product.couponBatches?.length ?? 0;
    let paidAutoDeliveryEnabled = false;
    let unpaidAutoRepriceEnabled = false;
    try {
      if (typeof deps.productAutomation?.get === 'function') {
        const auto = await deps.productAutomation.get(input.adminId, product.id);
        paidAutoDeliveryEnabled = Boolean(auto.config?.paidAutoDelivery?.enabled);
        unpaidAutoRepriceEnabled = Boolean(auto.config?.unpaidAutoReprice?.enabled);
      }
    } catch {
      // Optional automation lookup must not fail catalog analysis.
    }
    return {
      productId: product.id,
      externalProductRef: product.externalProductRef,
      title: product.title,
      status: product.status,
      price: typeof product.priceMinor === 'number' ? round(product.priceMinor / 100, 2) : undefined,
      paidOrders: orderStat.paidCount,
      revenue: round(orderStat.revenueMinor / 100, 2),
      couponBindingCount,
      hasKnowledgeBase,
      paidAutoDeliveryEnabled,
      unpaidAutoRepriceEnabled,
      updatedAt: product.updatedAt,
    };
  }));

  const published = analyzed.filter((p) => p.status === 'published' || p.status === 'ready');
  const publishedWithoutAutomation = published.filter((p) => !p.paidAutoDeliveryEnabled);
  const publishedWithoutCoupons = published.filter((p) => p.couponBindingCount === 0);
  const publishedWithoutKb = published.filter((p) => !p.hasKnowledgeBase);
  const automationCoverage = published.length > 0 ? round(((published.length - publishedWithoutAutomation.length) / published.length) * 100, 1) : 0;
  const kbCoverage = published.length > 0 ? round(((published.length - publishedWithoutKb.length) / published.length) * 100, 1) : 0;

  const ranked = [...analyzed]
    .sort((a, b) => b.revenue - a.revenue || b.paidOrders - a.paidOrders || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, args.limit ?? 20);

  const lines = [
    '### 商品与自动化配置分析',
    `- **商品总数**：${analyzed.length} 个（已发布/待发布 ${published.length} 个；状态分布：${Object.entries(statusCounts).map(([k, v]) => `${k}=${v}`).join('，') || '无'}）`,
    `- **自动发货覆盖率**：${automationCoverage}%（${publishedWithoutAutomation.length} 个在售商品未开启自动发货）`,
    `- **卡券绑定缺口**：${publishedWithoutCoupons.length} 个在售商品未绑定卡券`,
    `- **知识库覆盖率**：${kbCoverage}%（${publishedWithoutKb.length} 个在售商品缺少客服知识库）`,
  ];
  if (publishedWithoutAutomation.length > 0) {
    lines.push('', '#### 优先补齐自动化的商品');
    for (const item of publishedWithoutAutomation.slice(0, 8)) {
      lines.push(`- **${item.title}**（\`${item.productId}\`）· 销量 ${item.paidOrders} · 卡券 ${item.couponBindingCount} · 知识库 ${item.hasKnowledgeBase ? '已配置' : '缺失'}`);
    }
  }

  return {
    kind: 'read',
    title: '商品与自动化分析',
    summary: `共 ${analyzed.length} 个商品，自动发货覆盖率 ${automationCoverage}%，知识库覆盖率 ${kbCoverage}%`,
    content: lines.join('\n'),
    data: {
      report: 'products_analysis',
      metrics: {
        totalProducts: analyzed.length,
        publishedCount: published.length,
        statusCounts,
        automationCoverage,
        kbCoverage,
        publishedWithoutAutomationCount: publishedWithoutAutomation.length,
        publishedWithoutCouponsCount: publishedWithoutCoupons.length,
        publishedWithoutKbCount: publishedWithoutKb.length,
      },
      items: ranked,
      gaps: {
        missingAutomation: publishedWithoutAutomation.slice(0, 15).map((p) => ({ productId: p.productId, title: p.title, paidOrders: p.paidOrders, couponBindingCount: p.couponBindingCount })),
        missingKnowledgeBase: publishedWithoutKb.slice(0, 15).map((p) => ({ productId: p.productId, title: p.title, paidOrders: p.paidOrders })),
      },
    },
  };
}

async function buildCouponsAnalysis(
  deps: WorkspaceCommandDependencies,
  input: WorkspaceCommandInput,
  args: WorkspaceAnalyticsArgs,
): Promise<WorkspaceModelToolResult> {
  const result = typeof deps.store.listCouponBatches === 'function'
    ? await deps.store.listCouponBatches(input.adminId, { accountId: input.accountId, page: 1, pageSize: 500, sortBy: 'createdAt', sortOrder: 'desc' })
    : { items: [] as CouponBatchRecord[], total: 0 };

  const statusCounts: Record<string, number> = {};
  const purposeCounts: Record<string, number> = {};
  const batches = result.items.map((batch) => {
    statusCounts[batch.status] = (statusCounts[batch.status] ?? 0) + 1;
    purposeCounts[batch.purpose] = (purposeCounts[batch.purpose] ?? 0) + 1;
    const boundProductIds = batch.bindings?.map((b) => b.productId) ?? [];
    const lowStock = batch.purpose === 'data' && batch.status === 'active' && typeof batch.availableCount === 'number' && batch.availableCount <= LOW_STOCK_THRESHOLD;
    const depletedWhileBound = ((batch.status as string) === 'depleted' || (batch.purpose === 'data' && batch.availableCount === 0)) && boundProductIds.length > 0;
    return {
      batchId: batch.id,
      sequenceId: batch.sequenceId,
      label: batch.label ?? batch.sequenceId ?? batch.id,
      purpose: batch.purpose,
      status: batch.status,
      totalCount: batch.totalCount,
      availableCount: batch.availableCount,
      reservedCount: batch.reservedCount,
      consumedCount: batch.consumedCount,
      boundProductCount: boundProductIds.length,
      boundProductIds,
      lowStock,
      depletedWhileBound,
      updatedAt: batch.updatedAt,
    };
  });

  const lowStockBatches = batches.filter((b) => b.lowStock);
  const depletedBoundBatches = batches.filter((b) => b.depletedWhileBound);
  const unboundActiveBatches = batches.filter((b) => b.status === 'active' && b.boundProductCount === 0);

  const lines = [
    '### 卡券库存与绑定分析',
    `- **卡券批次总数**：${batches.length}（状态：${Object.entries(statusCounts).map(([k, v]) => `${k}=${v}`).join('，') || '无'}）`,
    `- **已耗尽但仍绑定商品**：**${depletedBoundBatches.length}** 个批次`,
    `- **低库存预警（≤${LOW_STOCK_THRESHOLD}）**：**${lowStockBatches.length}** 个批次`,
    `- **有效但未绑定商品**：${unboundActiveBatches.length} 个批次`,
  ];
  if (depletedBoundBatches.length > 0 || lowStockBatches.length > 0) {
    lines.push('', '#### 需补货 / 告警卡券');
    for (const item of [...depletedBoundBatches, ...lowStockBatches].slice(0, 10)) {
      lines.push(`- **${item.label}**（\`${item.batchId}\`）· 状态 ${item.status} · 可用 ${item.availableCount ?? 0}/${item.totalCount} · 绑定 ${item.boundProductCount} 个商品`);
    }
  }

  return {
    kind: 'read',
    title: '卡券库存与健康度分析',
    summary: `共 ${batches.length} 个卡券批次，耗尽仍绑定 ${depletedBoundBatches.length} 个，低库存预警 ${lowStockBatches.length} 个`,
    content: lines.join('\n'),
    data: {
      report: 'coupons_analysis',
      metrics: {
        totalBatches: batches.length,
        statusCounts,
        purposeCounts,
        depletedBoundCount: depletedBoundBatches.length,
        lowStockCount: lowStockBatches.length,
        unboundActiveCount: unboundActiveBatches.length,
      },
      alerts: {
        depletedBound: depletedBoundBatches,
        lowStock: lowStockBatches,
      },
      items: batches.slice(0, args.limit ?? 20),
    },
  };
}

async function buildCustomerServiceAnalysis(
  deps: WorkspaceCommandDependencies,
  input: WorkspaceCommandInput,
  args: WorkspaceAnalyticsArgs,
): Promise<WorkspaceModelToolResult> {
  const [summary, runsResult, conversationsResult, settings] = await Promise.all([
    deps.autoReplyActivity.summary({ adminId: input.adminId, accountId: input.accountId }),
    deps.autoReplyActivity.list({ adminId: input.adminId, query: { accountId: input.accountId, page: 1, pageSize: Math.min(100, args.limit ?? 50) } }),
    typeof deps.store.listConversations === 'function'
      ? deps.store.listConversations(input.adminId, { accountId: input.accountId, limit: 200 })
      : Promise.resolve({ items: [] as ConversationRecord[], total: 0 }),
    deps.autoReplyAgentSettings.get(input.adminId, input.accountId).catch(() => undefined),
  ]);

  const failureReasons = new Map<string, number>();
  const handoffRuns: AutoReplyRunListItem[] = [];
  const failedRuns: AutoReplyRunListItem[] = [];
  for (const run of runsResult.items) {
    if (run.status === 'failed' || run.failureCode) {
      failedRuns.push(run);
      const code = run.failureCode ?? 'UNKNOWN_FAILURE';
      failureReasons.set(code, (failureReasons.get(code) ?? 0) + 1);
    } else if (run.decision === 'handoff') {
      handoffRuns.push(run);
    }
  }

  const unreadConversations = conversationsResult.items.filter((c) => c.unreadCount > 0);
  const completionPct = summary.completionRate <= 1 ? round(summary.completionRate * 100, 1) : round(summary.completionRate, 1);

  const lines = [
    '### 客服自动回复与会话分析',
    `- **入站消息**：${summary.inboundCount} 条 · **自动完成率**：${completionPct}% · **P95 耗时**：${Math.round(summary.p95DurationMs)}ms`,
    `- **转人工**：${summary.handoffCount} 次 · **执行失败**：${summary.failedCount} 次 · **跳过**：${summary.skippedCount} 次`,
    `- **当前未读买家会话**：${unreadConversations.length} 个`,
    ...(settings ? [`- **Agent 配置**：${settings.enabled ? '已启用' : '已停用'} · 发送模式 ${settings.sendMode} · 版本 v${settings.configVersion}`] : []),
  ];
  if (failureReasons.size > 0) {
    lines.push('', '#### 失败原因分布');
    for (const [code, count] of [...failureReasons.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push(`- \`${code}\`：${count} 次`);
    }
  }

  return {
    kind: 'read',
    title: '客服与自动回复分析',
    summary: `入站 ${summary.inboundCount} 条，完成率 ${completionPct}%，转人工 ${summary.handoffCount} 次，失败 ${summary.failedCount} 次，未读会话 ${unreadConversations.length} 个`,
    content: lines.join('\n'),
    data: {
      report: 'customer_service_analysis',
      summary,
      completionRatePercent: completionPct,
      unreadConversationCount: unreadConversations.length,
      failureReasonBreakdown: Object.fromEntries(failureReasons),
      recentFailedRunIds: failedRuns.slice(0, 10).map((r) => ({ runId: r.id, failureCode: r.failureCode, stage: r.stage })),
      recentHandoffCount: handoffRuns.length,
      agentSettings: settings ? { enabled: settings.enabled, sendMode: settings.sendMode, configVersion: settings.configVersion, maxLoops: settings.maxLoops, maxToolCalls: settings.maxToolCalls } : undefined,
      redacted: true,
    },
  };
}

async function buildFullDiagnosis(
  deps: WorkspaceCommandDependencies,
  input: WorkspaceCommandInput,
  args: WorkspaceAnalyticsArgs,
  now: Date,
): Promise<WorkspaceModelToolResult> {
  const [overview, orders, products, coupons, customerService] = await Promise.all([
    buildOverviewReport(deps, input, args, now),
    buildOrdersAnalysis(deps, input, args, now),
    buildProductsAnalysis(deps, input, args),
    buildCouponsAnalysis(deps, input, args),
    buildCustomerServiceAnalysis(deps, input, args),
  ]);

  const anomalies: OperationalAnomaly[] = [];
  const snapshot = overview.data?.snapshot as DashboardSnapshot | undefined;
  const orderMetrics = orders.data?.metrics as Record<string, number> | undefined;
  const productMetrics = products.data?.metrics as Record<string, number> | undefined;
  const couponMetrics = coupons.data?.metrics as Record<string, number> | undefined;
  const csSummary = customerService.data?.summary as { failedCount?: number; handoffCount?: number } | undefined;

  for (const todo of snapshot?.riskTodos ?? []) {
    if (todo.id.startsWith('account-')) {
      anomalies.push({
        priority: todo.severity === 'high' ? 'P0' : 'P1',
        domain: 'account',
        title: todo.title,
        detail: todo.detail ?? '账号连接状态异常',
        suggestedAction: '检查账号连接状态或发起重新授权恢复',
      });
    }
  }
  if ((orderMetrics?.failedDeliveryCount ?? 0) > 0) {
    const failedOrders = ((orders.data?.actionableOrders as Array<{ orderNo: string; deliveryStatus: string }>) ?? []).filter((o) => o.deliveryStatus === 'failed');
    anomalies.push({
      priority: 'P0',
      domain: 'orders',
      title: `${orderMetrics?.failedDeliveryCount} 笔已支付订单发货失败`,
      detail: '存在已付款但履约失败的订单，需优先排查卡券/接口并重试发货。',
      suggestedAction: '对失败订单执行 order_retry 或先补齐卡券库存',
      entityRefs: failedOrders.slice(0, 5).map((o) => ({ type: 'order', id: o.orderNo })),
    });
  }
  if ((couponMetrics?.depletedBoundCount ?? 0) > 0) {
    const depleted = (coupons.data?.alerts as { depletedBound?: Array<{ batchId: string }> } | undefined)?.depletedBound ?? [];
    anomalies.push({
      priority: 'P0',
      domain: 'coupons',
      title: `${couponMetrics?.depletedBoundCount} 个已耗尽卡券仍绑定商品`,
      detail: '会导致后续付款订单自动发货失败。',
      suggestedAction: '补充卡券库存、新建卡券批次或替换商品绑定',
      entityRefs: depleted.slice(0, 5).map((b) => ({ type: 'coupon_batch', id: b.batchId })),
    });
  }
  if ((orderMetrics?.pendingDeliveryCount ?? 0) > 0) {
    const pendingOrders = ((orders.data?.actionableOrders as Array<{ orderNo: string; deliveryStatus: string }>) ?? []).filter((o) => o.deliveryStatus === 'pending');
    anomalies.push({
      priority: 'P1',
      domain: 'orders',
      title: `${orderMetrics?.pendingDeliveryCount} 笔已支付订单待发货`,
      detail: '已支付订单尚未完成交付，可能影响买家体验和自动履约率。',
      suggestedAction: '预览并执行 order_deliver',
      entityRefs: pendingOrders.slice(0, 5).map((o) => ({ type: 'order', id: o.orderNo })),
    });
  }
  if ((couponMetrics?.lowStockCount ?? 0) > 0) {
    const lowStock = (coupons.data?.alerts as { lowStock?: Array<{ batchId: string }> } | undefined)?.lowStock ?? [];
    anomalies.push({
      priority: 'P1',
      domain: 'coupons',
      title: `${couponMetrics?.lowStockCount} 个卡券批次低库存预警`,
      detail: `可用卡密数量 ≤ ${LOW_STOCK_THRESHOLD}，建议尽快补货。`,
      entityRefs: lowStock.slice(0, 5).map((b) => ({ type: 'coupon_batch', id: b.batchId })),
    });
  }
  if ((csSummary?.failedCount ?? 0) > 0) {
    anomalies.push({
      priority: 'P1',
      domain: 'customer_service',
      title: `近 24 小时客服自动回复失败 ${csSummary?.failedCount} 次`,
      detail: '需结合失败原因分布排查模型超时、工具异常或配置问题。',
    });
  }
  if ((productMetrics?.publishedWithoutAutomationCount ?? 0) > 0) {
    const missing = (products.data?.gaps as { missingAutomation?: Array<{ productId: string }> } | undefined)?.missingAutomation ?? [];
    anomalies.push({
      priority: 'P2',
      domain: 'products',
      title: `${productMetrics?.publishedWithoutAutomationCount} 个在售商品未开启自动发货`,
      detail: '建议为高频在售商品绑定卡券并启用 paidAutoDelivery。',
      suggestedAction: '调用 workspace_prepare_write(operation=product_automation_update)',
      entityRefs: missing.slice(0, 5).map((p) => ({ type: 'product', id: p.productId })),
    });
  }
  if ((productMetrics?.publishedWithoutKbCount ?? 0) > 0) {
    anomalies.push({
      priority: 'P2',
      domain: 'products',
      title: `${productMetrics?.publishedWithoutKbCount} 个在售商品缺少客服知识库`,
      detail: '补充知识库可显著降低转人工率并提升首响准确度。',
      suggestedAction: '调用 workspace_prepare_write(operation=product_knowledge_update)',
    });
  }

  const p0Count = anomalies.filter((a) => a.priority === 'P0').length;
  const p1Count = anomalies.filter((a) => a.priority === 'P1').length;
  const p2Count = anomalies.filter((a) => a.priority === 'P2').length;

  const lines = [
    `## 平台全域运营诊断报告（${formatRangeLabel(args.range ?? '7d', args.from, args.to)}）`,
    `共识别 **${anomalies.length}** 项运营异常（P0 紧急 ${p0Count} · P1 重要 ${p1Count} · P2 优化 ${p2Count}）。`,
    '',
    '### 异常优先级清单',
    ...(anomalies.length > 0
      ? anomalies.map((a, i) => `${i + 1}. **[${a.priority}] ${a.title}** — ${a.detail}${a.suggestedAction ? `（建议：${a.suggestedAction}）` : ''}`)
      : ['- 当前核心经营、履约、卡券与客服指标均正常，暂无紧急异常。']),
    '',
    overview.content,
    '',
    orders.content,
    '',
    products.content,
    '',
    coupons.content,
    '',
    customerService.content,
  ];

  return {
    kind: 'read',
    title: '平台全域运营诊断',
    summary: `全域运营诊断完成：发现 P0 ${p0Count} 项、P1 ${p1Count} 项、P2 ${p2Count} 项`,
    content: lines.join('\n'),
    data: {
      report: 'full_diagnosis',
      range: args.range,
      anomalySummary: { total: anomalies.length, p0Count, p1Count, p2Count },
      anomalies,
      overview: overview.data,
      orders: orders.data,
      products: products.data,
      coupons: coupons.data,
      customerService: customerService.data,
      redacted: true,
    },
  };
}

function resolveTimeWindow(now: Date, range: DashboardRange, from?: string, to?: string): { start: number; end: number } {
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (range === 'today') return { start: todayStart, end: todayStart + DAY_MS };
  if (range === '3d') return { start: todayStart - 2 * DAY_MS, end: todayStart + DAY_MS };
  if (range === '1m') return { start: todayStart - 29 * DAY_MS, end: todayStart + DAY_MS };
  if (range === 'custom' && from && to) {
    const start = Date.parse(from);
    const end = Date.parse(to);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) return { start, end };
  }
  return { start: todayStart - 6 * DAY_MS, end: todayStart + DAY_MS };
}

function formatRangeLabel(range: DashboardRange, from?: string, to?: string): string {
  if (range === 'today') return '今日';
  if (range === '3d') return '近 3 天';
  if (range === '1m') return '近 30 天';
  if (range === 'custom' && from && to) return `${from} 至 ${to}`;
  return '近 7 天';
}

function sumAmountMinor(orders: OrderRecord[]): number {
  return orders.reduce((sum, order) => sum + Number(order.amountMinor ?? 0), 0);
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
