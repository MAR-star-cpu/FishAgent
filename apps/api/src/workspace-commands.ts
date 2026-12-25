import type { AccountService } from './services.js';
import { CouponService, OrderService, ProductService, ProductSyncService, ServiceError } from './services.js';
import type { ProductAutomationConfig, ProductRecord, OrderRecord, OrderDeliveryType } from './domain.js';
import type { DashboardService, DashboardSnapshot } from './dashboard.js';
import type { AutoReplyActivityService } from './auto-reply-activity.js';
import type { AutoReplyAgentSettingsService } from './auto-reply-agent-settings.js';
import type { OpenAISettingsService } from './openai-settings.js';
import type { ProductAutomationService } from './product-automation.js';
import type { ProductKnowledgeBaseService } from './product-knowledge-base.js';
import type { ProductPublishService, ProductPublishImageInput, ProductPostageMode } from './product-publish.js';
import type { ObjectStorage } from './object-storage.js';
import type { Store, RunRecord, StepRecord } from './domain.js';
import { normalizeProductCatalogSearchText } from './auto-reply-product-search.js';
import type { OrderDeliveryService } from './order-delivery.js';
import { detectNativeWorkspaceRead, executeNativeWorkspaceRead, type NativeWorkspaceReadResult } from './workspace-native-read.js';
import { prepareNativeWorkspaceWrite, type NativeWorkspaceWritePlan } from './workspace-native-write.js';
import type { ModelToolDefinition, PiRuntimeAttachment } from './pi-runtime.js';
import { executeWorkspaceAnalytics } from './workspace-analytics.js';
import { workspaceAnalyticsPlan, workspacePlatformReadPlan, workspacePrepareWritePlan, workspaceProductSearchPlan, workspaceReadPlan } from './workspace-tool-plans.js';

export type WorkspaceCommandResult = NativeWorkspaceReadResult & { mutation?: boolean; operation?: string };

export interface WorkspaceCommandDependencies {
  store: Store;
  accounts: AccountService;
  products: ProductService;
  productSync: ProductSyncService;
  productKnowledgeBase: ProductKnowledgeBaseService;
  productAutomation: ProductAutomationService;
  productPublisher: ProductPublishService;
  objectStorage?: ObjectStorage;
  coupons: CouponService;
  orders: OrderService;
  orderDelivery?: OrderDeliveryService;
  dashboard: DashboardService;
  autoReplyActivity: AutoReplyActivityService;
  autoReplyAgentSettings: AutoReplyAgentSettingsService;
  openaiSettings: OpenAISettingsService;
  assertActorAccess?: (adminId: string) => Promise<void>;
  verifyAccount?: (input: { adminId: string; accountId: string; requestId: string; traceId: string }) => Promise<{ success: boolean; accountInvalid?: boolean; errorCode?: string; message?: string }>;
  startLoginRecovery?: (input: { adminId: string; accountId: string; requestId: string; traceId: string }) => Promise<{ loginSessionId: string; accountId: string; status: string; expiresAt: string; pollAfterMs?: number; verificationUrl?: string; qrImageDataUrl?: string; errorCode?: string }>;
  sendBuyerMessage?: (input: { adminId: string; accountId: string; conversationId: string; text: string; requestId: string; traceId: string }) => Promise<Record<string, unknown>>;
}

export interface WorkspaceCommandInput {
  adminId: string;
  accountId: string;
  instruction: string;
  operation?: string;
  parameters?: Record<string, unknown>;
  attachments?: PiRuntimeAttachment[];
  requestId: string;
  traceId: string;
}

export interface WorkspaceModelToolResult {
  kind: NativeWorkspaceReadResult['kind'] | 'read' | 'write_plan';
  title: string;
  summary: string;
  content: string;
  data?: Record<string, unknown>;
  plan?: NativeWorkspaceWritePlan;
}

type CommandKind = 'accounts' | 'dashboard' | 'products' | 'coupons' | 'orders' | 'agent_activity' | 'agent_settings' | 'model_settings';

/**
 * Single orchestration boundary for Workspace. It deliberately delegates all
 * business facts and writes to existing domain services; Workspace only turns
 * natural language into a safe command and a redacted presentation.
 */
export class WorkspaceCommandOrchestrator {
  constructor(private readonly deps: WorkspaceCommandDependencies) {}

