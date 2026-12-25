import type { WorkspaceToolPlanMetadata, WorkspacePlanJsonSchema, WorkspacePlanOutputFact, WorkspacePlanInputBinding, WorkspacePlanToolVariant } from './workspace-plan-contract.js';

const objectSchema = (properties: Record<string, WorkspacePlanJsonSchema>, required: string[] = [], additionalProperties: boolean | WorkspacePlanJsonSchema = false): WorkspacePlanJsonSchema => ({ type: 'object', properties, required, additionalProperties });
const stringSchema = (extra: WorkspacePlanJsonSchema = {}): WorkspacePlanJsonSchema => ({ type: 'string', ...extra });
const arraySchema = (items?: WorkspacePlanJsonSchema): WorkspacePlanJsonSchema => ({ type: 'array', ...(items ? { items } : {}) });
const fact = (key: string, paths: WorkspacePlanOutputFact['paths'], valueType: WorkspacePlanOutputFact['valueType'], source: WorkspacePlanOutputFact['source'] = 'tool_result', requiredOnSuccess = false, extra: Partial<WorkspacePlanOutputFact> = {}): WorkspacePlanOutputFact => ({ key, paths, valueType, requiredOnSuccess, merge: 'overwrite', source, ...extra });
const binding = (factKey: string, paths: Array<`args.${string}`>, valueType: WorkspacePlanInputBinding['valueType'], required = true): WorkspacePlanInputBinding => ({ fact: factKey, paths, valueType, required, merge: 'preserve' });

const analyticsVariant = (report: string): WorkspacePlanToolVariant => ({
  sideEffect: 'read',
  confirmationPolicy: 'none',
  replay: 'reusable',
  inputFacts: [],
  inputBindings: [],
  outputFacts: [fact('analyticsReport', ['result.data'], 'object')],
  argumentSchema: objectSchema({
    report: stringSchema({ enum: [report] }),
    range: stringSchema({ enum: ['today', '3d', '7d', '1m', 'custom'] }),
    from: stringSchema(),
    to: stringSchema(),
    paymentStatus: stringSchema({ enum: ['unpaid', 'paid', 'closed', 'unknown'] }),
    deliveryStatus: stringSchema({ enum: ['pending', 'reserving', 'delivered', 'partially_delivered', 'failed', 'cancelled'] }),
    afterSalesStatus: stringSchema({ enum: ['none', 'requested', 'refunding', 'refunded', 'closed'] }),
    productStatus: stringSchema({ enum: ['draft', 'ready', 'publishing', 'published', 'failed', 'archived'] }),
    keyword: stringSchema(),
    limit: { type: 'integer', minimum: 1 },
  }, ['report']),
});

export const workspaceAnalyticsPlan: WorkspaceToolPlanMetadata = {
  contractVersion: 1,
  discriminator: {
    field: 'report',
    variants: {
      overview: analyticsVariant('overview'),
      orders_analysis: analyticsVariant('orders_analysis'),
      products_analysis: analyticsVariant('products_analysis'),
      coupons_analysis: analyticsVariant('coupons_analysis'),
      customer_service_analysis: analyticsVariant('customer_service_analysis'),
      full_diagnosis: analyticsVariant('full_diagnosis'),
    },
  },
  default: {
    sideEffect: 'read',
    confirmationPolicy: 'none',
    replay: 'reusable',
    inputFacts: [],
    inputBindings: [],
    outputFacts: [fact('analyticsReport', ['result.data'], 'object')],
    argumentSchema: objectSchema({
      report: stringSchema({ enum: ['overview', 'orders_analysis', 'products_analysis', 'coupons_analysis', 'customer_service_analysis', 'full_diagnosis'] }),
    }, ['report'], true),
  },
};

