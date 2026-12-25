import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { AccountService, CouponService, OrderService, ProductService, ProductSyncService } from '../src/services.js';
import { DashboardService } from '../src/dashboard.js';
import { AutoReplyActivityService } from '../src/auto-reply-activity.js';
import { AutoReplyAgentSettingsService, resolveAutoReplyAgentDefaults } from '../src/auto-reply-agent-settings.js';
import { loadConfig } from '../src/config.js';
import { OpenAISettingsService } from '../src/openai-settings.js';
import { ProductAutomationService } from '../src/product-automation.js';
import { ProductKnowledgeBaseService } from '../src/product-knowledge-base.js';
import { WorkspaceCommandOrchestrator } from '../src/workspace-commands.js';
import { WorkspaceService } from '../src/workspace.js';
import { PiRuntimeAdapter, type ModelClient } from '../src/pi-runtime.js';
import { validateWorkspacePlanCall } from '../src/workspace-plan-contract.js';
import { workspacePrepareWritePlan, piSkillExecPlan } from '../src/workspace-tool-plans.js';

async function createFixture() {
  const store = new MemoryStore();
  const audit = async () => 'audit-1';
  const admin = await store.createAdmin({ email: 'ops@example.com', passwordHash: 'hash', displayName: 'Ops' });
  const otherAdmin = await store.createAdmin({ email: 'other@example.com', passwordHash: 'hash', displayName: 'Other' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller-ops', displayName: '主店铺' });
  const accounts = new AccountService(store, audit);
  const products = new ProductService(store, audit);
  const coupons = new CouponService(store, audit);
  const orders = new OrderService(store, audit);
  const dashboard = new DashboardService(store);
  const autoReplyActivity = new AutoReplyActivityService(store);
  const autoReplyAgentSettings = new AutoReplyAgentSettingsService(store, resolveAutoReplyAgentDefaults(loadConfig({})), audit);
  const openaiSettings = new OpenAISettingsService(store, audit);
  const productAutomation = new ProductAutomationService(store, audit);
  const productKnowledgeBase = new ProductKnowledgeBaseService(store, audit);
  const productSync = new ProductSyncService(store, audit);

  const product = await products.create({
    adminId: admin.id,
    accountId: account.id,
    title: 'PPT 模板合集',
    description: '高质量办公模板',
    priceMinor: 1990,
    requestId: 'req-p1',
    traceId: 'trace-p1',
  });

  const couponRecord = await store.createCouponBatch({
    adminId: admin.id,
    accountId: account.id,
    label: '网盘卡券',
    purpose: 'text',
    metadata: { textContent: 'https://pan.example.com/s/abc' },
  });
  const coupon = { batchId: couponRecord.id };

  const nowIso = new Date().toISOString();
  await store.upsertExternalOrder({
    adminId: admin.id,
    accountId: account.id,
    syncedAt: nowIso,
    item: {
      orderNo: 'XY-FAIL-001',
      productId: product.id,
      itemTitle: product.title,
      amountMinor: 1990,
      buyerId: 'buyer-secret-123',
      buyerNickname: '敏感买家昵称',
      paymentStatus: 'paid',
      orderStatus: 'open',
      deliveryStatus: 'failed',
      deliveryFailReason: '卡券库存不足',
      afterSalesStatus: 'none',
      createdAt: nowIso,
    },
  });

  const sentMessages: Array<{ conversationId: string; text: string }> = [];
  const commands = new WorkspaceCommandOrchestrator({
    store,
    accounts,
    products,
    productSync,
    productKnowledgeBase,
    productAutomation,
    productPublisher: {} as never,
    coupons,
    orders,
    dashboard,
    autoReplyActivity,
    autoReplyAgentSettings,
    openaiSettings,
    sendBuyerMessage: async ({ conversationId, text }) => {
      sentMessages.push({ conversationId, text });
      return { ok: true, conversationId };
    },
  });

  return { store, audit, admin, otherAdmin, account, product, coupon, commands, coupons, autoReplyAgentSettings, sentMessages };
}

test('workspace_analytics executes all 6 structured operational reports with account isolation and redaction', async () => {
  const { admin, otherAdmin, account, commands } = await createFixture();
  const baseInput = { adminId: admin.id, accountId: account.id, instruction: '运营分析', requestId: 'r1', traceId: 't1' };

  for (const report of ['overview', 'orders_analysis', 'products_analysis', 'coupons_analysis', 'customer_service_analysis', 'full_diagnosis'] as const) {
    const res = await commands.executeModelTool('workspace_analytics', { report, range: '7d' }, baseInput);
    assert.equal(res.kind, 'read');
    assert.ok(res.content.length > 0);
    assert.equal(res.data?.report, report);
    assert.equal(res.content.includes('敏感买家昵称'), false, `${report} must redact buyer display name`);
  }

  const diag = await commands.executeModelTool('workspace_analytics', { report: 'full_diagnosis', range: '7d' }, baseInput);
  const anomalies = diag.data?.anomalies as Array<{ priority: string; domain: string }>;
  assert.ok(anomalies.some((a) => a.priority === 'P0' && a.domain === 'orders'), 'full_diagnosis should detect P0 failed delivery order');

  await assert.rejects(
    () => commands.executeModelTool('workspace_analytics', { report: 'full_diagnosis' }, { ...baseInput, adminId: otherAdmin.id }),
    /account scope required/i,
  );
});

test('workspace_platform_read provides structured zero-regex access to all platform domains', async () => {
  const { admin, account, product, coupon, commands } = await createFixture();
  const baseInput = { adminId: admin.id, accountId: account.id, instruction: '', requestId: 'r2', traceId: 't2' };

  const productsRes = await commands.executeModelTool('workspace_platform_read', { resource: 'products', page: 1, pageSize: 10 }, baseInput);
  assert.equal((productsRes.data?.total as number), 1);

  const productDetail = await commands.executeModelTool('workspace_platform_read', { resource: 'products', productId: product.id, section: 'detail' }, baseInput);
  assert.equal((productDetail.data?.product as { id?: string })?.id, product.id);

  const couponDetail = await commands.executeModelTool('workspace_platform_read', { resource: 'coupons', batchId: String(coupon.batchId) }, baseInput);
  assert.equal((couponDetail.data?.batch as { id?: string })?.id, String(coupon.batchId));

  const ordersRes = await commands.executeModelTool('workspace_platform_read', { resource: 'orders', deliveryStatus: 'failed' }, baseInput);
  assert.equal((ordersRes.data?.total as number), 1);

  const settingsRes = await commands.executeModelTool('workspace_platform_read', { resource: 'agent_settings' }, baseInput);
  assert.equal((settingsRes.data as { systemPrompt?: unknown })?.systemPrompt, undefined, 'systemPrompt must stay redacted');
});

test('Layer 3 state-level NO_CHANGES idempotency prevents redundant mutations', async () => {
  const { admin, account, product, coupon, commands } = await createFixture();
  const baseInput = { adminId: admin.id, accountId: account.id, instruction: '', requestId: 'r3', traceId: 't3' };

  // Coupon is already active -> coupon_enable returns NO_CHANGES
  const alreadyEnabled = await commands.executeModelTool('workspace_prepare_write', {
    operation: 'coupon_enable',
    parameters: { batchId: String(coupon.batchId) },
  }, baseInput);
  assert.equal(alreadyEnabled.kind, 'read');
  assert.equal(alreadyEnabled.data?.noChanges, true);

  // Product update with identical title -> NO_CHANGES
  const sameProduct = await commands.executeModelTool('workspace_prepare_write', {
    operation: 'product_update',
    parameters: { productId: product.id, patch: { title: product.title } },
  }, baseInput);
  assert.equal(sameProduct.kind, 'read');
  assert.equal(sameProduct.data?.noChanges, true);
});

test('Layer 4 confirmRun is strictly idempotent and never executes a confirmed mutation twice', async () => {
  const { store, audit, admin, account, commands, coupons, autoReplyAgentSettings, sentMessages } = await createFixture();
  const dummyRuntime = { enqueue() {}, async resume() {}, cancel() {}, stop() {} };
  const workspace = new WorkspaceService(store, dummyRuntime, audit, coupons, autoReplyAgentSettings, commands);
  const session = await workspace.createSession({ adminId: admin.id, accountId: account.id, title: 'Idempotency', requestId: 'r4', traceId: 't4' });
  const created = await store.createRun({ adminId: admin.id, accountId: account.id, sessionId: session.id, instruction: 'send msg' });
  const plan = await commands.prepareWrite({
    adminId: admin.id,
    accountId: account.id,
    instruction: '',
    operation: 'message_send',
    parameters: { conversationId: 'conv-1', text: '你好，请问还需要吗？' },
    requestId: 'r4',
    traceId: 't4',
  });
  assert.ok(plan);
  await store.updateRun(created.run.id, { status: 'waiting_confirmation' });
  const confirmation = await store.createWorkspaceConfirmation({
    adminId: admin.id,
    runId: created.run.id,
    stepId: created.steps[0]!.id,
    accountId: account.id,
    requestedBy: admin.id,
    action: plan.action,
    policyRef: plan.policyRef,
    manifest: plan.manifest,
    executionPlan: plan.executionPlan,
    expiresAt: plan.expiresAt,
  });

  const first = await workspace.confirmRun({ adminId: admin.id, runId: created.run.id, expectedVersion: confirmation.version, requestId: 'r4a', traceId: 't4a' });
  const sameTraceRetry = await workspace.confirmRun({ adminId: admin.id, runId: created.run.id, expectedVersion: confirmation.version, requestId: 'r4a', traceId: 't4a' });
  await assert.rejects(
    () => workspace.confirmRun({ adminId: admin.id, runId: created.run.id, expectedVersion: confirmation.version, requestId: 'r4b', traceId: 't4b' }),
    /not waiting for confirmation|no longer active/,
  );

  assert.equal(sentMessages.length, 1, 'underlying message_send must execute exactly once');
  assert.equal(first.outbox.outboxId, sameTraceRetry.outbox.outboxId, 'same-trace confirmRun retry must return the same outbox record');
});

test('Generic tool plan contracts allow standalone text coupons and arbitrary Pi Skill commands without hardcoding', () => {
  const textCouponStep = { tool: 'workspace_prepare_write', goal: '创建文本卡券', variant: 'coupon_create', contractVersion: 1 };
  const textCouponCheck = validateWorkspacePlanCall(
    textCouponStep,
    'workspace_prepare_write',
    { operation: 'coupon_create', parameters: { label: '固定文案卡券', purpose: 'text', textContent: '提取码 1234' } },
    {},
    undefined,
    workspacePrepareWritePlan,
  );
  assert.equal(textCouponCheck.ok, true);

  const genericSkillStep = { tool: 'pi_skill_exec', goal: '执行自定义网盘命令', variant: 'default', contractVersion: 1 };
  const genericSkillCheck = validateWorkspacePlanCall(
    genericSkillStep,
    'pi_skill_exec',
    { skillId: 'quark-pan', command: 'list_dir', args: ['/资料'] },
    {},
    undefined,
    piSkillExecPlan,
  );
  assert.equal(genericSkillCheck.ok, true);
});

test('coupon_update rejects unknown patch keys fail-closed and resolves uploaded image attachments', async () => {
  const { store, admin, account, coupon, commands } = await createFixture();
  const baseInput = { adminId: admin.id, accountId: account.id, instruction: '', requestId: 'r5', traceId: 't5' };

  await assert.rejects(
    () => commands.executeModelTool('workspace_prepare_write', {
      operation: 'coupon_update',
      parameters: { batchId: String(coupon.batchId), patch: { remark: '备注测试', attachments: [{ name: 'image.png' }] } },
    }, baseInput),
    /不支持字段/,
  );

  const validPlan = await commands.executeModelTool('workspace_prepare_write', {
    operation: 'coupon_update',
    parameters: {
      batchId: String(coupon.batchId),
      patch: { metadata: { description: '备注测试 {DELIVERY_CONTENT}' }, attachmentNames: ['image.png'] },
    },
  }, {
    ...baseInput,
    attachments: [{ kind: 'image', name: 'image.png', mimeType: 'image/png', size: 128, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }],
  });
  assert.equal(validPlan.kind, 'write_plan');
  const execPatch = (validPlan.plan?.executionPlan as { patch?: { metadata?: { description?: string; imageUrls?: string[] } } })?.patch;
  assert.equal(execPatch?.metadata?.description, '备注测试 {DELIVERY_CONTENT}');
  assert.deepEqual(execPatch?.metadata?.imageUrls, ['data:image/png;base64,iVBORw0KGgo=']);

  // Cross-account coupon mutation must fail closed with 403 FORBIDDEN
  const otherAccount = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'other-seller' });
  await assert.rejects(
    () => commands.executeModelTool('workspace_prepare_write', {
      operation: 'coupon_update',
      parameters: { batchId: String(coupon.batchId), patch: { label: '跨账号越权' } },
    }, { ...baseInput, accountId: otherAccount.id }),
    /account scope required/,
  );

  // coupon_update accepts top-level parameters.attachmentNames (sibling of patch)
  const topLevelAttachUpdate = await commands.executeModelTool('workspace_prepare_write', {
    operation: 'coupon_update',
    parameters: {
      batchId: String(coupon.batchId),
      patch: { metadata: { description: '顶层附件备注 {DELIVERY_CONTENT}' } },
      attachmentNames: ['image.png'],
    },
  }, {
    ...baseInput,
    attachments: [{ kind: 'image', name: 'image.png', mimeType: 'image/png', size: 128, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }],
  });
  assert.equal(topLevelAttachUpdate.kind, 'write_plan');
  const topUpdatePatch = (topLevelAttachUpdate.plan?.executionPlan as { patch?: { metadata?: { imageUrls?: string[] } } })?.patch;
  assert.deepEqual(topUpdatePatch?.metadata?.imageUrls, ['data:image/png;base64,iVBORw0KGgo=']);

  // coupon_create with purpose=text resolves uploaded image attachmentNames into metadata.imageUrls
  const createWithImage = await commands.executeModelTool('workspace_prepare_write', {
    operation: 'coupon_create',
    parameters: {
      label: 'ppt-master',
      purpose: 'text',
      metadata: { textContent: 'ppt测试' },
      attachmentNames: ['image.png'],
    },
  }, {
    ...baseInput,
    attachments: [{ kind: 'image', name: 'image.png', mimeType: 'image/png', size: 128, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }],
  });
  assert.equal(createWithImage.kind, 'write_plan');
  assert.equal((createWithImage.plan?.manifest as { imageCount?: number })?.imageCount, 1);
  const createExec = createWithImage.plan?.executionPlan as { metadata?: { textContent?: string; imageUrls?: string[] } };
  assert.equal(createExec?.metadata?.textContent, 'ppt测试');
  assert.deepEqual(createExec?.metadata?.imageUrls, ['data:image/png;base64,iVBORw0KGgo=']);
});