  getModelTools(): ModelToolDefinition[] {
    return [
      {
        type: 'function',
        function: {
          name: 'workspace_analytics',
          description: 'Run structured operational analytics and cross-domain platform diagnosis for the selected account. Supports overview, orders_analysis, products_analysis, coupons_analysis, customer_service_analysis, and full_diagnosis with prioritized anomalies and actionable entity IDs.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              report: { type: 'string', enum: ['overview', 'orders_analysis', 'products_analysis', 'coupons_analysis', 'customer_service_analysis', 'full_diagnosis'], description: 'Analytics report type to generate.' },
              range: { type: 'string', enum: ['today', '3d', '7d', '1m', 'custom'], description: 'Time window for overview/orders/diagnosis reports. Defaults to 7d.' },
              from: { type: 'string', description: 'Optional ISO start date/time when range is custom.' },
              to: { type: 'string', description: 'Optional ISO end date/time when range is custom.' },
              paymentStatus: { type: 'string', enum: ['unpaid', 'paid', 'closed', 'unknown'], description: 'Optional payment status filter for orders_analysis.' },
              deliveryStatus: { type: 'string', enum: ['pending', 'reserving', 'delivered', 'partially_delivered', 'failed', 'cancelled'], description: 'Optional delivery status filter for orders_analysis.' },
              afterSalesStatus: { type: 'string', enum: ['none', 'requested', 'refunding', 'refunded', 'closed'], description: 'Optional after-sales status filter for orders_analysis.' },
              productStatus: { type: 'string', enum: ['draft', 'ready', 'publishing', 'published', 'failed', 'archived'], description: 'Optional product status filter for products_analysis.' },
              keyword: { type: 'string', description: 'Optional keyword filter for products_analysis.' },
              limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum detail rows to return (default 20).' },
            },
            required: ['report'],
          },
          plan: workspaceAnalyticsPlan,
        },
      },
      {
        type: 'function',
        function: {
          name: 'workspace_platform_read',
          description: 'Structured read/query access to any platform domain for the selected account: accounts, products (list/detail/automation/knowledge_base), coupons (list/detail), orders (list/detail/delivery_preview), messages (conversations/history), agent_activity (summary/list/detail), agent_settings, and model_settings (list/test_models).',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              resource: { type: 'string', enum: ['accounts', 'products', 'coupons', 'orders', 'messages', 'agent_activity', 'agent_settings', 'model_settings'], description: 'Target platform domain resource.' },
              action: { type: 'string', description: 'Optional read action (e.g. verify for accounts, test_models for model_settings, list/detail/summary).' },
              section: { type: 'string', description: 'Optional sub-resource (e.g. detail/automation/knowledge_base for products, detail/delivery_preview for orders, conversations/history for messages).' },
              productId: { type: 'string', description: 'Internal product ID when reading product detail, automation, or knowledge base.' },
              productIds: { type: 'array', items: { type: 'string' }, description: 'Optional list of internal product IDs when batch-reading product automation rules in one call.' },
              batchId: { type: 'string', description: 'Coupon batch ID when reading a specific coupon batch.' },
              orderNo: { type: 'string', description: 'Order number when reading order detail or delivery preview.' },
              conversationId: { type: 'string', description: 'Conversation ID when reading buyer message history.' },
              runId: { type: 'string', description: 'Auto-reply run ID when reading run detail.' },
              configId: { type: 'string', description: 'Model config ID when testing model connectivity.' },
              keyword: { type: 'string', description: 'Optional search keyword.' },
              status: { type: 'string', description: 'Optional status filter.' },
              paymentStatus: { type: 'string', description: 'Optional order payment status filter.' },
              orderStatus: { type: 'string', description: 'Optional order lifecycle status filter.' },
              deliveryStatus: { type: 'string', description: 'Optional order delivery status filter.' },
              afterSalesStatus: { type: 'string', description: 'Optional order after-sales status filter.' },
              unreadOnly: { type: 'boolean', description: 'When resource is messages, filter to unread conversations only.' },
              page: { type: 'integer', minimum: 1, description: 'Page number (default 1).' },
              pageSize: { type: 'integer', minimum: 1, maximum: 100, description: 'Page size (default 20).' },
              limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max records for conversation/message queries.' },
            },
            required: ['resource'],
          },
          plan: workspacePlatformReadPlan,
        },
      },
      {
        type: 'function',
        function: {
          name: 'workspace_prepare_write',
          description: 'Prepare a controlled, idempotent Workspace mutation covering the entire platform. Always supply structured operation + parameters. Supported operations: product_publish, product_update, product_sync, product_knowledge_update, product_automation_update (setting paidAutoDelivery.couponBatchIds automatically binds those coupon batches to the product bidirectionally—no separate coupon_bind call is needed when enabling auto-delivery), coupon_create (supports text/data/api/image and optional items; textContent passed at creation is already persisted upon confirmation), coupon_update (parameters: { batchId, patch: { label?, purpose?, status?, metadata?: { textContent?, description?, delaySeconds?, useNoLogisticsForm?, dataContent?, apiConfig?, imageUrls? }, attachmentNames?: string[] } }; use attachmentNames with uploaded image filenames to attach user-uploaded images), coupon_enable, coupon_disable, coupon_bind, coupon_unbind, coupon_void, coupon_copy, order_deliver, order_retry, order_cancel, order_refresh, agent_settings_update, model_settings_update, account_login_recovery, message_send. Returns a confirmation plan (or NO_CHANGES if target state is already satisfied) and never executes side effects before user confirmation.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              operation: { type: 'string', enum: ['product_publish', 'product_update', 'product_sync', 'coupon_create', 'agent_settings_update', 'product_knowledge_update', 'product_automation_update', 'coupon_update', 'coupon_enable', 'coupon_disable', 'coupon_bind', 'coupon_unbind', 'coupon_void', 'coupon_copy', 'model_settings_update', 'order_deliver', 'order_retry', 'order_cancel', 'order_refresh', 'account_login_recovery', 'message_send'], description: 'Canonical mutation operation.' },
              parameters: { type: 'object', additionalProperties: true, description: 'Canonical operation parameters.' },
              instruction: { type: 'string', description: 'Compatibility fallback when canonical parameters cannot be produced.' },
              productId: { type: 'string', description: 'Resolved internal product ID, when applicable.' },
            },
            required: [],
          },
          plan: workspacePrepareWritePlan,
        },
      },
      {
        type: 'function',
        function: {
          name: 'workspace_product_search',
          description: 'Search one account-scoped product by title or external product number. Matching tolerates spacing and punctuation differences and returns candidate product identities.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: { query: { type: 'string', description: 'Exact or near-exact product title or external product number.' } },
            required: ['query'],
          },
          plan: workspaceProductSearchPlan,
        },
      },
    ];
  }

  async executeModelTool(name: string, args: Record<string, unknown>, input: WorkspaceCommandInput): Promise<WorkspaceModelToolResult> {
    await this.deps.assertActorAccess?.(input.adminId);
    if (name === 'workspace_analytics') {
      return executeWorkspaceAnalytics(this.deps, input, args);
    }
    if (name === 'workspace_platform_read') {
      return this.executePlatformRead(args, input);
    }
    const instruction = typeof args.instruction === 'string' ? args.instruction.trim() : '';
    const operation = typeof args.operation === 'string' ? args.operation.trim() : '';
    if (name === 'workspace_product_search') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) throw new ServiceError(422, 'VALIDATION_FAILED', 'workspace product search query is required');
      const result = await this.searchProducts(input, query);
      const items = result.items.map(safeProduct);
      return {
        kind: 'read',
        title: '商品搜索',
        summary: `已按名称/外部编号筛选 ${result.total} 个商品`,
        content: productSearchContent(result.items, result.total),
        data: { total: result.total, ...(result.items.length === 1 ? { productId: result.items[0]!.id } : {}), items },
      };
    }
    if (!instruction && !operation) throw new ServiceError(422, 'VALIDATION_FAILED', 'workspace tool requires operation+parameters or instruction');
    if (name === 'workspace_read') {
      if (requiresWorkspaceWrite(instruction)) throw new ServiceError(422, 'WORKSPACE_WRITE_REQUIRED', '该请求包含商品变更动作，请使用 workspace_prepare_write');
      if (requiresWorkspaceProductSearch(instruction)) throw new ServiceError(422, 'WORKSPACE_PRODUCT_SEARCH_REQUIRED', '该商品按名称或外部编号查找应使用 workspace_product_search');
      const result = await this.execute({ ...input, instruction });
      if (!result || result.mutation) throw new ServiceError(422, 'VALIDATION_FAILED', 'workspace_read only accepts read operations');
      return { kind: 'read', title: result.title, summary: result.summary, content: result.content, data: result.data };
    }
    if (name === 'workspace_prepare_write') {
      const structuredOperation = operation || undefined;
      const parameters = normalizeWorkspacePrepareWriteParameters(args);
      if (!instruction && !structuredOperation) throw new ServiceError(422, 'VALIDATION_FAILED', 'workspace mutation requires operation+parameters or instruction');
      const productId = typeof args.productId === 'string' ? args.productId.trim() : '';
      const preparedInstruction = productId && !/(?:商品(?:ID|id)|productId)\s*[:：=]/i.test(instruction) ? `${instruction}; 商品ID:${productId}` : instruction;
      let plan: NativeWorkspaceWritePlan | undefined;
      try {
        plan = await this.prepareWrite({ ...input, instruction: preparedInstruction, operation: structuredOperation, parameters: productId ? { ...(parameters ?? {}), productId } : parameters });
      } catch (error) {
        if (error instanceof ServiceError && error.code === 'NO_CHANGES') {
          return {
            kind: 'read',
            title: '写入无需变更',
            summary: '目标配置已满足，无需重复修改',
            content: '当前配置已是请求的目标状态，本次无需重复写入。',
            data: { status: 'succeeded', code: 'NO_CHANGES', noChanges: true },
          };
        }
        throw error;
      }
      if (!plan) throw new ServiceError(422, 'VALIDATION_FAILED', 'workspace mutation is not supported by the configured tools');
      return { kind: 'write_plan', title: plan.title, summary: plan.summary, content: plan.content, data: plan.manifest, plan };
    }
    throw new ServiceError(422, 'VALIDATION_FAILED', `unknown workspace tool: ${name}`);
  }

  async prepareWrite(input: WorkspaceCommandInput): Promise<NativeWorkspaceWritePlan | undefined> {
    await this.deps.assertActorAccess?.(input.adminId);
    const existing = await prepareNativeWorkspaceWrite({ store: this.deps.store, adminId: input.adminId, accountId: input.accountId, instruction: input.instruction, operation: input.operation, parameters: input.parameters, attachments: input.attachments });
    if (existing) return existing;
    if (input.operation) return this.prepareStructuredWrite(input);
    if (shouldDelegateNativeRead(input.instruction)) return undefined;
    const kind = detectCommand(input.instruction);
    if (!kind) return undefined;
    const fields = parseFields(input.instruction);
    const accountId = input.accountId;
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    if (kind === 'products' && /(同步|刷新|拉取)/i.test(input.instruction)) return undefined;
    if (kind === 'orders' && /(同步|刷新|拉取)/i.test(input.instruction)) return undefined;

    if (kind === 'orders' && !/(预览)/i.test(input.instruction) && !/(未发货|待发货)/i.test(input.instruction) && /(发货|交付|取消发货|取消交付|重试发货|重试交付)/i.test(input.instruction)) {
      const orderNo = fields.orderNo ?? extractOrderNo(input.instruction);
      if (!orderNo) throw new ServiceError(422, 'VALIDATION_FAILED', '订单号不能为空');
      const action = /(取消发货|取消交付)/i.test(input.instruction) ? 'order_cancel' : /(重试发货|重试交付|重试)/i.test(input.instruction) ? 'order_retry' : 'order_deliver';
      const deliveryType = normalizeDeliveryType(fields.deliveryType ?? input.instruction.match(/(?:deliveryType|交付方式|发货方式)\s*[:：=]?\s*(manual|no_logistics|coupon_only|mixed|人工|免物流|只发卡券|混合)/i)?.[1] ?? (/(免物流|no_logistics)/i.test(input.instruction) ? 'no_logistics' : /只发卡券|coupon_only/i.test(input.instruction) ? 'coupon_only' : /混合|mixed/i.test(input.instruction) ? 'mixed' : /人工|manual/i.test(input.instruction) ? 'manual' : undefined));
      if (action === 'order_deliver' && this.deps.orderDelivery) {
        const preview = await this.deps.orderDelivery.preview({ adminId: input.adminId, accountId, orderNo, deliveryType, trackingRef: fields.trackingRef });
        if (preview.state !== 'ready') throw new ServiceError(422, 'DELIVERY_NOT_READY', 'order delivery preview is blocked', { preview });
      }
      return this.plan(action, action === 'order_cancel' ? '取消订单交付确认' : action === 'order_retry' ? '重试订单交付确认' : '订单发货确认', `准备${action === 'order_cancel' ? '取消' : action === 'order_retry' ? '重试' : '执行'}订单 ${orderNo} 的交付动作`, expiresAt, { action, accountId, orderNo, deliveryType, trackingRef: fields.trackingRef, tradeText: fields.tradeText, idempotencyKey: fields.idempotencyKey ?? `workspace-order:${accountId}:${orderNo}:${action}`, redacted: true });
    }

    if (kind === 'products' && /(知识库|自动化|自动发货|规则|编辑商品|修改商品)/i.test(input.instruction)) {
      const productId = await this.resolveProductId(input, fields.productId);
      const action = /(自动化|规则|发货|改价|赠品|评价)/i.test(input.instruction) ? 'product_automation_update' : /知识库|问答|客服知识/i.test(input.instruction) ? 'product_knowledge_update' : 'product_update';
      const disablingAutomation = action === 'product_automation_update' && /(取消|关闭|停用|禁用)/i.test(input.instruction);
      const product = action === 'product_automation_update' ? await this.deps.products.get(input.adminId, productId) : undefined;
      const automation = action === 'product_automation_update' ? await this.deps.productAutomation.get(input.adminId, productId) : undefined;
      const requestedAutomationConfig = disablingAutomation ? {
        paidAutoDelivery: { enabled: false, couponBatchIds: [] },
        unpaidAutoReprice: { enabled: false },
        reviewGift: { enabled: false, couponBatchIds: [] },
        reviewReminder: { enabled: false },
      } : undefined;
      const automationChanges = action === 'product_automation_update'
        ? buildAutomationPreviewChanges(automation?.config, requestedAutomationConfig, input.instruction)
        : [];
      const productTitle = product?.title ?? automation?.product.title;
      const summary = action === 'product_automation_update'
        ? `${disablingAutomation ? '准备停用' : /(?:启动|开启|启用|打开)/i.test(input.instruction) ? '准备启用' : '准备更新'}商品“${productTitle ?? productId}”的自动化规则${automationChanges.length ? `（${automationChanges.map((change) => `${change.label}：${change.before} → ${change.after}`).join('；')}）` : ''}`
        : action === 'product_knowledge_update' ? `准备更新商品知识库（商品 ${productId}）` : `准备更新商品信息（商品 ${productId}）`;
      const expectedConfigVersion = action === 'product_automation_update'
        ? automation?.configVersion ?? await this.currentProductAutomationVersion(input.adminId, productId)
        : await this.currentProductVersion(input.adminId, productId);
      const manifest: Record<string, unknown> = { action, accountId, productId, expectedConfigVersion, fields: safeFieldNames(fields), ...(productTitle ? { productTitle } : {}), ...(action === 'product_automation_update' ? { automationChanges } : {}) };
      if (disablingAutomation) {
        manifest.config = requestedAutomationConfig;
      }
      return this.plan(action, action === 'product_automation_update' ? `${disablingAutomation ? '停用' : ''}商品自动化规则确认` : action === 'product_knowledge_update' ? '商品知识库确认' : '商品信息变更确认', summary, expiresAt, manifest);
    }

    if (kind === 'coupons') {
      const batchId = fields.batchId ?? extractId(input.instruction) ?? input.instruction.match(/(?:卡券(?:批次)?|启用|禁用|停用|暂停|删除|作废|复制|克隆)\s+([A-Za-z0-9_-]{4,})/i)?.[1];
      if (!batchId) throw new ServiceError(422, 'VALIDATION_FAILED', '卡券批次 ID 不能为空');
      const action = /(绑定|关联)/i.test(input.instruction) ? 'coupon_bind'
        : /(解绑|解除关联)/i.test(input.instruction) ? 'coupon_unbind'
          : /(复制|克隆)/i.test(input.instruction) ? 'coupon_copy'
            : /(删除|作废)/i.test(input.instruction) ? 'coupon_void'
              : /(启用|开启)/i.test(input.instruction) ? 'coupon_enable'
                : /(禁用|停用|暂停)/i.test(input.instruction) ? 'coupon_disable' : 'coupon_update';
      const productId = fields.productId ?? extractProductId(input.instruction);
      const label = action === 'coupon_copy' ? '复制卡券批次确认' : action === 'coupon_bind' || action === 'coupon_unbind' ? '卡券商品关联确认' : '卡券批次变更确认';
      const summary = action === 'coupon_bind' ? `准备将卡券批次 ${batchId} 关联商品 ${productId ?? '未指定'}` : action === 'coupon_unbind' ? `准备解除卡券批次 ${batchId} 与商品 ${productId ?? '未指定'} 的关联` : `准备${action === 'coupon_copy' ? '复制' : action === 'coupon_void' ? '作废' : action === 'coupon_enable' ? '启用' : action === 'coupon_disable' ? '禁用' : '更新'}卡券批次 ${batchId}`;
      return this.plan(action, label, summary, expiresAt, { action, accountId, batchId, productId, patch: { label: fields.label, purpose: fields.purpose, status: fields.status, metadata: fields.metadata }, redacted: true });
    }

    if (kind === 'model_settings' && /(新增|修改|更新|配置|设置)/i.test(input.instruction)) {
      const summary = `准备更新当前账号的 OpenAI-compatible 模型配置（${fields.provider ?? 'Provider 未指定'} / ${fields.model ?? '模型未指定'}）`;
      return this.plan('model_settings_update', '模型配置确认', summary, expiresAt, { action: 'model_settings_update', accountId, configId: fields.configId, expectedVersion: Number(fields.expectedVersion ?? 0) || undefined, provider: fields.provider, model: fields.model, baseUrl: fields.baseUrl, role: fields.role ?? 'primary', wireApi: fields.wireApi, timeoutMs: Number(fields.timeoutMs ?? 60_000), apiKeyConfigured: Boolean(fields.apiKey), redacted: true });
    }
    return undefined;
  }

  private async prepareStructuredWrite(input: WorkspaceCommandInput): Promise<NativeWorkspaceWritePlan | undefined> {
    const operation = input.operation;
    const parameters = input.parameters ?? {};
    const accountId = input.accountId;
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const stringParam = (key: string): string | undefined => typeof parameters[key] === 'string' && String(parameters[key]).trim() ? String(parameters[key]).trim() : undefined;
    const productId = stringParam('productId');
    if (!operation) return undefined;
    if (operation === 'product_publish') {
      if (!productId) throw new ServiceError(422, 'VALIDATION_FAILED', 'productId is required');
      const product = await this.deps.products.get(input.adminId, productId);
      if (product.accountId !== accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
      if (product.status === 'published') throw new ServiceError(409, 'NO_CHANGES', 'product is already published');
      const manifest = { action: operation, accountId, productId, title: product.title, status: product.status, priceMinor: product.priceMinor, categoryCode: product.categoryCode, externalProductRef: product.externalProductRef, requiresExternalExecution: true, redacted: true };
      return this.plan(operation, '商品发布确认', `准备发布商品“${product.title}”（当前状态：${productStatusLabel(product.status)}，价格：${formatMoney(product.priceMinor)}）`, expiresAt, manifest, { action: operation, accountId, productId });
    }
    if (operation === 'product_update') {
      if (!productId || !isRecord(parameters.patch)) throw new ServiceError(422, 'VALIDATION_FAILED', 'product_update requires productId and patch');
      const product = await this.deps.products.get(input.adminId, productId);
      const patch = parameters.patch as Record<string, unknown>;
      const allowed = ['title', 'description', 'categoryCode', 'defaultReplyTemplate', 'priceMinor'];
      const cleanPatch = Object.fromEntries(Object.entries(patch).filter(([key]) => allowed.includes(key)));
      if (!Object.keys(cleanPatch).length) throw new ServiceError(422, 'VALIDATION_FAILED', '商品变更至少需要一个可编辑字段');
      const productRecord = product as unknown as Record<string, unknown>;
      const hasChange = Object.entries(cleanPatch).some(([key, value]) => JSON.stringify(productRecord[key]) !== JSON.stringify(value));
      if (!hasChange) throw new ServiceError(409, 'NO_CHANGES', 'product_update does not change any current field');
      const manifest = { action: operation, accountId, productId, productTitle: product.title, expectedConfigVersion: product.configVersion, fields: Object.keys(cleanPatch), redacted: true };
      return this.plan(operation, '商品信息变更确认', `准备更新商品“${product.title}”的信息（${Object.keys(cleanPatch).join('、')}）`, expiresAt, manifest, { action: operation, accountId, productId, expectedConfigVersion: product.configVersion, patch: cleanPatch });
    }
    if (operation === 'product_sync') {
      const pageSize = toOptionalInt(parameters.pageSize);
      const maxPages = toOptionalInt(parameters.maxPages);
      const manifest = { action: operation, accountId, pageSize, maxPages, redacted: true };
      return this.plan(operation, '商品同步确认', '准备从闲鱼同步当前账号的最新商品列表', expiresAt, manifest, { action: operation, accountId, pageSize, maxPages });
    }
    if (operation === 'product_knowledge_update') {
      if (!productId) throw new ServiceError(422, 'VALIDATION_FAILED', 'product_knowledge_update requires productId');
      const product = await this.deps.products.get(input.adminId, productId);
      if (product.accountId && product.accountId !== accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
      const knowledgeBase = stringParam('knowledgeBase') ?? stringParam('content');
      const mode = stringParam('mode') ?? (parameters.optimize === true ? 'optimize' : undefined);
      if (!knowledgeBase && mode !== 'optimize' && mode !== 'append') throw new ServiceError(422, 'VALIDATION_FAILED', 'knowledge update requires knowledgeBase or mode');
      const manifest = { action: operation, accountId, productId, expectedConfigVersion: product.configVersion, mode: mode ?? 'replace', redacted: true };
      return this.plan(operation, '商品知识库确认', `准备更新商品“${product.title}”知识库`, expiresAt, manifest, { action: operation, accountId, productId, expectedConfigVersion: product.configVersion, knowledgeBase, mode });
    }
    if (operation === 'product_automation_update') {
      if (!productId || !isRecord(parameters.config)) throw new ServiceError(422, 'VALIDATION_FAILED', 'product_automation_update requires productId and config');
      const product = await this.deps.products.get(input.adminId, productId);
      if (product.accountId && product.accountId !== accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
      const current = await this.deps.productAutomation.get(input.adminId, productId);
      const config = parameters.config as Record<string, unknown>;
      validateAutomationConfig(config);
      if (!hasEffectiveAutomationChange(current.config, config)) throw new ServiceError(409, 'NO_CHANGES', 'product_automation_update does not change the current configuration');
      const automationChanges = buildAutomationPreviewChanges(current.config, config);
      const manifest = { action: operation, accountId, productId, productTitle: product.title, expectedConfigVersion: current.configVersion, fields: Object.keys(config), automationChanges, redacted: true };
      const summary = `准备更新商品“${product.title}”的自动化规则${automationChanges.length ? `（${automationChanges.map((change) => `${change.label}：${change.before} → ${change.after}`).join('；')}）` : ''}`;
      return this.plan(operation, '商品自动化规则确认', summary, expiresAt, manifest, { action: operation, accountId, productId, expectedConfigVersion: current.configVersion, config });
    }
    if (operation.startsWith('coupon_')) {
      const batchId = stringParam('batchId');
      if (!batchId) throw new ServiceError(422, 'VALIDATION_FAILED', `${operation} requires batchId; use the batchId returned by the confirmed coupon_create result`);
      const productRef = stringParam('productId');
      const rawPatch = isRecord(parameters.patch) ? parameters.patch : undefined;
      const topAttachmentNames = Array.isArray(parameters.attachmentNames) ? parameters.attachmentNames : undefined;
      const patch = operation === 'coupon_update'
        ? (rawPatch || topAttachmentNames?.length
            ? { ...(rawPatch ?? {}), ...(topAttachmentNames?.length && !Array.isArray(rawPatch?.attachmentNames) ? { attachmentNames: topAttachmentNames } : {}) }
            : undefined)
        : rawPatch;
      if ((operation === 'coupon_bind' || operation === 'coupon_unbind') && !productRef) throw new ServiceError(422, 'VALIDATION_FAILED', `${operation} requires productId`);
      if (operation === 'coupon_update' && (!patch || Object.keys(patch).length === 0)) throw new ServiceError(422, 'VALIDATION_FAILED', 'coupon_update requires a non-empty patch; use coupon_bind to associate a product');
      // State-level idempotency check: skip duplicate mutation if batch is already in target state.
      const existingBatch = typeof this.deps.store.getCouponBatch === 'function'
        ? await this.deps.store.getCouponBatch(input.adminId, batchId).catch(() => undefined)
        : undefined;
      if (existingBatch) {
        if (existingBatch.accountId && existingBatch.accountId !== accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
        if (operation === 'coupon_enable' && existingBatch.status === 'active') throw new ServiceError(409, 'NO_CHANGES', 'coupon batch is already active');
        if (operation === 'coupon_disable' && (existingBatch.status as string) === 'paused') throw new ServiceError(409, 'NO_CHANGES', 'coupon batch is already paused');
        if (operation === 'coupon_void' && existingBatch.status === 'voided') throw new ServiceError(409, 'NO_CHANGES', 'coupon batch is already voided');
        const boundIds = new Set((existingBatch.bindings ?? []).map((b) => b.productId));
        if (operation === 'coupon_bind' && productRef && boundIds.has(productRef)) throw new ServiceError(409, 'NO_CHANGES', 'coupon batch is already bound to this product');
        if (operation === 'coupon_unbind' && productRef && !boundIds.has(productRef)) throw new ServiceError(409, 'NO_CHANGES', 'coupon batch is not bound to this product');
      }
      let productTitle: string | undefined;
      if (productRef && (operation === 'coupon_bind' || operation === 'coupon_unbind')) {
        const product = await this.deps.products.get(input.adminId, productRef);
        if (product.accountId !== accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
        productTitle = product.title;
      }
      const batchLabel = existingBatch?.label?.trim() || undefined;
      const batchSequenceId = existingBatch?.sequenceId ? String(existingBatch.sequenceId) : undefined;
      const batchDisplay = batchLabel ? `「${batchLabel}」` : `批次 ${batchSequenceId ?? batchId}`;
      if (operation === 'coupon_update') {
        if (!patch || Object.keys(patch).length === 0) throw new ServiceError(422, 'VALIDATION_FAILED', 'coupon_update requires a non-empty patch; use coupon_bind to associate a product');
        const normalizedPatch = normalizeCouponUpdatePatch(patch, input.attachments, existingBatch?.metadata?.imageUrls);
        if (existingBatch && !hasEffectiveCouponUpdateChange(existingBatch, normalizedPatch.executionPatch)) {
          throw new ServiceError(409, 'NO_CHANGES', `coupon_update does not change the current coupon batch (fields: ${normalizedPatch.changedFields.join(', ')})`);
        }
        const manifest = { action: operation, accountId, batchId, ...(batchLabel ? { batchLabel } : {}), ...(batchSequenceId ? { batchSequenceId } : {}), productId: productRef, ...(productTitle ? { productTitle } : {}), changedFields: normalizedPatch.changedFields, imageCount: normalizedPatch.imageUrls?.length ?? 0, redacted: true };
        return this.plan(operation, '更新卡券确认', `准备更新卡券${batchDisplay}（变更字段：${normalizedPatch.changedFields.join('、')}）`, expiresAt, manifest, { action: operation, accountId, batchId, patch: normalizedPatch.executionPatch });
      }
      const manifest = { action: operation, accountId, batchId, ...(batchLabel ? { batchLabel } : {}), ...(batchSequenceId ? { batchSequenceId } : {}), productId: productRef, ...(productTitle ? { productTitle } : {}), changedFields: patch ? Object.keys(patch) : [], redacted: true };
      const readableSummary = operation === 'coupon_bind'
        ? `准备将卡券${batchDisplay}绑定到商品「${productTitle ?? '当前商品'}」`
        : operation === 'coupon_unbind'
          ? `准备将卡券${batchDisplay}与商品「${productTitle ?? '当前商品'}」解除绑定`
          : `准备${operation === 'coupon_copy' ? '复制' : operation === 'coupon_void' ? '作废' : operation === 'coupon_enable' ? '启用' : operation === 'coupon_disable' ? '禁用' : '更新'}卡券${batchDisplay}`;
      return this.plan(operation, operation === 'coupon_bind' ? '卡券关联商品确认' : operation === 'coupon_unbind' ? '解除卡券关联确认' : '卡券批次变更确认', readableSummary, expiresAt, manifest, { action: operation, accountId, batchId, productId: productRef, patch });
    }
    if (operation === 'order_deliver' || operation === 'order_retry' || operation === 'order_cancel') {
      const orderNo = stringParam('orderNo');
      if (!orderNo) throw new ServiceError(422, 'VALIDATION_FAILED', 'order operation requires orderNo');
      const existingOrder = typeof this.deps.orders?.get === 'function'
        ? await this.deps.orders.get({ adminId: input.adminId, orderNo, accountId }).catch(() => undefined)
        : undefined;
      if (existingOrder) {
        if (operation === 'order_deliver' && existingOrder.deliveryStatus === 'delivered') throw new ServiceError(409, 'NO_CHANGES', 'order is already delivered');
        if (operation === 'order_cancel' && existingOrder.deliveryStatus === 'cancelled') throw new ServiceError(409, 'NO_CHANGES', 'order delivery is already cancelled');
      }
      const deliveryType = stringParam('deliveryType');
      if (operation === 'order_deliver' && this.deps.orderDelivery) {
        const preview = await this.deps.orderDelivery.preview({ adminId: input.adminId, accountId, orderNo, deliveryType: normalizeDeliveryType(deliveryType) });
        if (preview.state !== 'ready') throw new ServiceError(422, 'DELIVERY_NOT_READY', 'order delivery preview is blocked', { preview });
      }
      const manifest = { action: operation, accountId, orderNo, deliveryType, trackingRef: stringParam('trackingRef'), redacted: true };
      return this.plan(operation, '订单交付确认', `准备${operation === 'order_cancel' ? '取消' : operation === 'order_retry' ? '重试' : '执行'}订单 ${orderNo} 的交付动作`, expiresAt, manifest, { action: operation, accountId, orderNo, deliveryType, trackingRef: stringParam('trackingRef'), tradeText: stringParam('tradeText'), idempotencyKey: stringParam('idempotencyKey') });
    }
    if (operation === 'order_refresh') {
      const pageSize = toOptionalInt(parameters.pageSize);
      const maxPages = toOptionalInt(parameters.maxPages);
      const manifest = { action: operation, accountId, pageSize, maxPages, redacted: true };
      return this.plan(operation, '订单同步确认', '准备从闲鱼刷新当前账号的最新订单列表', expiresAt, manifest, { action: operation, accountId, pageSize, maxPages });
    }
    if (operation === 'account_login_recovery') {
      const manifest = { action: operation, accountId, redacted: true };
      return this.plan(operation, '账号重新授权确认', '准备为当前账号创建登录恢复 / 扫码授权会话', expiresAt, manifest, { action: operation, accountId });
    }
    if (operation === 'message_send') {
      const conversationId = stringParam('conversationId');
      const text = stringParam('text') ?? stringParam('bodyText');
      if (!conversationId || !text) throw new ServiceError(422, 'VALIDATION_FAILED', 'message_send requires conversationId and text');
      const manifest = { action: operation, accountId, conversationId, textLength: text.length, preview: text.slice(0, 80), redacted: true };
      return this.plan(operation, '发送买家消息确认', `准备向会话 ${conversationId} 发送人工回复（${text.length} 字符）`, expiresAt, manifest, { action: operation, accountId, conversationId, text });
    }
    if (operation === 'model_settings_update') {
      const provider = stringParam('provider');
      const model = stringParam('model');
      const baseUrl = stringParam('baseUrl');
      if (!provider || !model || !baseUrl) throw new ServiceError(422, 'VALIDATION_FAILED', 'model_settings_update requires provider, baseUrl and model');
      const executionPlan = { action: operation, accountId, configId: stringParam('configId'), expectedVersion: toOptionalInt(parameters.expectedVersion), provider, model, baseUrl, role: stringParam('role') ?? 'primary', alias: stringParam('alias') ?? stringParam('role') ?? 'primary', label: stringParam('label'), wireApi: stringParam('wireApi'), timeoutMs: toOptionalInt(parameters.timeoutMs) ?? 60_000, apiKey: stringParam('apiKey') };
      const manifest = { ...executionPlan, apiKey: undefined, apiKeyConfigured: Boolean(executionPlan.apiKey), redacted: true };
      return this.plan(operation, '模型配置确认', `准备更新当前账号的 OpenAI-compatible 模型配置（${provider} / ${model}）`, expiresAt, manifest, executionPlan);
    }
    return undefined;
  }

  async execute(input: WorkspaceCommandInput): Promise<WorkspaceCommandResult | undefined> {
    await this.deps.assertActorAccess?.(input.adminId);
    const normalized = input.instruction.replace(/\s+/g, ' ').trim();
    if (shouldDelegateNativeRead(normalized)) return executeNativeWorkspaceRead({ store: this.deps.store, adminId: input.adminId, accountId: input.accountId, instruction: normalized });
    const kind = detectCommand(normalized);
    if (!kind) return executeNativeWorkspaceRead({ store: this.deps.store, adminId: input.adminId, accountId: input.accountId, instruction: normalized });
    if (!(await this.deps.store.hasAccountScope(input.adminId, input.accountId))) throw new Error('ACCOUNT_SCOPE_FORBIDDEN');
    const fields = parseFields(normalized);

    if (kind === 'accounts') {
      if (/(检查|刷新|验证|连接|健康)/i.test(normalized)) {
        if (!this.deps.verifyAccount) throw new ServiceError(501, 'ACCOUNT_VERIFY_UNAVAILABLE', '账号连接验证能力未接入');
        const verification = await this.deps.verifyAccount({ adminId: input.adminId, accountId: input.accountId, requestId: input.requestId, traceId: input.traceId });
        const status = verification.success ? '连接正常' : verification.accountInvalid ? '账号已失效，需要重新授权' : '连接检查失败';
        return { kind: 'agent_activity', title: '账号连接检查', summary: status, content: `${status}${verification.errorCode ? `（${verification.errorCode}）` : ''}`, data: { accountId: input.accountId, success: verification.success, accountInvalid: verification.accountInvalid ?? false, errorCode: verification.errorCode, message: verification.message } };
      }
      if (/(失效|重新授权|重新登录|二维码|登录恢复)/i.test(normalized)) {
        if (!this.deps.startLoginRecovery) throw new ServiceError(501, 'ACCOUNT_RECOVERY_UNAVAILABLE', '账号登录恢复能力未接入');
        const recovery = await this.deps.startLoginRecovery({ adminId: input.adminId, accountId: input.accountId, requestId: input.requestId, traceId: input.traceId });
        return { kind: 'agent_activity', title: '账号登录恢复', summary: `已创建登录恢复会话 ${recovery.loginSessionId}`, content: `账号登录恢复入口已创建，状态：${recovery.status}。请在登录会话中完成扫码或验证。`, data: { ...recovery, qrImageDataUrl: recovery.qrImageDataUrl ? '[QR_IMAGE_AVAILABLE]' : undefined, redacted: true } };
      }
      return this.accountsResult(input);
    }
    if (kind === 'dashboard') return this.dashboardResult(input);
    if (kind === 'agent_activity') {
      const runId = fields.runId ?? (normalized.match(/(?:运行|run)\s*(?:ID|id)?\s*[:：]?\s*([A-Za-z0-9_-]{4,})/i)?.[1]);
      if (runId && /(详情|流程|步骤|工作流)/i.test(normalized)) {
        const detail = await this.deps.autoReplyActivity.detail({ adminId: input.adminId, runId });
        return { kind: 'agent_activity', title: 'Agent 运行详情', summary: `已读取 Agent Run ${runId}`, content: formatAgentDetail(detail), data: { run: { id: detail.run.id, status: detail.run.status, stage: detail.run.stage, decision: detail.run.decision, failureCode: detail.run.failureCode }, events: (detail.events ?? []).map((event) => ({ eventType: event.eventType, occurredAt: event.occurredAt })) } };
      }
      if (/(列表|运行中|失败|转人工|步骤|工作流)/i.test(normalized)) {
        const result = await this.deps.autoReplyActivity.list({ adminId: input.adminId, query: { accountId: input.accountId, page: 1, pageSize: 20 } });
        return { kind: 'agent_activity', title: 'Agent 运行列表', summary: `已读取 ${result.items.length} 条 Agent Run`, content: result.items.length ? result.items.map((item) => `${item.id} · ${item.status} · ${item.stage ?? '阶段未知'} · ${item.decision ?? '决策未知'}`).join('\n') : '当前时间范围暂无 Agent Run。', data: result };
      }
      const summary = await this.deps.autoReplyActivity.summary({ adminId: input.adminId, accountId: input.accountId });
      return { kind: 'agent_activity', title: 'Agent 运营数据', summary: `已读取 Agent 运营摘要（${summary.inboundCount} 条入站）`, content: `过去 24 小时收到 ${summary.inboundCount} 条消息，完成率 ${(summary.completionRate <= 1 ? summary.completionRate * 100 : summary.completionRate).toFixed(1)}%，转人工 ${summary.handoffCount} 条，失败 ${summary.failedCount} 条，P95 ${Math.round(summary.p95DurationMs)}ms。`, data: { ...summary } };
    }
    if (kind === 'products' && /(自动化|规则|发货|改价|赠品|评价)/i.test(normalized) && !/(修改|更新|配置|设置|启用|禁用|取消|关闭|停用)/i.test(normalized)) {
      const productId = await this.resolveProductId(input, fields.productId);
      const config = await this.deps.productAutomation.get(input.adminId, productId);
      const couponBatchIds = config.config.paidAutoDelivery.couponBatchIds ?? [];
      const couponBatches = await Promise.all(couponBatchIds.map(async (batchId) => {
        try {
          return await this.deps.coupons.get(input.adminId, String(batchId));
        } catch {
          return { id: String(batchId), status: 'missing' };
        }
      }));
      const couponBatchActive = couponBatches.length > 0 && couponBatches.every((batch) => batch.status === 'active');
      return { kind: 'products', title: '商品自动化规则', summary: `已读取商品自动化规则（v${config.configVersion}）`, content: `商品 ${config.product.title}：自动发货 ${config.config.paidAutoDelivery.enabled ? '开启' : '关闭'}，未付款改价 ${config.config.unpaidAutoReprice.enabled ? '开启' : '关闭'}，赠品 ${config.config.reviewGift.enabled ? '开启' : '关闭'}，求评价 ${config.config.reviewReminder.enabled ? '开启' : '关闭'}。`, data: { ...config, couponBatches, couponBatchActive } };
    }
    if (kind === 'products' && /知识库/i.test(normalized) && !/(修改|更新|编辑|生成|优化)/i.test(normalized)) {
      const productId = await this.resolveProductId(input, fields.productId);
      const product = await this.deps.products.get(input.adminId, productId);
      return { kind: 'products', title: '商品知识库', summary: `已读取商品知识库（${product.title}）`, content: product.knowledgeBase?.trim() || '该商品尚未配置知识库。', data: { productId, title: product.title, knowledgeBase: product.knowledgeBase ?? '' } };
    }
    if (kind === 'products' && /(查询|查看|列出|列表|搜索|查找|匹配|详情|状态|标题)/i.test(normalized) && !/(知识库|自动化规则|发货规则|改价|赠品|评价|同步|刷新|拉取)/i.test(normalized)) {
      const productId = fields.productId ?? extractProductId(normalized);
      if (productId && /(详情|detail|ID|编号)/i.test(normalized)) {
        const product = await this.deps.products.get(input.adminId, productId);
        if (product.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
        return { kind: 'products', title: '商品详情', summary: `已读取商品 ${product.id}`, content: `商品 ${product.title} · 状态 ${product.status} · 价格 ${formatMoney(product.priceMinor)} · 配置版本 v${product.configVersion}`, data: { product: safeProduct(product) } };
      }
      const accountScopedBrowse = /(?:当前账号|本账号|这个账号).*(?:商品|产品)|(?:商品|产品).*(?:当前账号|本账号|这个账号)/i.test(normalized);
      const query = { accountId: input.accountId, keyword: accountScopedBrowse ? undefined : fields.keyword ?? extractKeyword(normalized, ['查询商品', '查看商品', '列出商品', '商品列表']), status: normalizeProductStatus(fields.status ?? extractStatus(normalized)), page: toOptionalInt(fields.page) ?? 1, pageSize: Math.min(100, toOptionalInt(fields.pageSize) ?? 20), sortBy: 'updatedAt' as const, sortOrder: 'desc' as const };
      if (typeof (this.deps.products as unknown as { list?: unknown }).list !== 'function') return executeNativeWorkspaceRead({ store: this.deps.store, adminId: input.adminId, accountId: input.accountId, instruction: normalized });
      const result = await this.deps.products.list(input.adminId, query);
      return productListResult(result.items, result.total);
    }
    if (kind === 'products' && /(同步|刷新|拉取)/i.test(normalized)) {
      const result = await this.deps.productSync.sync({ adminId: input.adminId, accountId: input.accountId, pageSize: fields.pageSize, maxPages: fields.maxPages, requestId: input.requestId, traceId: input.traceId });
      return { kind: 'products', title: '商品同步', summary: `商品同步完成：拉取 ${result.fetchedCount}，新增 ${result.createdCount}，更新 ${result.updatedCount}`, content: `商品同步完成。同步批次 ${result.syncRunId}；拉取 ${result.fetchedCount} 个，新增 ${result.createdCount} 个，更新 ${result.updatedCount} 个，跳过本地草稿 ${result.skippedLocalDraftCount} 个。`, data: { operation: 'product_sync', syncRunId: result.syncRunId, accountId: result.accountId, pagesFetched: result.pagesFetched, fetchedCount: result.fetchedCount, createdCount: result.createdCount, updatedCount: result.updatedCount, skippedLocalDraftCount: result.skippedLocalDraftCount, hasMore: result.hasMore }, mutation: true, operation: 'product_sync' };
    }
    if (kind === 'orders' && /(同步|刷新|拉取)/i.test(normalized)) {
      const result = await this.deps.orders.refresh({ adminId: input.adminId, accountId: input.accountId, pageSize: fields.pageSize, maxPages: fields.maxPages, requestId: input.requestId, traceId: input.traceId });
      return { kind: 'orders', title: '订单同步', summary: `订单同步完成：拉取 ${result.fetchedCount}，新增 ${result.createdCount}，更新 ${result.updatedCount}`, content: `订单同步完成。同步批次 ${result.syncRunId}；拉取 ${result.fetchedCount} 个，新增 ${result.createdCount} 个，更新 ${result.updatedCount} 个，删除 ${result.deletedCount} 个。`, data: { operation: 'order_refresh', syncRunId: result.syncRunId, accountId: result.accountId, pagesFetched: result.pagesFetched, fetchedCount: result.fetchedCount, createdCount: result.createdCount, updatedCount: result.updatedCount, deletedCount: result.deletedCount, hasMore: result.hasMore }, mutation: true, operation: 'order_refresh' };
    }
    if (kind === 'orders' && /(交付预览|发货预览|预览发货)/i.test(normalized)) {
      const orderNo = fields.orderNo ?? extractOrderNo(normalized);
      if (!orderNo) throw new ServiceError(422, 'VALIDATION_FAILED', '订单号不能为空');
      return this.orderDeliveryPreview(input, orderNo);
    }
    if (kind === 'orders' && /(查询|查看|列出|列表|待付款|待发货|待收货|待评价|退款|售后|筛选)/i.test(normalized) && !/(详情|订单号|order\s*no)/i.test(normalized)) {
      const query = { accountId: input.accountId, paymentStatus: normalizePaymentStatus(fields.paymentStatus ?? extractStatusToken(normalized, ['待付款', '已付款', '已支付'])), orderStatus: normalizeOrderStatus(fields.orderStatus), deliveryStatus: normalizeDeliveryStatus(fields.deliveryStatus ?? extractStatusToken(normalized, ['待发货', '待收货'])), afterSalesStatus: normalizeAfterSalesStatus(fields.afterSalesStatus ?? extractStatusToken(normalized, ['退款', '售后'])), sortBy: 'createdAt' as const, sortOrder: 'desc' as const, page: toOptionalInt(fields.page) ?? 1, pageSize: Math.min(100, toOptionalInt(fields.pageSize) ?? 20) };
      if (typeof (this.deps.orders as unknown as { list?: unknown }).list !== 'function') return executeNativeWorkspaceRead({ store: this.deps.store, adminId: input.adminId, accountId: input.accountId, instruction: normalized });
      const result = await this.deps.orders.list(input.adminId, query);
      return orderListResult(result.items, result.total);
    }
    if (kind === 'orders' && /(详情|订单号|order)/i.test(normalized)) {
      const orderNo = fields.orderNo ?? normalized.match(/(?:订单号|order(?:\s*no)?)\s*[:：]?\s*([A-Za-z0-9_-]{4,})/i)?.[1];
      if (!orderNo) throw new ServiceError(422, 'VALIDATION_FAILED', '订单号不能为空');
      const order = await this.deps.orders.get({ adminId: input.adminId, orderNo, accountId: input.accountId });
      return { kind: 'orders', title: '订单详情', summary: `已读取订单 ${order.orderNo}`, content: `订单 ${order.orderNo} · ${order.itemTitle} · 支付 ${order.paymentStatus} · 交付 ${order.deliveryStatus} · 售后 ${order.afterSalesStatus}`, data: { order } };
    }
    if (kind === 'agent_settings') {
      const settings = await this.deps.autoReplyAgentSettings.get(input.adminId, input.accountId);
      const safe = { ...settings, systemPrompt: undefined, userPromptTemplate: undefined };
      return { kind: 'agent_activity', title: 'Agent 配置', summary: `已读取 Agent 配置 v${settings.configVersion}`, content: `自动回复 Agent 当前${settings.enabled ? '已启用' : '已停用'}，配置版本 v${settings.configVersion}，发送模式 ${settings.sendMode}，循环上限 ${settings.maxLoops}，工具调用上限 ${settings.maxToolCalls}，总超时 ${settings.totalTimeoutSeconds}s。`, data: safe };
    }
    if (kind === 'model_settings') {
      const configs = await this.deps.openaiSettings.list({ adminId: input.adminId, accountId: input.accountId });
      if (/(测试|连通|模型列表)/i.test(normalized)) {
        const configId = fields.configId ?? configs.find((item) => item.role === 'primary')?.id;
        const models = await this.deps.openaiSettings.listModels({ adminId: input.adminId, accountId: input.accountId, configId });
        return { kind: 'agent_activity', title: '模型连通性', summary: `模型连接成功，返回 ${models.length} 个模型`, content: `模型 Provider 连接成功，当前可用模型 ${models.length} 个。${models.slice(0, 12).map((item) => `\n- ${item.id}`).join('')}`, data: { configId, modelCount: models.length, models: models.slice(0, 50) } };
      }
      return { kind: 'agent_activity', title: '模型配置', summary: `已读取 ${configs.length} 个模型配置`, content: configs.length ? configs.map((item) => `${item.role === 'primary' ? '主' : '备'}配置：${item.provider} / ${item.model} / ${item.baseUrl} / API Key ${item.apiKeyHint ?? '已配置'}`).join('\n') : '当前账号尚未配置 OpenAI-compatible 模型。', data: { items: configs } };
    }
    return executeNativeWorkspaceRead({ store: this.deps.store, adminId: input.adminId, accountId: input.accountId, instruction: normalized });
  }

  async confirm(input: { plan: NativeWorkspaceWritePlan; run: RunRecord; step: StepRecord; adminId: string; requestId: string; traceId: string }): Promise<{ resultSummary: string; outputSummary: string; data?: Record<string, unknown> }> {
    await this.deps.assertActorAccess?.(input.adminId);
    const { action, accountId } = input.plan.manifest;
    const execution = input.plan.executionPlan ?? input.plan.manifest;
    if (action === 'product_publish') {
      return this.confirmProductPublish(input, String(accountId ?? input.run.accountId));
    }
    if (action === 'product_update' || action === 'product_knowledge_update' || action === 'product_automation_update') {
      const productId = String(input.plan.manifest.productId);
      const product = await this.deps.products.get(input.adminId, productId);
      const version = Number(execution.expectedConfigVersion ?? input.plan.manifest.expectedConfigVersion ?? product.configVersion);
      if (action === 'product_update') {
        const patch: Record<string, unknown> = isRecord(execution.patch) ? execution.patch : {};
        if (Object.keys(patch).length === 0) throw new ServiceError(422, 'VALIDATION_FAILED', '商品变更至少需要一个可编辑字段');
        const updated = await this.deps.products.update({ adminId: input.adminId, productId, accountId: String(accountId), expectedConfigVersion: version, patch, requestId: input.requestId, traceId: input.traceId });
        return { resultSummary: `商品信息已更新（v${updated.configVersion}）`, outputSummary: `商品 ${updated.title} 信息已更新`, data: { productId, configVersion: updated.configVersion, changedFields: Object.keys(patch) } };
      }
      if (action === 'product_knowledge_update') {
        const knowledgeBase = typeof execution.knowledgeBase === 'string' ? execution.knowledgeBase : undefined;
        if (!knowledgeBase) {
          const generated = execution.mode === 'optimize'
            ? await this.deps.productKnowledgeBase.optimize({ adminId: input.adminId, productId, accountId: String(accountId), expectedConfigVersion: version, requestId: input.requestId, traceId: input.traceId })
            : await this.deps.productKnowledgeBase.appendFromConversations({ adminId: input.adminId, productId, accountId: String(accountId), expectedConfigVersion: version, requestId: input.requestId, traceId: input.traceId });
          return { resultSummary: generated.changed ? `商品知识库已${execution.mode === 'optimize' ? '优化' : '生成'}（v${generated.product.configVersion}）` : '商品知识库无需变更', outputSummary: generated.changed ? `商品 ${generated.product.title} 知识库已更新` : `商品 ${generated.product.title} 知识库内容未变化`, data: { productId, configVersion: generated.product.configVersion, changed: generated.changed, conversationCount: generated.conversationCount, messageCount: generated.messageCount } };
        }
        const updated = await this.deps.products.update({ adminId: input.adminId, productId, accountId: String(accountId), expectedConfigVersion: version, patch: { knowledgeBase }, requestId: input.requestId, traceId: input.traceId });
        return { resultSummary: `商品知识库已更新（v${updated.configVersion}）`, outputSummary: `商品 ${updated.title} 知识库已更新`, data: { productId, configVersion: updated.configVersion } };
      }
      let config: unknown = execution.config;
      if (!config) throw new ServiceError(422, 'VALIDATION_FAILED', '自动化规则配置不能为空');
      const updated = await this.deps.productAutomation.update({ adminId: input.adminId, productId, expectedConfigVersion: Number(execution.expectedConfigVersion ?? input.plan.manifest.expectedConfigVersion ?? 1), config, requestId: input.requestId, traceId: input.traceId });
      const persisted = await this.deps.productAutomation.get(input.adminId, productId);
      if (persisted.configVersion !== updated.configVersion || (updated.configDigest && persisted.configDigest !== updated.configDigest)) {
        throw new ServiceError(500, 'WORKSPACE_STORE_ERROR', '商品自动化规则落库回读校验失败');
      }
      const couponBatches = await this.loadAutomationCouponBatches(input.adminId, persisted.config);
      const resultData = {
        persisted: true,
        persistenceVerifiedAt: persisted.updatedAt,
        product: { id: product.id, externalProductRef: product.externalProductRef, title: product.title },
        productId,
        configVersion: persisted.configVersion,
        configDigest: persisted.configDigest,
        config: persisted.config,
        couponBatches,
      };
      return { resultSummary: `商品自动化规则已更新（v${persisted.configVersion}）`, outputSummary: formatAutomationPersistedResult(resultData), data: resultData };
    }
    if (typeof action === 'string' && action.startsWith('coupon_')) return this.confirmCoupon(input, action);
    if (action === 'order_deliver' || action === 'order_retry' || action === 'order_cancel') {
      const delivery = this.deps.orderDelivery;
      if (!delivery) throw new ServiceError(501, 'ORDER_DELIVERY_UNAVAILABLE', '订单交付能力未接入');
      const orderNo = String(execution.orderNo ?? input.plan.manifest.orderNo ?? '');
      const accountIdValue = String(accountId ?? input.run.accountId);
      if (!orderNo) throw new ServiceError(422, 'VALIDATION_FAILED', '订单号不能为空');
      if (action === 'order_cancel') {
        const cancelled = await delivery.cancel({ adminId: input.adminId, accountId: accountIdValue, orderNo, requestId: input.requestId, traceId: input.traceId });
        return { resultSummary: `订单 ${orderNo} 交付已取消`, outputSummary: `订单 ${orderNo} 的交付动作已取消`, data: { record: cancelled } };
      }
      const result = action === 'order_retry'
        ? await delivery.retry({ adminId: input.adminId, accountId: accountIdValue, orderNo, requestId: input.requestId, traceId: input.traceId, idempotencyKey: String(execution.idempotencyKey ?? `workspace-order:${accountIdValue}:${orderNo}:retry`) })
        : await delivery.deliver({ adminId: input.adminId, accountId: accountIdValue, orderNo, deliveryType: execution.deliveryType as OrderDeliveryType | undefined, trackingRef: typeof execution.trackingRef === 'string' ? execution.trackingRef : undefined, tradeText: typeof execution.tradeText === 'string' ? execution.tradeText : undefined, idempotencyKey: String(execution.idempotencyKey ?? `workspace-order:${accountIdValue}:${orderNo}:deliver`), requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `订单 ${orderNo} 交付${result.record.status === 'succeeded' ? '成功' : '已记录为 ' + result.record.status}`, outputSummary: `订单 ${orderNo} 交付状态：${result.record.status}`, data: { record: result.record, order: result.order } };
    }
    if (action === 'model_settings_update') {
      const configId = typeof input.plan.manifest.configId === 'string' ? input.plan.manifest.configId : undefined;
      const saved = await this.deps.openaiSettings.save({ adminId: input.adminId, accountId: String(accountId), configId, role: (String(execution.role ?? 'primary') as 'primary' | 'backup'), provider: String(execution.provider ?? ''), alias: String(execution.alias ?? execution.role ?? 'primary'), label: typeof execution.label === 'string' ? execution.label : undefined, baseUrl: String(execution.baseUrl ?? ''), model: String(execution.model ?? ''), wireApi: typeof execution.wireApi === 'string' ? execution.wireApi as never : undefined, timeoutMs: Number(execution.timeoutMs ?? 60_000), apiKey: typeof execution.apiKey === 'string' ? execution.apiKey : undefined, expectedVersion: Number(execution.expectedVersion ?? 0) || undefined, requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `模型配置已保存（${saved.provider} / ${saved.model}）`, outputSummary: `模型配置已保存，API Key ${saved.apiKeyHint ?? '已配置'}`, data: { id: saved.id, provider: saved.provider, model: saved.model, apiKeyHint: saved.apiKeyHint } };
    }
    if (action === 'product_sync') {
      const result = await this.deps.productSync.sync({ adminId: input.adminId, accountId: String(accountId ?? input.run.accountId), pageSize: toOptionalInt(execution.pageSize), maxPages: toOptionalInt(execution.maxPages), requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `商品同步完成：拉取 ${result.fetchedCount}，新增 ${result.createdCount}，更新 ${result.updatedCount}`, outputSummary: `商品同步完成（批次 ${result.syncRunId}）`, data: { ...result } };
    }
    if (action === 'order_refresh') {
      const result = await this.deps.orders.refresh({ adminId: input.adminId, accountId: String(accountId ?? input.run.accountId), pageSize: toOptionalInt(execution.pageSize), maxPages: toOptionalInt(execution.maxPages), requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `订单同步完成：拉取 ${result.fetchedCount}，新增 ${result.createdCount}，更新 ${result.updatedCount}`, outputSummary: `订单同步完成（批次 ${result.syncRunId}）`, data: { ...result } };
    }
    if (action === 'account_login_recovery') {
      if (!this.deps.startLoginRecovery) throw new ServiceError(501, 'ACCOUNT_RECOVERY_UNAVAILABLE', '账号登录恢复能力未接入');
      const recovery = await this.deps.startLoginRecovery({ adminId: input.adminId, accountId: String(accountId ?? input.run.accountId), requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `已创建登录恢复会话 ${recovery.loginSessionId}`, outputSummary: `账号登录恢复会话已创建（状态：${recovery.status}）`, data: { ...recovery, qrImageDataUrl: recovery.qrImageDataUrl ? '[QR_IMAGE_AVAILABLE]' : undefined, redacted: true } };
    }
    if (action === 'message_send') {
      if (!this.deps.sendBuyerMessage) throw new ServiceError(501, 'MESSAGE_SEND_UNAVAILABLE', '买家消息发送能力未接入');
      const conversationId = String(execution.conversationId ?? input.plan.manifest.conversationId ?? '');
      const text = String(execution.text ?? '');
      if (!conversationId || !text) throw new ServiceError(422, 'VALIDATION_FAILED', 'message_send requires conversationId and text');
      const sent = await this.deps.sendBuyerMessage({ adminId: input.adminId, accountId: String(accountId ?? input.run.accountId), conversationId, text, requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `已向会话 ${conversationId} 发送回复`, outputSummary: `消息已发送至会话 ${conversationId}`, data: { conversationId, sent, redacted: true } };
    }
    throw new ServiceError(422, 'VALIDATION_FAILED', `unsupported workspace action: ${String(action)}`);
  }

  async canExecuteProductPublish(input: { adminId: string; manifest: Record<string, unknown> }): Promise<boolean> {
    if (input.manifest.action !== 'product_publish') return false;
    const productId = String(input.manifest.productId ?? '');
    const accountId = String(input.manifest.accountId ?? '');
    if (!productId || !accountId) return false;
    const product = await this.deps.products.get(input.adminId, productId);
    if (product.accountId !== accountId || product.status === 'published') return false;
    return (await this.loadProductImages(product)).length > 0;
  }

  private async confirmProductPublish(input: { plan: NativeWorkspaceWritePlan; run: RunRecord; step: StepRecord; adminId: string; requestId: string; traceId: string }, accountId: string) {
    const productId = String(input.plan.manifest.productId ?? '');
    if (!productId) throw new ServiceError(422, 'VALIDATION_FAILED', 'productId is required');
    const product = await this.deps.products.get(input.adminId, productId);
    if (product.accountId !== accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    if (product.status === 'published' && product.externalProductRef) throw new ServiceError(409, 'CONFLICT', 'product is already published');
    const images = await this.loadProductImages(product);
    if (images.length === 0) throw new ServiceError(422, 'VALIDATION_FAILED', 'product publish requires at least one stored product image');
    const attrs = product.attributes?.publish && typeof product.attributes.publish === 'object' ? product.attributes.publish as Record<string, unknown> : {};
    const postageMode = normalizePostageMode(attrs.postageMode);
    await this.deps.assertActorAccess?.(input.adminId);
    const published = await this.deps.productPublisher.publish({
      adminId: input.adminId,
      accountId,
      title: product.title,
      description: product.description ?? product.title,
      categoryCode: product.categoryCode,
      priceMinor: Number(product.priceMinor ?? 0),
      originalPriceMinor: toOptionalInt(attrs.originalPriceMinor),
      postageMode,
      postageMinor: toOptionalInt(attrs.postageMinor),
      location: attrs.location && typeof attrs.location === 'object' ? attrs.location as never : undefined,
      images,
      requestId: input.requestId,
      traceId: input.traceId,
    });
    return {
      resultSummary: `商品“${published.product.title}”已发布到闲鱼`,
      outputSummary: `商品发布成功，闲鱼商品 ${published.itemId}`,
      data: { productId: published.product.id, itemId: published.itemId, itemUrl: published.itemUrl, imageCount: published.imageUrls.length, redacted: true },
    };
  }

  private async loadProductImages(product: Awaited<ReturnType<ProductService['get']>>): Promise<ProductPublishImageInput[]> {
    const assets = (product.assets ?? []).filter((asset) => asset.status === 'active');
    const output: ProductPublishImageInput[] = [];
    for (const asset of assets.slice(0, 9)) {
      const stored = this.deps.objectStorage ? await this.deps.objectStorage.getObject(asset.storageKey) : undefined;
      if (!stored) continue;
      output.push({ filename: asset.storageKey.split('/').pop() || asset.id, contentType: stored.contentType || asset.mimeType || 'application/octet-stream', data: stored.body });
    }
    return output;
  }

  private async confirmCoupon(input: { plan: NativeWorkspaceWritePlan; run: RunRecord; step: StepRecord; adminId: string; requestId: string; traceId: string }, action: string) {
    const execution = input.plan.executionPlan ?? input.plan.manifest;
    const batchId = String(execution.batchId ?? input.plan.manifest.batchId ?? '');
    if (action === 'coupon_bind' || action === 'coupon_unbind') {
      const productId = String(execution.productId ?? input.plan.manifest.productId ?? '');
      if (!productId) throw new ServiceError(422, 'VALIDATION_FAILED', 'productId is required');
      const result = action === 'coupon_bind' ? await this.deps.coupons.bind({ adminId: input.adminId, batchId, productId, requestId: input.requestId, traceId: input.traceId }) : await this.deps.coupons.unbind({ adminId: input.adminId, batchId, productId, requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: action === 'coupon_bind' ? '卡券已关联商品' : '卡券已解除商品关联', outputSummary: action === 'coupon_bind' ? '卡券商品关联已完成' : '卡券商品解绑已完成', data: result };
    }
    if (action === 'coupon_void') {
      const result = await this.deps.coupons.void({ adminId: input.adminId, batchId, requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: '卡券批次已作废', outputSummary: '卡券批次已作废并保留历史', data: result };
    }
    if (action === 'coupon_enable' || action === 'coupon_disable') {
      const result = await this.deps.coupons.update({ adminId: input.adminId, batchId, patch: { status: action === 'coupon_enable' ? 'active' : 'paused' }, requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `卡券批次已${action === 'coupon_enable' ? '启用' : '禁用'}`, outputSummary: `卡券批次状态：${result.status}`, data: result };
    }
    if (action === 'coupon_copy') {
      const source = await this.deps.store.getCouponBatch(input.adminId, batchId);
      if (!source) throw new ServiceError(404, 'NOT_FOUND', 'coupon batch not found');
      const created = await this.deps.coupons.create({ adminId: input.adminId, accountId: source.accountId, label: `${source.label ?? source.sequenceId ?? batchId}（复制）`, purpose: source.purpose, metadata: source.metadata, requestId: input.requestId, traceId: input.traceId });
      const contents = (source.items ?? []).map((item) => item.content).filter(Boolean);
      if (contents.length) await this.deps.coupons.importItems({ adminId: input.adminId, batchId: String((created as Record<string, unknown>).batchId ?? ''), contents, requestId: input.requestId, traceId: input.traceId });
      return { resultSummary: `卡券批次已复制为 ${String((created as Record<string, unknown>).batchId ?? '')}`, outputSummary: '卡券复制完成', data: { created, copiedItemCount: contents.length } };
    }
    const patch = (execution.patch ?? input.plan.manifest.patch ?? {}) as Record<string, unknown>;
    const existingBatch = typeof this.deps.store.getCouponBatch === 'function'
      ? await this.deps.store.getCouponBatch(input.adminId, batchId)
      : undefined;
    const rawMetadata = isRecord(patch.metadata) ? { ...patch.metadata } : undefined;
    const textContent = typeof patch.textContent === 'string' ? patch.textContent : typeof patch.content === 'string' ? patch.content : undefined;
    const mergedMetadata = rawMetadata || textContent !== undefined
      ? {
          ...(existingBatch?.metadata ?? {}),
          ...(rawMetadata ?? {}),
          ...(textContent !== undefined ? { textContent } : {}),
        }
      : undefined;
    const updatePatch = {
      ...(typeof patch.label === 'string' ? { label: patch.label } : {}),
      ...(typeof patch.purpose === 'string' ? { purpose: patch.purpose } : {}),
      ...(typeof patch.status === 'string' ? { status: patch.status as never } : {}),
      ...(mergedMetadata ? { metadata: mergedMetadata as never } : {}),
    };
    if (Object.keys(updatePatch).length === 0) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'coupon_update 执行计划不包含任何可写入的合法字段，已拒绝空更新');
    }
    const result = await this.deps.coupons.update({
      adminId: input.adminId,
      batchId,
      patch: updatePatch,
      requestId: input.requestId,
      traceId: input.traceId,
    });
    const resultRecord = isRecord(result) ? result : {};
    const previewImages = isRecord(resultRecord.contentPreview) && Array.isArray(resultRecord.contentPreview.imageUrls)
      ? resultRecord.contentPreview.imageUrls
      : isRecord(resultRecord.metadata) && Array.isArray(resultRecord.metadata.imageUrls)
        ? resultRecord.metadata.imageUrls
        : [];
    const enriched = {
      ...resultRecord,
      id: existingBatch?.id ?? batchId,
      ...(existingBatch?.sequenceId !== undefined ? { sequenceId: String(existingBatch.sequenceId) } : {}),
      imageCount: previewImages.length,
    };
    return { resultSummary: '卡券批次已更新', outputSummary: `卡券批次“${existingBatch?.label ?? batchId}”更新完成并已落库校验（图片数：${previewImages.length}）`, data: enriched };
  }

  private async resolveProductId(input: WorkspaceCommandInput, explicit?: string): Promise<string> {
    const extractedTitle = extractProductTitle(input.instruction);
    const productRef = explicit ?? extractedTitle ?? extractProductId(input.instruction) ?? extractId(input.instruction) ?? extractExternalProductRef(input.instruction);
    if (!productRef) throw new ServiceError(422, 'VALIDATION_FAILED', '商品 ID 或外部商品编号不能为空');
    if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(productRef)) {
      await this.deps.products.get(input.adminId, productRef);
      return productRef;
    }
    const productService = this.deps.products as ProductService & { list?: ProductService['list'] };
    if (typeof productService.list !== 'function') {
      await this.deps.products.get(input.adminId, productRef);
      return productRef;
    }
    const listed = await productService.list(input.adminId, { accountId: input.accountId, keyword: productRef, page: 1, pageSize: 20 });
    const normalizedRef = productRef.trim().toLocaleLowerCase();
    const normalizedCatalogRef = normalizeProductCatalogSearchText(productRef);
    const matched = listed.items.find((product) => product.title.trim().toLocaleLowerCase() === normalizedRef)
      ?? listed.items.find((product) => normalizeProductCatalogSearchText(product.title) === normalizedCatalogRef)
      ?? listed.items.find((product) => product.id === productRef || product.externalProductRef === productRef)
      ?? (extractedTitle === productRef && listed.items.length === 1 ? listed.items[0] : undefined);
    if (!matched) throw new ServiceError(404, 'NOT_FOUND', `未找到商品 ${productRef}`);
    return matched.id;
  }

  private async searchProducts(input: WorkspaceCommandInput, query: string): Promise<Awaited<ReturnType<ProductService['list']>>> {
    const productService = this.deps.products as ProductService & { list?: ProductService['list'] };
    if (typeof productService.list !== 'function') throw new ServiceError(501, 'WORKSPACE_PRODUCT_SEARCH_UNAVAILABLE', '商品搜索能力未接入');
    const direct = await productService.list(input.adminId, { accountId: input.accountId, keyword: query, page: 1, pageSize: 20, sortBy: 'updatedAt', sortOrder: 'desc' });
    if (direct.items.length > 0 || direct.total > 0) return direct;
    const catalog = await productService.list(input.adminId, { accountId: input.accountId, page: 1, pageSize: 100, sortBy: 'updatedAt', sortOrder: 'desc' });
    const normalizedQuery = normalizeProductCatalogSearchText(query);
    const items = catalog.items.filter((product) => [product.title, product.externalProductRef ?? '', product.description ?? ''].some((value) => normalizeProductCatalogSearchText(value).includes(normalizedQuery)));
    return { ...catalog, items, total: items.length, totalPages: Math.max(1, Math.ceil(items.length / Math.max(1, catalog.pageSize))) };
  }

  private async currentProductVersion(adminId: string, productId: string): Promise<number> {
    return (await this.deps.products.get(adminId, productId)).configVersion;
  }

  private async currentProductAutomationVersion(adminId: string, productId: string): Promise<number> {
    return (await this.deps.productAutomation.get(adminId, productId)).configVersion;
  }

  private async loadAutomationCouponBatches(adminId: string, config: ProductAutomationConfig): Promise<Array<{ id: string; sequenceId?: string; label?: string; purpose?: string; status?: string; availableCount?: number }>> {
    const ids = [...new Set([
      ...(config.paidAutoDelivery?.couponBatchIds ?? []),
      ...(config.reviewGift?.couponBatchIds ?? []),
    ])];
    const batches = await Promise.all(ids.map(async (id) => {
      const batch = await this.deps.store.getCouponBatch(adminId, id);
      return batch ? { id: batch.id, sequenceId: batch.sequenceId, label: batch.label, purpose: batch.purpose, status: batch.status, availableCount: batch.availableCount } : { id };
    }));
    return batches;
  }

  private async accountsResult(input: WorkspaceCommandInput): Promise<WorkspaceCommandResult> {
    const result = await this.deps.accounts.list(input.adminId, { page: 1, pageSize: 100 });
    const items = result.items.map((item) => ({ id: item.id, displayName: item.displayName, sellerRef: item.sellerRef, platform: item.platform, status: item.status, updatedAt: item.updatedAt }));
    let health: DashboardSnapshot['health'] | undefined;
    try { health = (await this.deps.dashboard.getSnapshot(input.adminId, new Date(), { accountId: input.accountId })).health; } catch { /* account listing remains available when the dashboard projection is unavailable */ }
    return { kind: 'agent_activity', title: '账号与健康度', summary: `已读取 ${items.length} 个账号`, content: items.length ? items.map((item) => `${item.displayName ?? item.sellerRef} · ${item.platform} · ${item.status}`).join('\n') : '当前管理员暂无账号。', data: { items, currentAccountId: input.accountId, health, redacted: true } };
  }

  private async dashboardResult(input: WorkspaceCommandInput): Promise<WorkspaceCommandResult> {
    const snapshot = await this.deps.dashboard.getSnapshot(input.adminId, new Date(), { accountId: input.accountId, range: parseRange(input.instruction) });
    return { kind: 'agent_activity', title: '运营分析', summary: '已生成真实经营分析', content: formatDashboard(snapshot), data: { snapshot, recommendations: recommendations(snapshot) } };
  }

  private async orderDeliveryPreview(input: WorkspaceCommandInput, orderNo: string): Promise<WorkspaceCommandResult> {
    if (!this.deps.orderDelivery) {
      const order = await this.deps.orders.get({ adminId: input.adminId, orderNo, accountId: input.accountId });
      const checks: Array<{ code: string; status: 'pass' | 'blocked'; message: string }> = [];
      checks.push(order.paymentStatus === 'paid' ? { code: 'PAYMENT_PAID', status: 'pass', message: '订单已支付' } : { code: 'PAYMENT_NOT_PAID', status: 'blocked', message: '订单尚未支付' });
      checks.push(['requested', 'refunding', 'refunded'].includes(order.afterSalesStatus) ? { code: 'AFTER_SALES_BLOCKED', status: 'blocked', message: '订单处于售后/退款流程' } : { code: 'AFTER_SALES_CLEAR', status: 'pass', message: '订单无进行中的售后阻断' });
      const ready = checks.every((check) => check.status === 'pass');
      const preview = { orderNo: order.orderNo, accountId: order.accountId, deliveryType: order.deliveryType as OrderDeliveryType, state: ready ? 'ready' : 'blocked', checks, couponBatchIds: [], redacted: true };
      return { kind: 'orders', title: '订单交付预览', summary: ready ? `订单 ${order.orderNo} 可以进入交付确认` : `订单 ${order.orderNo} 暂不能交付`, content: ready ? `订单 ${order.orderNo} 已通过基础检查，可继续发货确认。` : `订单 ${order.orderNo} 暂不能发货：${checks.filter((check) => check.status === 'blocked').map((check) => check.message).join('；')}`, data: { preview } };
    }
    const preview = await this.deps.orderDelivery.preview({ adminId: input.adminId, accountId: input.accountId, orderNo });
    return { kind: 'orders', title: '订单交付预览', summary: preview.state === 'ready' ? `订单 ${preview.orderNo} 可以进入交付确认` : `订单 ${preview.orderNo} 暂不能交付`, content: preview.state === 'ready' ? `订单 ${preview.orderNo} 已通过支付、售后、商品与交付配置检查，可继续发货确认。` : `订单 ${preview.orderNo} 暂不能发货：${preview.checks.filter((check) => check.status === 'blocked').map((check) => check.message).join('；')}`, data: { preview } };
  }

  private async executePlatformRead(args: Record<string, unknown>, input: WorkspaceCommandInput): Promise<WorkspaceModelToolResult> {
    if (!(await this.deps.store.hasAccountScope(input.adminId, input.accountId))) {
      throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    }
    const resource = typeof args.resource === 'string' ? args.resource.trim() : '';
    const action = typeof args.action === 'string' ? args.action.trim() : '';
    const section = typeof args.section === 'string' ? args.section.trim() : '';
    const page = toOptionalInt(args.page) ?? 1;
    const pageSize = Math.min(100, Math.max(1, toOptionalInt(args.pageSize) ?? 20));
    const limit = Math.min(200, Math.max(1, toOptionalInt(args.limit) ?? 50));

    if (resource === 'accounts') {
      if (action === 'verify') {
        if (!this.deps.verifyAccount) throw new ServiceError(501, 'ACCOUNT_VERIFY_UNAVAILABLE', '账号连接验证能力未接入');
        const verification = await this.deps.verifyAccount({ adminId: input.adminId, accountId: input.accountId, requestId: input.requestId, traceId: input.traceId });
        const status = verification.success ? '连接正常' : verification.accountInvalid ? '账号已失效，需要重新授权' : '连接检查失败';
        return { kind: 'read', title: '账号连接检查', summary: status, content: `${status}${verification.errorCode ? `（${verification.errorCode}）` : ''}`, data: { accountId: input.accountId, ...verification } };
      }
      const res = await this.accountsResult(input);
      return { kind: 'read', title: res.title, summary: res.summary, content: res.content, data: res.data };
    }

    if (resource === 'products') {
      const productIds = Array.isArray(args.productIds)
        ? [...new Set(args.productIds.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))]
        : [];
      if (section === 'automation' && productIds.length > 0) {
        const loaded = await Promise.all(productIds.map(async (id) => {
          const config = await this.deps.productAutomation.get(input.adminId, id);
          if (config.product.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
          const couponBatches = await this.loadAutomationCouponBatches(input.adminId, config.config);
          return {
            productId: config.productId,
            configVersion: config.configVersion,
            product: { id: config.product.id, title: config.product.title },
            config: config.config,
            couponBatches: couponBatches.map((b: Record<string, unknown>) => ({ id: b.id, sequenceId: b.sequenceId, label: b.label, purpose: b.purpose, status: b.status })),
          };
        }));
        return {
          kind: 'read',
          title: '批量商品自动化规则',
          summary: `已读取 ${loaded.length} 个商品的自动化规则`,
          content: loaded.map((item, idx) => `${idx + 1}. ${item.product.title}（v${item.configVersion}）：自动发货=${item.config.paidAutoDelivery.enabled ? '开' : '关'}（卡券=${item.config.paidAutoDelivery.couponBatchIds.join(',') || '无'}），改价=${item.config.unpaidAutoReprice.enabled ? '开' : '关'}，赠品=${item.config.reviewGift.enabled ? '开' : '关'}，求评=${item.config.reviewReminder.enabled ? '开' : '关'}`).join('\n'),
          data: { total: loaded.length, items: loaded },
        };
      }
      if (section === 'knowledge_base' && productIds.length > 0) {
        const loaded = await Promise.all(productIds.map(async (id) => {
          const product = await this.deps.products.get(input.adminId, id);
          if (product.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
          const kb = product.knowledgeBase?.trim() ?? '';
          return { productId: product.id, title: product.title, configVersion: product.configVersion, hasKnowledgeBase: kb.length > 0, knowledgeBase: kb };
        }));
        return {
          kind: 'read',
          title: '批量商品知识库',
          summary: `已读取 ${loaded.length} 个商品的知识库`,
          content: loaded.map((item, idx) => `${idx + 1}. ${item.title}：${item.hasKnowledgeBase ? `已配置（${item.knowledgeBase.length} 字）` : '未配置'}`).join('\n'),
          data: { total: loaded.length, items: loaded },
        };
      }
      if (section === 'detail' && productIds.length > 0) {
        const loaded = await Promise.all(productIds.map(async (id) => {
          const product = await this.deps.products.get(input.adminId, id);
          if (product.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
          return compactProductSummary(product);
        }));
        return {
          kind: 'read',
          title: '批量商品详情',
          summary: `已读取 ${loaded.length} 个商品详情`,
          content: loaded.map((item, idx) => `${idx + 1}. ${String(item.title)} · ${String(item.status)} · ${formatMoney(typeof item.priceMinor === 'number' ? item.priceMinor : undefined)}`).join('\n'),
          data: { total: loaded.length, items: loaded },
        };
      }
      const productId = typeof args.productId === 'string' ? args.productId.trim() : '';
      if (productId) {
        if (section === 'automation') {
          const config = await this.deps.productAutomation.get(input.adminId, productId);
          if (config.product.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
          const couponBatches = await this.loadAutomationCouponBatches(input.adminId, config.config);
          return {
            kind: 'read',
            title: '商品自动化规则',
            summary: `已读取商品自动化规则（v${config.configVersion}）`,
            content: formatAutomationPersistedResult({ product: { id: config.product.id, title: config.product.title }, configVersion: config.configVersion, config: config.config, couponBatches, persisted: true }),
            data: {
              id: config.id,
              productId: config.productId,
              accountId: config.accountId,
              configVersion: config.configVersion,
              product: { id: config.product.id, title: config.product.title },
              config: config.config,
              couponBatches,
            },
          };
        }
        if (section === 'knowledge_base') {
          const product = await this.deps.products.get(input.adminId, productId);
          if (product.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
          return { kind: 'read', title: '商品知识库', summary: `已读取商品知识库（${product.title}）`, content: product.knowledgeBase?.trim() || '该商品尚未配置知识库。', data: { productId, title: product.title, configVersion: product.configVersion, knowledgeBase: product.knowledgeBase ?? '' } };
        }
        const product = await this.deps.products.get(input.adminId, productId);
        if (product.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
        return { kind: 'read', title: '商品详情', summary: `已读取商品 ${product.id}`, content: `商品 ${product.title} · 状态 ${product.status} · 价格 ${formatMoney(product.priceMinor)} · 配置版本 v${product.configVersion}`, data: { product: safeProduct(product) } };
      }
      const keyword = typeof args.keyword === 'string' && args.keyword.trim() ? args.keyword.trim() : undefined;
      const status = normalizeProductStatus(typeof args.status === 'string' ? args.status : undefined);
      const result = await this.deps.products.list(input.adminId, { accountId: input.accountId, keyword, status, page, pageSize, sortBy: 'updatedAt', sortOrder: 'desc' });
      const res = productListResult(result.items, result.total);
      return { kind: 'read', title: res.title, summary: res.summary, content: res.content, data: { ...res.data, page, pageSize } };
    }

    if (resource === 'coupons') {
      const batchId = typeof args.batchId === 'string' ? args.batchId.trim() : '';
      const couponMetaFlags = (item: { purpose: string; totalCount: number; assets?: Array<{ status: string }>; metadata?: { textContent?: string; description?: string; dataContent?: string; apiConfig?: { url?: string }; imageUrls?: string[] } }) => {
        const imageCount = (item.assets?.filter((a) => a.status === 'active').length ?? 0) || (item.metadata?.imageUrls?.length ?? 0);
        const textContentLength = typeof item.metadata?.textContent === 'string' ? item.metadata.textContent.trim().length : 0;
        const hasTextContent = textContentLength > 0;
        const hasDataContent = Boolean(item.metadata?.dataContent?.trim()) || item.totalCount > 0;
        const apiConfigured = Boolean(item.metadata?.apiConfig?.url?.trim());
        const configured = item.purpose === 'text'
          ? hasTextContent
          : item.purpose === 'data'
            ? hasDataContent
            : item.purpose === 'api'
              ? apiConfigured
              : imageCount > 0;
        return { imageCount, hasTextContent, textContentLength, hasDataContent, apiConfigured, configured, hasDescription: Boolean(item.metadata?.description) };
      };
      if (batchId) {
        const batch = await this.deps.store.getCouponBatch(input.adminId, batchId);
        if (!batch) throw new ServiceError(404, 'NOT_FOUND', `未找到卡券批次 ${batchId}`);
        if (batch.accountId !== input.accountId) throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
        const flags = couponMetaFlags(batch);
        const contentState = batch.purpose === 'text'
          ? (flags.hasTextContent ? `正文已配置（${flags.textContentLength} 字，已脱敏）` : '正文未配置')
          : batch.purpose === 'api'
            ? (flags.apiConfigured ? 'API 已配置（已脱敏）' : 'API 未配置')
            : batch.purpose === 'image'
              ? `图片 ${flags.imageCount} 张`
              : `可用 ${batch.availableCount ?? '—'}/${batch.totalCount}`;
        return { kind: 'read', title: '卡券批次详情', summary: `已读取卡券批次 ${batch.label ?? batch.id}`, content: `卡券 ${batch.label ?? batch.id}（编号 ${batch.sequenceId ?? batch.id}）· 类型 ${batch.purpose} · 状态 ${batch.status} · ${contentState} · 图片 ${flags.imageCount} 张 · 可用 ${batch.availableCount ?? '—'}/${batch.totalCount}`, data: { batch: { id: batch.id, batchId: String(batch.sequenceId ?? batch.id), sequenceId: batch.sequenceId, label: batch.label, purpose: batch.purpose, status: batch.status, ...flags, totalCount: batch.totalCount, availableCount: batch.availableCount, reservedCount: batch.reservedCount, consumedCount: batch.consumedCount, bindings: batch.bindings ?? [], updatedAt: batch.updatedAt }, redacted: true } };
      }
      const result = await this.deps.store.listCouponBatches(input.adminId, { accountId: input.accountId, page, pageSize, sortBy: 'createdAt', sortOrder: 'desc' });
      const rows = result.items.map((item) => {
        const flags = couponMetaFlags(item);
        return { id: item.id, batchId: String(item.sequenceId ?? item.id), sequenceId: item.sequenceId, label: item.label ?? item.sequenceId ?? item.id, purpose: item.purpose, status: item.status, ...flags, totalCount: item.totalCount, availableCount: item.availableCount, reservedCount: item.reservedCount, consumedCount: item.consumedCount, bindingCount: item.bindings?.length ?? 0, productIds: item.bindings?.map((b) => b.productId) ?? [], updatedAt: item.updatedAt };
      });
      return { kind: 'read', title: '卡券批次列表', summary: `已读取 ${result.total} 个卡券批次`, content: rows.length ? rows.map((r, i) => `${i + 1}. ${r.label}（${r.batchId}）· ${r.purpose} · ${r.status} · ${r.configured ? '内容已配置' : '内容未配置'} · 绑定商品 ${r.bindingCount}`).join('\n') : '当前账号暂无卡券批次。', data: { total: result.total, page, pageSize, items: rows, redacted: true } };
    }

    if (resource === 'orders') {
      const orderNo = typeof args.orderNo === 'string' ? args.orderNo.trim() : '';
      if (orderNo) {
        if (section === 'delivery_preview') {
          const preview = await this.orderDeliveryPreview(input, orderNo);
          return { kind: 'read', title: preview.title, summary: preview.summary, content: preview.content, data: preview.data };
        }
        const order = await this.deps.orders.get({ adminId: input.adminId, orderNo, accountId: input.accountId });
        return { kind: 'read', title: '订单详情', summary: `已读取订单 ${order.orderNo}`, content: `订单 ${order.orderNo} · ${order.itemTitle} · 支付 ${order.paymentStatus} · 交付 ${order.deliveryStatus} · 售后 ${order.afterSalesStatus}`, data: { order, redacted: true } };
      }
      const result = await this.deps.orders.list(input.adminId, {
        accountId: input.accountId,
        paymentStatus: normalizePaymentStatus(typeof args.paymentStatus === 'string' ? args.paymentStatus : undefined),
        orderStatus: normalizeOrderStatus(typeof args.orderStatus === 'string' ? args.orderStatus : undefined),
        deliveryStatus: normalizeDeliveryStatus(typeof args.deliveryStatus === 'string' ? args.deliveryStatus : undefined),
        afterSalesStatus: normalizeAfterSalesStatus(typeof args.afterSalesStatus === 'string' ? args.afterSalesStatus : undefined),
        page,
        pageSize,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });
      const res = orderListResult(result.items, result.total);
      return { kind: 'read', title: res.title, summary: res.summary, content: res.content, data: { ...res.data, page, pageSize } };
    }

    if (resource === 'messages') {
      const conversationId = typeof args.conversationId === 'string' ? args.conversationId.trim() : '';
      if (conversationId) {
        const conversation = await this.deps.store.getConversation(input.adminId, conversationId);
        if (!conversation || conversation.accountId !== input.accountId) throw new ServiceError(404, 'NOT_FOUND', 'conversation not found');
        const messagesResult = await this.deps.store.listMessages(input.adminId, conversationId, { limit });
        const items = messagesResult.items.map((m) => ({ id: m.id, direction: m.direction, senderRole: m.senderRole, bodyType: m.bodyType, bodyText: m.bodyText?.slice(0, 300), createdAt: m.createdAt }));
        return { kind: 'read', title: '买家会话消息', summary: `已读取会话 ${conversationId} 的 ${items.length} 条消息`, content: items.length ? items.map((m) => `[${m.senderRole}] ${m.bodyText ?? `[${m.bodyType}]`}`).join('\n') : '该会话暂无消息。', data: { conversationId, total: items.length, items, redacted: true } };
      }
      const listed = await this.deps.store.listConversations(input.adminId, { accountId: input.accountId, limit });
      const filtered = args.unreadOnly === true ? listed.items.filter((c) => c.unreadCount > 0) : listed.items;
      const rows = filtered.map((c) => ({ conversationId: c.id, unreadCount: c.unreadCount, lastMessageAt: c.lastMessageAt, updatedAt: c.updatedAt }));
      return { kind: 'read', title: '买家会话列表', summary: `已读取 ${rows.length} 个买家会话`, content: rows.length ? rows.map((r, i) => `${i + 1}. 会话 ${r.conversationId} · 未读 ${r.unreadCount} · 最近更新 ${r.updatedAt}`).join('\n') : '当前账号暂无匹配会话。', data: { total: rows.length, items: rows, redacted: true } };
    }

    if (resource === 'agent_activity') {
      const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
      if (runId) {
        const detail = await this.deps.autoReplyActivity.detail({ adminId: input.adminId, runId });
        return { kind: 'read', title: 'Agent 运行详情', summary: `已读取 Agent Run ${runId}`, content: formatAgentDetail(detail), data: { run: { id: detail.run.id, status: detail.run.status, stage: detail.run.stage, decision: detail.run.decision, failureCode: detail.run.failureCode }, events: (detail.events ?? []).map((e) => ({ eventType: e.eventType, occurredAt: e.occurredAt })) } };
      }
      if (action === 'list') {
        const result = await this.deps.autoReplyActivity.list({ adminId: input.adminId, query: { accountId: input.accountId, page, pageSize } });
        return { kind: 'read', title: 'Agent 运行列表', summary: `已读取 ${result.items.length} 条 Agent Run`, content: result.items.length ? result.items.map((item) => `${item.id} · ${item.status} · ${item.stage ?? '阶段未知'} · ${item.decision ?? '决策未知'}`).join('\n') : '暂无 Agent Run。', data: result };
      }
      const summary = await this.deps.autoReplyActivity.summary({ adminId: input.adminId, accountId: input.accountId });
      return { kind: 'read', title: 'Agent 运营摘要', summary: `已读取 Agent 运营摘要（${summary.inboundCount} 条入站）`, content: `过去 24 小时收到 ${summary.inboundCount} 条消息，完成率 ${(summary.completionRate <= 1 ? summary.completionRate * 100 : summary.completionRate).toFixed(1)}%，转人工 ${summary.handoffCount} 条，失败 ${summary.failedCount} 条，P95 ${Math.round(summary.p95DurationMs)}ms。`, data: { ...summary } };
    }

    if (resource === 'agent_settings') {
      const settings = await this.deps.autoReplyAgentSettings.get(input.adminId, input.accountId);
      const safe = { ...settings, systemPrompt: undefined, userPromptTemplate: undefined };
      return { kind: 'read', title: 'Agent 配置', summary: `已读取 Agent 配置 v${settings.configVersion}`, content: `自动回复 Agent 当前${settings.enabled ? '已启用' : '已停用'}，配置版本 v${settings.configVersion}，发送模式 ${settings.sendMode}，循环上限 ${settings.maxLoops}，工具调用上限 ${settings.maxToolCalls}，总超时 ${settings.totalTimeoutSeconds}s。`, data: safe };
    }

    if (resource === 'model_settings') {
      const configs = await this.deps.openaiSettings.list({ adminId: input.adminId, accountId: input.accountId });
      if (action === 'test_models') {
        const configId = (typeof args.configId === 'string' && args.configId.trim()) || configs.find((c) => c.role === 'primary')?.id;
        const models = await this.deps.openaiSettings.listModels({ adminId: input.adminId, accountId: input.accountId, configId });
        return { kind: 'read', title: '模型连通性', summary: `模型连接成功，返回 ${models.length} 个模型`, content: `模型 Provider 连接成功，当前可用模型 ${models.length} 个。${models.slice(0, 12).map((m) => `\n- ${m.id}`).join('')}`, data: { configId, modelCount: models.length, models: models.slice(0, 50) } };
      }
      return { kind: 'read', title: '模型配置', summary: `已读取 ${configs.length} 个模型配置`, content: configs.length ? configs.map((item) => `${item.role === 'primary' ? '主' : '备'}配置：${item.provider} / ${item.model} / ${item.baseUrl} / API Key ${item.apiKeyHint ?? '已配置'}`).join('\n') : '当前账号尚未配置 OpenAI-compatible 模型。', data: { items: configs } };
    }

    throw new ServiceError(422, 'VALIDATION_FAILED', `unsupported workspace_platform_read resource: ${resource}`);
  }

  private plan(action: string, title: string, summary: string, expiresAt: string, manifest: Record<string, unknown>, executionPlan: Record<string, unknown> = manifest): NativeWorkspaceWritePlan {
    return { kind: action as NativeWorkspaceWritePlan['kind'], action: action as NativeWorkspaceWritePlan['action'], policyRef: `workspace.${action}.confirm`, title, summary, content: `已生成${title}。\n${summary}\n确认后将调用现有领域服务并写入审计。`, expiresAt, manifest: { ...manifest, action, displayTitle: title, displaySummary: summary, requiresLocalExecution: true, redacted: true }, executionPlan: { ...executionPlan, action } };
  }
}

export function detectCommand(instruction: string): CommandKind | undefined {
  const value = instruction.toLowerCase();
  if (/(经营|运营分析|仪表盘|销售趋势|风险待办|订单趋势|异常|待处理|需要处理)/i.test(value)) return 'dashboard';
  if (/(商品|货架|库存|知识库|自动化规则|发货规则|改价|赠品|评价)/i.test(value) || /(?:搜索|查找|匹配).*(?:商品|产品)/i.test(value)) return 'products';
  if (/(卡券|卡密|优惠券|券批次)/i.test(value)) return 'coupons';
  if (/(订单|买家|付款|支付|发货|交付)/i.test(value)) return 'orders';
  if (/(agent|自动回复|智能客服|运行动态|工作流程|转人工)/i.test(value)) return /(配置|设置|修改|更新|启用|禁用|关闭)/i.test(value) ? 'agent_settings' : 'agent_activity';
  if (/(模型|provider|openai|兼容|base url|api key)/i.test(value)) return 'model_settings';
  if (/(账号|账户|店铺|登录态|连接状态)/i.test(value)) return 'accounts';
  return undefined;
}

function shouldDelegateNativeRead(instruction: string): boolean {
  const normalized = instruction.replace(/\s+/g, ' ').trim();
  if (requiresWorkspaceWrite(normalized) || !detectNativeWorkspaceRead(normalized)) return false;
  return /(当前账号|本账号|这个账号|最近|今天)/i.test(normalized);
}

function parseFields(input: string): Record<string, string> {
  const output: Record<string, string> = {};
  for (const part of input.split(/[;；\n]+/).map((item) => item.trim()).filter(Boolean)) {
    const match = part.match(/^(?:字段)?([\w\u4e00-\u9fa5-]+)\s*[:=：]\s*([\s\S]+)$/);
    if (match) output[normalizeField(match[1])] = match[2].trim();
  }
  return output;
}

function normalizeField(value: string): string {
  const key = value.toLowerCase();
  const map: Record<string, string> = { 商品: 'productId', 商品id: 'productId', product: 'productId', productid: 'productId', 批次: 'batchId', 卡券批次: 'batchId', batch: 'batchId', batchid: 'batchId', 知识库: 'knowledgeBase', 内容: 'content', 配置: 'config', 规则: 'config', 自动化: 'automation', 名称: 'label', 类型: 'purpose', 状态: 'status', 标题: 'title', 描述: 'description', 分类: 'categoryCode', 默认回复: 'defaultReplyTemplate', 价格: 'priceMinor', 页大小: 'pageSize', pagesize: 'pageSize', 最大页数: 'maxPages', maxpages: 'maxPages', provider: 'provider', 厂商: 'provider', 模型: 'model', baseurl: 'baseUrl', 'base url': 'baseUrl', 角色: 'role', wireapi: 'wireApi', api_key: 'apiKey', apikey: 'apiKey', 密钥: 'apiKey', 配置id: 'configId', configid: 'configId', 版本: 'expectedVersion', expectedversion: 'expectedVersion', 超时: 'timeoutMs', runid: 'runId', 'run id': 'runId', 订单号: 'orderNo', orderno: 'orderNo', 'order no': 'orderNo' };
  return map[key] ?? value;
}

function extractId(input: string): string | undefined { return input.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0] ?? input.match(/(?:\bID\b|编号)\s*[:：]?\s*([A-Za-z0-9_-]{4,})/i)?.[1]; }
function extractProductId(input: string): string | undefined { return input.match(/商品(?:ID|id)?\s*[:：]?\s*([A-Za-z0-9_-]{4,})/)?.[1]; }
function extractExternalProductRef(input: string): string | undefined { return input.match(/\b\d{6,20}\b/)?.[0]; }
function extractOrderNo(input: string): string | undefined { return input.match(/(?:订单号|order(?:\s*no)?)\s*[:：]?\s*([A-Za-z0-9_-]{4,})/i)?.[1] ?? input.match(/\b(XY|ORD|ORDER)[A-Za-z0-9_-]{3,}\b/i)?.[0]; }
function extractProductTitle(input: string): string | undefined {
  const named = input.match(/(?:商品名称|商品标题|标题)\s*[:：=]\s*[“"']?([^“”"'\n;；]+?)[”"']?(?=\s*(?:这个商品|的自动化|自动化规则|[;；]|$))/i)?.[1];
  const contextual = input.match(/(?:^|[\s,，])(?:帮我|请|麻烦|我要)?\s*(?:启动|开始|打开|开启|取消|关闭|停用|禁用|更新|修改|配置|设置|启用|查看|查询|搜索|查找)?\s*([^\n]+?)\s*这个商品(?:的)?\s*(?:自动发货|自动化规则|自动化|规则)/i)?.[1];
  const value = (named ?? contextual)?.replace(/^[“"']|[”"']$/g, '').replace(/^(?:商品名称|商品标题|标题)\s*[:：=]\s*/i, '').replace(/[，,；;:：]+$/g, '').trim();
  return value || undefined;
}
function extractKeyword(input: string, prefixes: string[]): string | undefined { const stripped = prefixes.reduce((value, prefix) => value.replace(new RegExp(prefix, 'i'), ''), input).replace(/(?:关键词|关键字|keyword)\s*[:：]?\s*/i, '').trim(); return stripped && !/^(商品|订单|列表|查询|查看|列出|搜索|查找|匹配|状态|详情)$/i.test(stripped) ? stripped : undefined; }
function extractStatus(input: string): string | undefined { return input.match(/(?:状态|status)\s*[:：]?\s*([\w-]+)/i)?.[1]; }
function extractStatusToken(input: string, tokens: string[]): string | undefined { return tokens.find((token) => input.includes(token)); }
function normalizeProductStatus(value?: string): ProductRecord['status'] | undefined { return value && ['draft', 'ready', 'publishing', 'published', 'failed', 'archived'].includes(value) ? value as ProductRecord['status'] : undefined; }
function normalizePaymentStatus(value?: string): 'unpaid' | 'paid' | 'closed' | 'unknown' | undefined { if (!value) return undefined; if (/待付款|未付款|unpaid/i.test(value)) return 'unpaid'; if (/已付款|已支付|paid/i.test(value)) return 'paid'; if (/关闭|closed/i.test(value)) return 'closed'; if (/未知|unknown/i.test(value)) return 'unknown'; return undefined; }
function normalizeOrderStatus(value?: string): OrderRecord['orderStatus'] | undefined { return value && ['open', 'cancelling', 'cancelled', 'completed', 'closed', 'failed'].includes(value) ? value as OrderRecord['orderStatus'] : undefined; }
function normalizeDeliveryStatus(value?: string): OrderRecord['deliveryStatus'] | undefined { if (!value) return undefined; if (/待发货|pending/i.test(value)) return 'pending'; if (/待收货|已发货|delivered/i.test(value)) return 'delivered'; if (/失败|failed/i.test(value)) return 'failed'; if (/取消|cancelled/i.test(value)) return 'cancelled'; return undefined; }
function normalizeDeliveryType(value?: string): OrderDeliveryType | undefined {
  if (!value) return undefined;
  if (/免物流|no_logistics/i.test(value)) return 'no_logistics';
  if (/只发卡券|coupon_only/i.test(value)) return 'coupon_only';
  if (/混合|mixed/i.test(value)) return 'mixed';
  if (/人工|manual/i.test(value)) return 'manual';
  return undefined;
}
function normalizeAfterSalesStatus(value?: string): OrderRecord['afterSalesStatus'] | undefined { if (!value) return undefined; if (/退款中|refunding/i.test(value)) return 'refunding'; if (/已退款|refunded/i.test(value)) return 'refunded'; if (/申请|requested|售后/i.test(value)) return 'requested'; if (/关闭|closed/i.test(value)) return 'closed'; return value === 'none' ? 'none' : undefined; }
function safeProduct(product: ProductRecord): Record<string, unknown> { return { ...product }; }
function compactProductSummary(product: ProductRecord): Record<string, unknown> {
  return {
    id: product.id,
    externalProductRef: product.externalProductRef,
    title: product.title,
    status: product.status,
    priceMinor: product.priceMinor,
    skuCount: product.skuCount,
    couponBindingCount: product.couponBatches?.length ?? 0,
    hasKnowledgeBase: Boolean(product.knowledgeBase?.trim()),
    configVersion: product.configVersion,
    autoReplyEnabled: product.autoReplyEnabled,
    updatedAt: product.updatedAt,
  };
}
function productListResult(items: ProductRecord[], total: number): WorkspaceCommandResult { const rows = items.map((item) => compactProductSummary(item)); return { kind: 'products', title: '商品查询', summary: `已读取 ${total} 个商品`, content: rows.length ? [`当前账号共有 ${total} 个商品：`, ...rows.map((item, index) => `${index + 1}. ${String(item.title)} · ${String(item.status)} · ${formatMoney(typeof item.priceMinor === 'number' ? item.priceMinor : undefined)}`)].join('\n') : '当前账号暂无匹配商品。', data: { total, items: rows } }; }
function orderListResult(items: OrderRecord[], total: number): WorkspaceCommandResult { const rows = items.map((item) => ({ orderNo: item.orderNo, itemTitle: item.itemTitle, amountMinor: item.amountMinor, paymentStatus: item.paymentStatus, orderStatus: item.orderStatus, deliveryStatus: item.deliveryStatus, afterSalesStatus: item.afterSalesStatus, createdAt: item.createdAt, updatedAt: item.updatedAt, redacted: true })); return { kind: 'orders', title: '订单查询', summary: `已读取 ${total} 个订单`, content: rows.length ? [`当前账号共有 ${total} 个订单：`, ...rows.map((item, index) => `${index + 1}. ${item.orderNo} · ${item.itemTitle} · 支付 ${item.paymentStatus} · 交付 ${item.deliveryStatus} · 售后 ${item.afterSalesStatus}`)].join('\n') : '当前账号暂无匹配订单。', data: { total, items: rows } }; }
function formatAutomationPersistedResult(result: { product: { id: string; externalProductRef?: string; title: string }; configVersion: number; config: ProductAutomationConfig; couponBatches: Array<{ id: string; sequenceId?: string; label?: string; purpose?: string; status?: string; availableCount?: number }>; persisted: boolean; persistenceVerifiedAt?: string }): string {
  const config = result.config;
  const paid = config.paidAutoDelivery ?? { enabled: false, couponBatchIds: [], autoConfirm: true, maxAttempts: 3, retryBackoffSeconds: 30 };
  const reprice = config.unpaidAutoReprice ?? { enabled: false, mode: 'fixed' as const, targetPriceMinor: 0, maxAttempts: 3, retryBackoffSeconds: 30 };
  const gift = config.reviewGift ?? { enabled: false, couponBatchIds: [], maxAttempts: 3, retryBackoffSeconds: 30 };
  const reminder = config.reviewReminder ?? { enabled: false, firstDelayMinutes: 72 * 60, repeatIntervalMinutes: 24 * 60, maxReminders: 1, message: '如果使用满意，欢迎给个好评，谢谢支持～' };
  const couponLabel = (ids: string[]) => ids.length
    ? ids.map((id) => {
      const batch = result.couponBatches.find((item) => item.id === id || item.sequenceId === id);
      return batch ? `${batch.label ?? batch.sequenceId ?? batch.id}${batch.sequenceId ? `（${batch.sequenceId}）` : ''}` : id;
    }).join('、')
    : '未绑定';
  const enabled = (value: boolean) => value ? '开启' : '关闭';
  return [
    `商品自动化规则已落库（v${result.configVersion}）`,
    `商品：${result.product.title}`,
    `商品 ID：${result.product.id}${result.product.externalProductRef ? ` · 外部编号：${result.product.externalProductRef}` : ''}`,
    `持久化校验：${result.persisted ? '已重新读取保存记录' : '已提交'}${result.persistenceVerifiedAt ? ` · ${result.persistenceVerifiedAt}` : ''}`,
    '',
    '规则明细：',
    `- 自动发货：${enabled(paid.enabled)}；自动确认：${paid.autoConfirm ? '是' : '否'}；卡券：${couponLabel(paid.couponBatchIds)}；最大重试：${paid.maxAttempts} 次；退避：${paid.retryBackoffSeconds} 秒`,
    `- 未付款改价：${enabled(reprice.enabled)}；模式：${reprice.mode}；目标价：${formatMoney(reprice.targetPriceMinor)}；最大重试：${reprice.maxAttempts} 次；退避：${reprice.retryBackoffSeconds} 秒`,
    `- 评价赠品：${enabled(gift.enabled)}；卡券：${couponLabel(gift.couponBatchIds)}；最大重试：${gift.maxAttempts} 次；退避：${gift.retryBackoffSeconds} 秒`,
    `- 求评价提醒：${enabled(reminder.enabled)}；首次延迟：${reminder.firstDelayMinutes} 分钟；重复间隔：${reminder.repeatIntervalMinutes} 分钟；最多提醒：${reminder.maxReminders} 次；文案：${reminder.message || '未设置'}`,
  ].join('\n');
}
interface AutomationPreviewChange { key: string; label: string; before: string; after: string; }
const AUTOMATION_RULE_LABELS: Record<string, string> = {
  paidAutoDelivery: '付费自动发货',
  unpaidAutoReprice: '未付款自动改价',
  reviewGift: '评价赠品',
  reviewReminder: '好评提醒',
};
function buildAutomationPreviewChanges(current: ProductAutomationConfig | undefined, requested?: Record<string, unknown>, instruction = ''): AutomationPreviewChange[] {
  const keys = new Set(Object.keys(requested ?? {}).filter((key) => Object.prototype.hasOwnProperty.call(AUTOMATION_RULE_LABELS, key)));
  if (/(自动发货|paidAutoDelivery)/i.test(instruction)) keys.add('paidAutoDelivery');
  if (/(改价|unpaidAutoReprice)/i.test(instruction)) keys.add('unpaidAutoReprice');
  if (/(赠品|reviewGift)/i.test(instruction)) keys.add('reviewGift');
  if (/(评价提醒|好评提醒|reviewReminder)/i.test(instruction)) keys.add('reviewReminder');
  const direction = /(?:关闭|停用|禁用|取消)/i.test(instruction) ? false : /(?:启动|开启|启用|打开)/i.test(instruction) ? true : undefined;
  return [...keys].map((key) => {
    const currentRule = isRecord(current?.[key as keyof ProductAutomationConfig])
      ? current?.[key as keyof ProductAutomationConfig] as unknown as Record<string, unknown>
      : defaultAutomationRule(key);
    const requestedRule = isRecord(requested?.[key]) ? requested[key] as Record<string, unknown> : undefined;
    const afterRule = requestedRule ? { ...currentRule, ...requestedRule } : direction === undefined ? currentRule : { ...currentRule, enabled: direction };
    return { key, label: AUTOMATION_RULE_LABELS[key] ?? key, before: describeAutomationRule(key, currentRule), after: describeAutomationRule(key, afterRule) };
  });
}
function defaultAutomationRule(key: string): Record<string, unknown> {
  if (key === 'paidAutoDelivery') return { enabled: false, couponBatchIds: [], autoConfirm: true };
  if (key === 'unpaidAutoReprice') return { enabled: false, targetPriceMinor: 0 };
  if (key === 'reviewGift') return { enabled: false, couponBatchIds: [] };
  if (key === 'reviewReminder') return { enabled: false, firstDelayMinutes: 72 * 60 };
  return { enabled: false };
}
function describeAutomationRule(key: string, value: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof value.enabled === 'boolean') parts.push(value.enabled ? '开启' : '关闭');
  if (key === 'paidAutoDelivery' && Array.isArray(value.couponBatchIds)) {
    parts.push(value.couponBatchIds.length ? `绑定 ${value.couponBatchIds.length} 个卡券批次` : '未绑定卡券');
    if (typeof value.autoConfirm === 'boolean') parts.push(`自动确认${value.autoConfirm ? '开启' : '关闭'}`);
  }
  if (key === 'reviewGift' && Array.isArray(value.couponBatchIds)) parts.push(value.couponBatchIds.length ? `绑定 ${value.couponBatchIds.length} 个卡券批次` : '未绑定卡券');
  if (key === 'unpaidAutoReprice' && typeof value.targetPriceMinor === 'number') parts.push(`目标价 ${formatMoney(value.targetPriceMinor)}`);
  if (key === 'reviewReminder' && typeof value.firstDelayMinutes === 'number') parts.push(`首次延迟 ${value.firstDelayMinutes} 分钟`);
  return parts.join('，') || '未配置';
}
function safeFieldNames(fields: Record<string, string>): string[] { return Object.keys(fields).filter((key) => key !== 'content' && key !== 'knowledgeBase' && key !== 'apiKey'); }
function productSearchContent(items: ProductRecord[], total: number): string {
  return items.length
    ? ['匹配到 ' + total + ' 个商品：', ...items.map((item, index) => `${index + 1}. productId=${item.id} · title=${item.title} · externalProductRef=${item.externalProductRef ?? '未设置'} · status=${item.status}`)].join('\n')
    : '未匹配到商品。';
}
function validateAutomationConfig(config: Record<string, unknown>): void {
  const keys = ['paidAutoDelivery', 'unpaidAutoReprice', 'reviewGift', 'reviewReminder'];
  if (!keys.some((key) => Object.prototype.hasOwnProperty.call(config, key))) throw new ServiceError(422, 'VALIDATION_FAILED', 'product_automation_update config must use canonical rule keys: paidAutoDelivery, unpaidAutoReprice, reviewGift, or reviewReminder');
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(config, key)) continue;
    const rule = config[key];
    if (!isRecord(rule)) throw new ServiceError(422, 'VALIDATION_FAILED', `${key} must be a rule object`);
    if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') throw new ServiceError(422, 'VALIDATION_FAILED', `${key}.enabled must be boolean`);
    if (rule.couponBatchIds !== undefined && (!Array.isArray(rule.couponBatchIds) || !rule.couponBatchIds.every((id) => typeof id === 'string'))) throw new ServiceError(422, 'VALIDATION_FAILED', `${key}.couponBatchIds must be an array of IDs`);
    if (Object.prototype.hasOwnProperty.call(rule, 'couponName') || Object.prototype.hasOwnProperty.call(rule, 'couponId') || Object.prototype.hasOwnProperty.call(rule, 'couponBatchId')) throw new ServiceError(422, 'VALIDATION_FAILED', `${key} requires couponBatchIds from a prior coupon lookup; human coupon labels are not accepted`);
  }
}
function hasEffectiveAutomationChange(current: ProductAutomationConfig | undefined, requested: Record<string, unknown>): boolean {
  return Object.entries(requested).some(([key, value]) => {
    if (!isRecord(value)) return false;
    const existing = isRecord(current?.[key as keyof ProductAutomationConfig])
      ? current[key as keyof ProductAutomationConfig] as unknown as Record<string, unknown>
      : defaultAutomationRule(key);
    return Object.entries(value).some(([field, next]) => JSON.stringify(existing[field]) !== JSON.stringify(next));
  });
}
const AUTOMATION_RULE_KEYS = ['paidAutoDelivery', 'unpaidAutoReprice', 'reviewGift', 'reviewReminder'] as const;
function normalizeWorkspacePrepareWriteParameters(args: Record<string, unknown>): Record<string, unknown> | undefined {
  const nested = isRecord(args.parameters) ? args.parameters : {};
  const envelopeKeys = new Set(['operation', 'instruction', 'parameters', 'productId']);
  const flat = Object.fromEntries(Object.entries(args).filter(([key]) => !envelopeKeys.has(key)));
  const merged = { ...flat, ...nested };
  const productId = typeof args.productId === 'string' ? args.productId.trim() : '';
  if (productId) merged.productId = productId;
  if (typeof args.operation === 'string' && args.operation.trim() === 'product_automation_update' && !isRecord(merged.config)) {
    const config = Object.fromEntries(AUTOMATION_RULE_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(merged, key)).map((key) => [key, merged[key]]));
    if (Object.keys(config).length) return { ...merged, config };
  }
  return Object.keys(merged).length ? merged : undefined;
}
function stripNegatedWorkspaceClauses(instruction: string): string {
  // Model-generated read requests often repeat the write vocabulary in an
  // explicit safety clause (for example, “不要执行任何订单更新”). Those
  // terms describe what must not happen and must not route the request to a
  // mutation tool.
  return instruction.replace(/(?:仅执行只读查询|仅查询|只读|只查询|不(?:要|做|进行|执行)|无需|禁止)[^。！？\n；;]*(?=[。！？\n；;]|$)/gi, ' ');
}

function requiresWorkspaceWrite(instruction: string): boolean {
  if (hasExplicitReadOnlyIntent(instruction)) return false;
  const normalized = stripNegatedWorkspaceClauses(instruction).replace(/(?:未|待)发货/gi, '');
  if (!/(商品|自动化|规则|知识库|卡券|订单|发货)/i.test(normalized)) return false;
  const mutation = /(取消|关闭|停用|禁用|修改|更新|设置|启用|删除|发布|改价|绑定|解绑|选择|开启|打开|配置\s*(?:商品|自动化|规则|卡券)|(?:自动发货|发货规则|自动化规则)\s*(?:为|成|开启|关闭|启用|停用|禁用|使用|选择)|(?:发货|交付)\s*(?:订单|订单号|给)|赠品|评价)/i.test(normalized);
  if (/(查询|查看|读取|获取|查找|搜索|列出|列表|详情|状态|当前)/i.test(normalized) && !mutation) return false;
  return mutation;
}
function hasExplicitReadOnlyIntent(instruction: string): boolean {
  return /(?:只读|只查询|仅查询|仅返回|仅查看|不(?:要|做|进行|执行)任何(?:修改|写入|变更|更新)|无需(?:修改|写入|变更|更新)|不要(?:修改|写入|变更|更新))/i.test(instruction);
}
function requiresWorkspaceProductSearch(instruction: string): boolean {
  const normalized = instruction.replace(/\s+/g, ' ').trim();
  const targetsProduct = /(?:搜索|查找|匹配)[^。！？\n]{0,20}(?:商品|产品)|(?:商品|产品)[^。！？\n]{0,20}(?:搜索|查找|匹配|按名称|按标题|商品名称|商品标题|外部商品编号)/i.test(normalized);
  if (!targetsProduct) return false;
  if (/(列表|全部|所有|总数|分页)/i.test(normalized) && !/(按名称|按标题|商品名称|商品标题|外部商品编号)/i.test(normalized)) return false;
  return true;
}
function parseRange(input: string): 'today' | '3d' | '7d' | '1m' | undefined { if (/今天|今日/.test(input)) return 'today'; if (/3天|三天/.test(input)) return '3d'; if (/月|30天/.test(input)) return '1m'; if (/7天|一周|本周/.test(input)) return '7d'; return undefined; }
function formatDashboard(snapshot: DashboardSnapshot): string { return [`销售额 ${snapshot.totalSales.toFixed(2)}，选定区间销售额 ${snapshot.selectedRangeSales.toFixed(2)}`, `今日订单金额 ${snapshot.todayOrderAmount.toFixed(2)}，自动处理率 ${snapshot.autoProcessRate.toFixed(1)}%，待人工 ${snapshot.pendingManualCount}`, snapshot.riskTodos.length ? `风险待办：${snapshot.riskTodos.slice(0, 5).map((item) => item.title).join('；')}` : '当前无高优先级风险待办'].join('\n'); }
function formatMoney(valueMinor?: number): string { return typeof valueMinor === 'number' && Number.isFinite(valueMinor) ? `¥${(valueMinor / 100).toFixed(2)}` : '价格未设置'; }
function productStatusLabel(status: string): string { return ({ draft: '草稿', ready: '待发布', publishing: '发布中', published: '已发布', failed: '发布失败', archived: '已归档' } as Record<string, string>)[status] ?? status; }
const COUPON_PATCH_TOP_KEYS = new Set(['label', 'purpose', 'status', 'metadata', 'textContent', 'content', 'description', 'delaySeconds', 'useNoLogisticsForm', 'dataContent', 'apiConfig', 'imageUrls', 'attachmentNames']);
const COUPON_METADATA_KEYS = new Set(['description', 'delaySeconds', 'useNoLogisticsForm', 'textContent', 'dataContent', 'apiConfig', 'imageUrls']);

function normalizeCouponUpdatePatch(
  patch: Record<string, unknown>,
  attachments?: PiRuntimeAttachment[],
  existingImageUrls?: string[],
): { executionPatch: Record<string, unknown>; changedFields: string[]; imageUrls?: string[] } {
  const unknownTopKeys = Object.keys(patch).filter((key) => !COUPON_PATCH_TOP_KEYS.has(key));
  if (unknownTopKeys.length > 0) {
    throw new ServiceError(
      422,
      'VALIDATION_FAILED',
      `coupon_update 不支持字段 ${unknownTopKeys.join('、')}；合法字段为 label、purpose、status、metadata({ textContent, description, delaySeconds, useNoLogisticsForm, dataContent, apiConfig, imageUrls })、attachmentNames`,
    );
  }
  const executionPatch: Record<string, unknown> = {};
  const changedFields: string[] = [];
  if (typeof patch.label === 'string' && patch.label.trim()) { executionPatch.label = patch.label.trim(); changedFields.push('label'); }
  if (typeof patch.purpose === 'string' && patch.purpose.trim()) { executionPatch.purpose = patch.purpose.trim(); changedFields.push('purpose'); }
  if (typeof patch.status === 'string' && patch.status.trim()) { executionPatch.status = patch.status.trim(); changedFields.push('status'); }

  const metadata: Record<string, unknown> = {};
  if (isRecord(patch.metadata)) {
    for (const [key, value] of Object.entries(patch.metadata)) {
      if (!COUPON_METADATA_KEYS.has(key)) {
        throw new ServiceError(422, 'VALIDATION_FAILED', `coupon_update metadata 不支持字段 ${key}；合法字段为 ${[...COUPON_METADATA_KEYS].join('、')}`);
      }
      if (value !== undefined) {
        metadata[key] = value;
        changedFields.push(`metadata.${key}`);
      }
    }
  }
  for (const key of ['textContent', 'description', 'delaySeconds', 'useNoLogisticsForm', 'dataContent', 'apiConfig', 'imageUrls'] as const) {
    if (patch[key] !== undefined && metadata[key] === undefined) {
      metadata[key] = patch[key];
      changedFields.push(`metadata.${key}`);
    }
  }
  if (typeof patch.content === 'string' && metadata.textContent === undefined) {
    metadata.textContent = patch.content;
    changedFields.push('metadata.textContent');
  }

  let resolvedImageUrls: string[] | undefined = Array.isArray(metadata.imageUrls)
    ? metadata.imageUrls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : undefined;
  if (Array.isArray(patch.attachmentNames) && patch.attachmentNames.length > 0) {
    const names = patch.attachmentNames.filter((n): n is string => typeof n === 'string' && n.trim().length > 0).map((n) => n.trim());
    const availableImages = (attachments ?? []).filter((a) => a.kind === 'image' && typeof a.dataUrl === 'string' && a.dataUrl.startsWith('data:image/'));
    const matched = names.map((name) => availableImages.find((a) => a.name === name)?.dataUrl).filter((u): u is string => Boolean(u));
    if (matched.length !== names.length) {
      throw new ServiceError(422, 'VALIDATION_FAILED', `无法从当前上传的图片附件中找到：${names.join('、')}，请确认图片已随本条消息上传`);
    }
    const baseImages = resolvedImageUrls ?? (Array.isArray(existingImageUrls) ? existingImageUrls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0) : []);
    resolvedImageUrls = [...new Set([...baseImages, ...matched])].slice(0, 3);
    metadata.imageUrls = resolvedImageUrls;
    if (!changedFields.includes('metadata.imageUrls')) changedFields.push('metadata.imageUrls');
  }

  if (Object.keys(metadata).length > 0) executionPatch.metadata = metadata;
  if (changedFields.length === 0) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'coupon_update 至少需要一个有效的可写字段');
  }
  return { executionPatch, changedFields, imageUrls: resolvedImageUrls };
}

function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }

function deepEqualValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, idx) => deepEqualValue(item, right[idx]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left).filter((k) => left[k] !== undefined);
    const rightKeys = Object.keys(right).filter((k) => right[k] !== undefined);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) => deepEqualValue(left[key], right[key]));
  }
  return false;
}

function hasEffectiveCouponUpdateChange(
  existing: { label?: string; purpose?: string; status?: string; metadata?: unknown },
  patch: Record<string, unknown>,
): boolean {
  if (typeof patch.label === 'string' && patch.label !== (existing.label ?? '').trim()) return true;
  if (typeof patch.purpose === 'string' && patch.purpose !== existing.purpose) return true;
  if (typeof patch.status === 'string' && patch.status !== existing.status) return true;
  if (isRecord(patch.metadata)) {
    const currentMeta = isRecord(existing.metadata) ? existing.metadata : {};
    for (const [key, nextValue] of Object.entries(patch.metadata)) {
      if (nextValue === undefined) continue;
      if (!deepEqualValue(currentMeta[key], nextValue)) return true;
    }
  }
  return false;
}
function recommendations(snapshot: DashboardSnapshot): string[] { const items: string[] = []; if (snapshot.pendingManualCount > 0) items.push('优先处理待人工队列，避免已付款订单延迟交付。'); if (snapshot.autoProcessRate < 80) items.push('检查商品交付配置与自动化规则，提升自动处理率。'); if (snapshot.health.some((item) => item.tone === 'danger' || item.tone === 'warn')) items.push('先修复账号连接或卡券配置告警，再扩大自动化范围。'); if (items.length === 0) items.push('当前指标稳定，可继续观察订单趋势并维护知识库。'); return items; }
function formatAgentDetail(detail: { run: { id: string; status: string; stage?: string; decision?: string; failureCode?: string }; events?: Array<{ eventType: string; createdAt?: string }> }): string { const run = detail.run; const events = detail.events ?? []; return [`Run ${run.id} · 状态 ${run.status} · 阶段 ${run.stage ?? 'unknown'} · 决策 ${run.decision ?? 'unknown'}`, `事件 ${events.length} 条${events.length ? `：${events.slice(-6).map((event) => event.eventType).join('、')}` : ''}`, run.failureCode ? `失败原因：${run.failureCode}` : '当前未记录失败原因'].join('\n'); }
function normalizePostageMode(value: unknown): ProductPostageMode {
  return value === 'free' || value === 'distance' || value === 'fixed' || value === 'none' ? value : 'none';
}
function toOptionalInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}