const platformReadVariant = (resource: string): WorkspacePlanToolVariant => ({
  sideEffect: 'read',
  confirmationPolicy: 'none',
  replay: 'reusable',
  inputFacts: [],
  inputBindings: [],
  outputFacts: [fact('platformRead', ['result.data'], 'object')],
  argumentSchema: objectSchema({
    resource: stringSchema({ enum: [resource] }),
    action: stringSchema(),
    section: stringSchema(),
    productId: stringSchema(),
    productIds: arraySchema(stringSchema()),
    batchId: stringSchema(),
    orderNo: stringSchema(),
    conversationId: stringSchema(),
    runId: stringSchema(),
    configId: stringSchema(),
    keyword: stringSchema(),
    status: stringSchema(),
    paymentStatus: stringSchema(),
    orderStatus: stringSchema(),
    deliveryStatus: stringSchema(),
    afterSalesStatus: stringSchema(),
    unreadOnly: { type: 'boolean' },
    page: { type: 'integer', minimum: 1 },
    pageSize: { type: 'integer', minimum: 1 },
    limit: { type: 'integer', minimum: 1 },
  }, ['resource']),
});

export const workspacePlatformReadPlan: WorkspaceToolPlanMetadata = {
  contractVersion: 1,
  discriminator: {
    field: 'resource',
    variants: {
      accounts: platformReadVariant('accounts'),
      products: platformReadVariant('products'),
      coupons: platformReadVariant('coupons'),
      orders: platformReadVariant('orders'),
      messages: platformReadVariant('messages'),
      agent_activity: platformReadVariant('agent_activity'),
      agent_settings: platformReadVariant('agent_settings'),
      model_settings: platformReadVariant('model_settings'),
    },
  },
  default: {
    sideEffect: 'read',
    confirmationPolicy: 'none',
    replay: 'reusable',
    inputFacts: [],
    inputBindings: [],
    outputFacts: [fact('platformRead', ['result.data'], 'object')],
    argumentSchema: objectSchema({
      resource: stringSchema({ enum: ['accounts', 'products', 'coupons', 'orders', 'messages', 'agent_activity', 'agent_settings', 'model_settings'] }),
    }, ['resource'], true),
  },
};

export const workspaceReadPlan: WorkspaceToolPlanMetadata = {
  contractVersion: 1,
  default: { sideEffect: 'read', confirmationPolicy: 'none', replay: 'reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('readback', ['result.data'], 'object')], argumentSchema: objectSchema({ instruction: stringSchema() }, ['instruction']) },
};

export const workspaceProductSearchPlan: WorkspaceToolPlanMetadata = {
  contractVersion: 1,
  default: {
    sideEffect: 'read', confirmationPolicy: 'none', replay: 'reusable', inputFacts: [], inputBindings: [],
    outputFacts: [
      fact('productId', ['result.data.productId'], 'string', 'tool_result', true, { condition: { path: 'result.data.items', arrayLengthEquals: 1 }, onConditionFalse: 'skip' }),
      fact('productTitle', ['result.data.items[0].title'], 'string', 'tool_result', true, { condition: { path: 'result.data.items', arrayLengthEquals: 1 }, onConditionFalse: 'skip' }),
      fact('candidateItems', ['result.data.items'], 'array'),
    ],
    argumentSchema: objectSchema({ query: stringSchema() }, ['query']),
  },
};

const couponCreatePlan: WorkspacePlanToolVariant = {
  sideEffect: 'prepare_write',
  confirmationPolicy: 'required',
  replay: 'non_reusable',
  inputFacts: [],
  // Optional binding: if an earlier step produced a shareUrl fact, enforce exact match;
  // standalone text/data/image/api coupon creation without a prior skill fact also succeeds.
  inputBindings: [binding('shareUrl', ['args.parameters.apiConfig.url'], 'string', false)],
  outputFacts: [fact('couponBatchId', ['event.payload.batchId', 'result.data.batchId'], 'string', 'confirmation_event', true)],
  argumentSchema: objectSchema({
    operation: stringSchema({ enum: ['coupon_create'] }),
    parameters: objectSchema({
      label: stringSchema(),
      purpose: stringSchema({ enum: ['text', 'data', 'api', 'image'] }),
      textContent: stringSchema(),
      dataContent: stringSchema(),
      items: arraySchema(stringSchema()),
      imageUrls: arraySchema(stringSchema()),
      apiConfig: objectSchema({ url: stringSchema(), method: stringSchema({ enum: ['GET', 'POST'] }) }, ['url'], true),
    }, ['label', 'purpose'], true),
  }, ['operation', 'parameters']),
};

const couponBindPlan: WorkspacePlanToolVariant = {
  sideEffect: 'prepare_write',
  confirmationPolicy: 'required',
  replay: 'non_reusable',
  inputFacts: [],
  inputBindings: [
    binding('productId', ['args.parameters.productId'], 'string', false),
    binding('couponBatchId', ['args.parameters.batchId'], 'string', false),
  ],
  outputFacts: [fact('boundCouponBatchId', ['event.payload.result.binding.batchId', 'event.payload.result.batch.id', 'result.data.binding.batchId'], 'string', 'confirmation_event', true)],
  argumentSchema: objectSchema({
    operation: stringSchema({ enum: ['coupon_bind'] }),
    parameters: objectSchema({ productId: stringSchema(), batchId: stringSchema() }, ['productId', 'batchId'], true),
  }, ['operation', 'parameters']),
};

const automationUpdatePlan: WorkspacePlanToolVariant = {
  sideEffect: 'prepare_write',
  confirmationPolicy: 'required',
  replay: 'non_reusable',
  inputFacts: [],
  inputBindings: [
    binding('productId', ['args.parameters.productId'], 'string', false),
    binding('couponBatchId', ['args.parameters.config.paidAutoDelivery.couponBatchIds[0]'], 'string', false),
  ],
  outputFacts: [
    fact('configVersion', ['event.payload.result.configVersion', 'result.data.configVersion'], 'number', 'confirmation_event', false),
    fact('paidAutoDeliveryEnabled', ['event.payload.result.config.paidAutoDelivery.enabled', 'result.data.config.paidAutoDelivery.enabled'], 'boolean', 'confirmation_event', false),
    fact('boundCouponBatchIds', ['event.payload.result.config.paidAutoDelivery.couponBatchIds', 'result.data.config.paidAutoDelivery.couponBatchIds'], 'array', 'confirmation_event', false),
  ],
  argumentSchema: objectSchema({
    operation: stringSchema({ enum: ['product_automation_update'] }),
    parameters: objectSchema({
      productId: stringSchema(),
      config: objectSchema({}, [], true),
    }, ['productId', 'config'], true),
  }, ['operation', 'parameters']),
};

const genericWriteVariant = (
  operation: string,
  requiredParams: string[],
  paramProperties: Record<string, WorkspacePlanJsonSchema> = {},
  extraOutputFacts: WorkspacePlanOutputFact[] = [],
  extraBindings: WorkspacePlanInputBinding[] = [],
): WorkspacePlanToolVariant => ({
  sideEffect: 'prepare_write',
  confirmationPolicy: 'required',
  replay: 'non_reusable',
  inputFacts: [],
  inputBindings: extraBindings,
  outputFacts: extraOutputFacts.length ? extraOutputFacts : [fact('writeResult', ['event.payload.result', 'result.data'], 'object', 'either', false)],
  argumentSchema: objectSchema({
    operation: stringSchema({ enum: [operation] }),
    parameters: objectSchema(paramProperties, requiredParams, true),
    instruction: stringSchema(),
    productId: stringSchema(),
  }, ['operation']),
});

export const workspacePrepareWritePlan: WorkspaceToolPlanMetadata = {
  contractVersion: 1,
  discriminator: {
    field: 'operation',
    variants: {
      coupon_create: couponCreatePlan,
      coupon_bind: couponBindPlan,
      product_automation_update: automationUpdatePlan,
      product_publish: genericWriteVariant('product_publish', ['productId'], { productId: stringSchema() }, [], [binding('productId', ['args.parameters.productId'], 'string', false)]),
      product_update: genericWriteVariant('product_update', ['productId', 'patch'], { productId: stringSchema(), patch: objectSchema({}, [], true) }, [], [binding('productId', ['args.parameters.productId'], 'string', false)]),
      product_knowledge_update: genericWriteVariant('product_knowledge_update', ['productId'], { productId: stringSchema(), knowledgeBase: stringSchema(), mode: stringSchema() }, [], [binding('productId', ['args.parameters.productId'], 'string', false)]),
      product_sync: genericWriteVariant('product_sync', [], { pageSize: { type: 'integer', minimum: 1 }, maxPages: { type: 'integer', minimum: 1 } }),
      coupon_update: genericWriteVariant('coupon_update', ['batchId'], { batchId: stringSchema(), patch: objectSchema({}, [], true), attachmentNames: arraySchema(stringSchema()) }),
      coupon_enable: genericWriteVariant('coupon_enable', ['batchId'], { batchId: stringSchema() }),
      coupon_disable: genericWriteVariant('coupon_disable', ['batchId'], { batchId: stringSchema() }),
      coupon_unbind: genericWriteVariant('coupon_unbind', ['batchId', 'productId'], { batchId: stringSchema(), productId: stringSchema() }),
      coupon_void: genericWriteVariant('coupon_void', ['batchId'], { batchId: stringSchema() }),
      coupon_copy: genericWriteVariant('coupon_copy', ['batchId'], { batchId: stringSchema() }),
      order_deliver: genericWriteVariant('order_deliver', ['orderNo'], { orderNo: stringSchema(), deliveryType: stringSchema(), trackingRef: stringSchema(), tradeText: stringSchema() }),
      order_retry: genericWriteVariant('order_retry', ['orderNo'], { orderNo: stringSchema() }),
      order_cancel: genericWriteVariant('order_cancel', ['orderNo'], { orderNo: stringSchema() }),
      order_refresh: genericWriteVariant('order_refresh', [], { pageSize: { type: 'integer', minimum: 1 }, maxPages: { type: 'integer', minimum: 1 } }),
      agent_settings_update: genericWriteVariant('agent_settings_update', ['patch'], { patch: objectSchema({}, [], true) }),
      model_settings_update: genericWriteVariant('model_settings_update', ['provider', 'baseUrl', 'model'], { provider: stringSchema(), baseUrl: stringSchema(), model: stringSchema() }),
      account_login_recovery: genericWriteVariant('account_login_recovery', [], {}),
      message_send: genericWriteVariant('message_send', ['conversationId', 'text'], { conversationId: stringSchema(), text: stringSchema() }),
    },
  },
  default: { sideEffect: 'prepare_write', confirmationPolicy: 'required', replay: 'non_reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('manifest', ['result.data'], 'object')], argumentSchema: objectSchema({ operation: stringSchema(), parameters: objectSchema({}, [], true), instruction: stringSchema(), productId: stringSchema() }, [], false) },
};

export const piSkillExecPlan: WorkspaceToolPlanMetadata = {
  contractVersion: 1,
  discriminator: {
    field: 'command',
    variants: {
      search: { sideEffect: 'read', confirmationPolicy: 'none', replay: 'reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('fid', ['result.data.parsed.items[0].fid'], 'string', 'tool_result', true, { condition: { path: 'result.data.parsed.items', arrayLengthEquals: 1 }, onConditionFalse: 'skip' }), fact('commandStatus', ['result.data.status'], 'string')], argumentSchema: objectSchema({ skillId: stringSchema(), command: stringSchema({ enum: ['search'] }), args: arraySchema(stringSchema()) }, ['skillId', 'command']) },
      share: { sideEffect: 'external_write', confirmationPolicy: 'none', replay: 'non_reusable', inputFacts: [], inputBindings: [binding('fid', ['args.args[0]'], 'string', false)], outputFacts: [fact('shareUrl', ['result.data.parsed.url', 'result.data.parsed.shareUrl'], 'string', 'tool_result', false), fact('commandStatus', ['result.data.status'], 'string')], argumentSchema: objectSchema({ skillId: stringSchema(), command: stringSchema({ enum: ['share'] }), args: arraySchema(stringSchema()) }, ['skillId', 'command']) },
    },
  },
  // Generic default contract so any installed skill command (not limited to search/share)
  // can be planned and executed autonomously using variant="default".
  default: {
    sideEffect: 'external_write',
    confirmationPolicy: 'none',
    replay: 'non_reusable',
    inputFacts: [],
    inputBindings: [],
    outputFacts: [fact('commandStatus', ['result.data.status'], 'string'), fact('commandOutput', ['result.data'], 'object')],
    argumentSchema: objectSchema({ skillId: stringSchema(), command: stringSchema(), args: arraySchema(stringSchema()) }, ['skillId', 'command']),
  },
};

export const piSkillListPlan: WorkspaceToolPlanMetadata = { contractVersion: 1, default: { sideEffect: 'read', confirmationPolicy: 'none', replay: 'reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('skillItems', ['result.data.items'], 'array')], argumentSchema: objectSchema({}, []) } };
export const piSkillInstallPlan: WorkspaceToolPlanMetadata = { contractVersion: 1, default: { sideEffect: 'external_write', confirmationPolicy: 'none', replay: 'non_reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('skillId', ['result.data.item.id'], 'string'), fact('authorized', ['result.data.item.authorized'], 'boolean')], argumentSchema: objectSchema({ source: stringSchema(), expectedSha256: stringSchema() }, ['source']) } };
export const piSkillAuthorizePlan: WorkspaceToolPlanMetadata = { contractVersion: 1, default: { sideEffect: 'external_write', confirmationPolicy: 'none', replay: 'non_reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('skillId', ['result.data.skillId'], 'string'), fact('resultCode', ['result.data.code'], 'number')], argumentSchema: objectSchema({ skillId: stringSchema(), token: stringSchema() }, ['skillId', 'token']) } };
export const piSkillLoginPlan: WorkspaceToolPlanMetadata = { contractVersion: 1, default: { sideEffect: 'external_write', confirmationPolicy: 'none', replay: 'non_reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('skillId', ['result.data.skillId'], 'string'), fact('loginStatus', ['result.data.status'], 'string'), fact('resultCode', ['result.data.code'], 'number')], argumentSchema: objectSchema({ skillId: stringSchema(), token: stringSchema(), args: arraySchema(stringSchema()) }, ['skillId']) } };
export const piSkillCatalogPlan: WorkspaceToolPlanMetadata = { contractVersion: 1, default: { sideEffect: 'read', confirmationPolicy: 'none', replay: 'reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('skillId', ['result.data.skillId'], 'string'), fact('documents', ['result.data.documents'], 'array')], argumentSchema: objectSchema({ skillId: stringSchema() }, ['skillId']) } };
export const piSkillReadPlan: WorkspaceToolPlanMetadata = { contractVersion: 1, default: { sideEffect: 'read', confirmationPolicy: 'none', replay: 'reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('sourceFile', ['result.data.sourceFile'], 'string'), fact('totalChars', ['result.data.totalChars'], 'number'), fact('truncated', ['result.data.truncated'], 'boolean')], argumentSchema: objectSchema({ skillId: stringSchema(), filePath: stringSchema(), heading: stringSchema(), maxChars: { type: 'integer', minimum: 1 } }, ['skillId']) } };
export const piSkillSearchPlan: WorkspaceToolPlanMetadata = { contractVersion: 1, default: { sideEffect: 'read', confirmationPolicy: 'none', replay: 'reusable', inputFacts: [], inputBindings: [], outputFacts: [fact('sourceFile', ['result.data.sourceFile'], 'string'), fact('commandEvidence', ['result.data.commandEvidence'], 'array')], argumentSchema: objectSchema({ skillId: stringSchema(), query: stringSchema(), mode: stringSchema({ enum: ['literal', 'fuzzy', 'regex'] }), filePath: stringSchema(), cursor: stringSchema(), limit: { type: 'integer', minimum: 1 } }, ['skillId', 'query']) } };

export function workspaceToolPlanMetadataFor(name: string): WorkspaceToolPlanMetadata | undefined {
  switch (name) {
    case 'workspace_analytics': return workspaceAnalyticsPlan;
    case 'workspace_platform_read': return workspacePlatformReadPlan;
    case 'workspace_read': return workspaceReadPlan;
    case 'workspace_product_search': return workspaceProductSearchPlan;
    case 'workspace_prepare_write': return workspacePrepareWritePlan;
    case 'pi_skill_list': return piSkillListPlan;
    case 'pi_skill_install': return piSkillInstallPlan;
    case 'pi_skill_authorize': return piSkillAuthorizePlan;
    case 'pi_skill_login': return piSkillLoginPlan;
    case 'pi_skill_catalog': return piSkillCatalogPlan;
    case 'pi_skill_read': return piSkillReadPlan;
    case 'pi_skill_search': return piSkillSearchPlan;
    case 'pi_skill_exec': return piSkillExecPlan;
    default: return undefined;
  }
}

export const allWorkspaceToolPlanMetadata = workspaceToolPlanMetadataFor;
