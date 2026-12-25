import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
const execFile = promisify(execFileCb);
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
import { PiRuntimeAdapter, serializeToolResultForModel, type ModelClient } from '../src/pi-runtime.js';
import { PiSkillManager } from '../src/pi-skills.js';

async function createFixture() {
  const store = new MemoryStore();
  const audit = async () => 'audit-1';
  const admin = await store.createAdmin({ email: 'ops@example.com', passwordHash: 'hash', displayName: 'Ops' });
  const otherAdmin = await store.createAdmin({ email: 'other@example.com', passwordHash: 'hash', displayName: 'Other' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller-ops', displayName: '主店铺' });
  const otherAccount = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller-other', displayName: '次店铺' });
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

  const productA = await products.create({
    adminId: admin.id,
    accountId: account.id,
    title: '语音转文字工具 A',
    description: '本地离线工具 A',
    priceMinor: 1200,
    requestId: 'req-pa',
    traceId: 'trace-pa',
  });
  const productB = await products.create({
    adminId: admin.id,
    accountId: account.id,
    title: '语音转文字工具 B',
    description: '本地离线工具 B',
    priceMinor: 880,
    requestId: 'req-pb',
    traceId: 'trace-pb',
  });
  const otherProduct = await products.create({
    adminId: admin.id,
    accountId: otherAccount.id,
    title: '次店铺商品',
    description: '越权测试',
    priceMinor: 990,
    requestId: 'req-po',
    traceId: 'trace-po',
  });
  const coupon = await store.createCouponBatch({
    adminId: admin.id,
    accountId: account.id,
    label: '语音转文本',
    purpose: 'text',
    metadata: { textContent: 'https://example.com/secret-share-content-12345' },
  });

  const commands = new WorkspaceCommandOrchestrator({
    store,
    accounts,
    products,
    coupons,
    orders,
    dashboard,
    autoReplyActivity,
    autoReplyAgentSettings,
    openaiSettings,
    productAutomation,
    productKnowledgeBase,
    productSync,
  });

  return { store, admin, otherAdmin, account, otherAccount, products, coupons, autoReplyAgentSettings, productAutomation, commands, productA, productB, otherProduct, coupon };
}

async function waitForRunStatus(store: MemoryStore, adminId: string, runId: string, expected: string[], timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const bundle = await store.getRun(adminId, runId);
    if (bundle && expected.includes(bundle.run.status)) return bundle;
    await new Promise((r) => setTimeout(r, 15));
  }
  const latest = await store.getRun(adminId, runId);
  throw new Error(`Timed out waiting for run ${runId} in [${expected.join(', ')}]; actual=${latest?.run.status}`);
}

test('Opt 3 & 4 & 5a/5b: getModelTools excludes workspace_read, coupon read exposes redacted metadata, product list is compact and supports batch automation read with account isolation', async () => {
  const f = await createFixture();
  const toolNames = f.commands.getModelTools().map((t) => t.function.name);
  assert.equal(toolNames.includes('workspace_read'), false, 'getModelTools must not expose ambiguous workspace_read');
  assert.equal(toolNames.includes('workspace_platform_read'), true);

  // Compatibility adapter remains callable
  const legacyRead = await f.commands.executeModelTool('workspace_read', { instruction: '查询当前账号全部卡券' }, {
    adminId: f.admin.id, accountId: f.account.id, instruction: '查询当前账号全部卡券', requestId: 'r1', traceId: 't1',
  });
  assert.equal(legacyRead.kind, 'read');

  // Opt 4: Coupon detail & list expose redacted metadata without leaking plaintext
  const couponDetail = await f.commands.executeModelTool('workspace_platform_read', { resource: 'coupons', batchId: f.coupon.id }, {
    adminId: f.admin.id, accountId: f.account.id, instruction: '查看卡券详情', requestId: 'r2', traceId: 't2',
  });
  const detailBatch = (couponDetail.data as Record<string, any>).batch;
  assert.equal((couponDetail.data as Record<string, any>).redacted, true);
  assert.equal(detailBatch.hasTextContent, true);
  assert.equal(detailBatch.textContentLength, 'https://example.com/secret-share-content-12345'.length);
  assert.equal(detailBatch.configured, true);
  assert.equal(JSON.stringify(couponDetail).includes('secret-share-content-12345'), false, 'must never leak plaintext coupon text');

  const couponList = await f.commands.executeModelTool('workspace_platform_read', { resource: 'coupons' }, {
    adminId: f.admin.id, accountId: f.account.id, instruction: '查看卡券列表', requestId: 'r3', traceId: 't3',
  });
  assert.equal((couponList.data as Record<string, any>).redacted, true);
  assert.equal((couponList.data as Record<string, any>).items[0].hasTextContent, true);
  assert.equal((couponList.data as Record<string, any>).items[0].configured, true);

  // Opt 5a: Product list strips heavy attributes while keeping core decision fields
  const prodList = await f.commands.executeModelTool('workspace_platform_read', { resource: 'products' }, {
    adminId: f.admin.id, accountId: f.account.id, instruction: '查看商品列表', requestId: 'r4', traceId: 't4',
  });
  const firstProd = (prodList.data as Record<string, any>).items[0];
  assert.equal('attributes' in firstProd, false, 'product list must strip attributes');
  assert.equal('description' in firstProd, false, 'product list must strip description');
  assert.equal(typeof firstProd.id, 'string');
  assert.equal(typeof firstProd.couponBindingCount, 'number');
  assert.equal(typeof firstProd.configVersion, 'number');

  // Opt 5b: Batch productIds automation/knowledge_base/detail read + compact product projection + cross-account fail-closed 403
  assert.equal(typeof firstProd.hasKnowledgeBase, 'boolean');
  const batchAuto = await f.commands.executeModelTool('workspace_platform_read', {
    resource: 'products', section: 'automation', productIds: [f.productA.id, f.productB.id, f.productA.id],
  }, {
    adminId: f.admin.id, accountId: f.account.id, instruction: '批量查询商品自动化', requestId: 'r5', traceId: 't5',
  });
  assert.equal((batchAuto.data as Record<string, any>).total, 2);
  assert.equal('attributes' in (batchAuto.data as Record<string, any>).items[0].product, false, 'batch automation product must strip heavy attributes');

  const batchKb = await f.commands.executeModelTool('workspace_platform_read', {
    resource: 'products', section: 'knowledge_base', productIds: [f.productA.id, f.productB.id],
  }, {
    adminId: f.admin.id, accountId: f.account.id, instruction: '批量查询商品知识库', requestId: 'r5b', traceId: 't5b',
  });
  assert.equal((batchKb.data as Record<string, any>).total, 2);

  await assert.rejects(
    () => f.commands.executeModelTool('workspace_platform_read', {
      resource: 'products', section: 'knowledge_base', productIds: [f.productA.id, f.otherProduct.id],
    }, {
      adminId: f.admin.id, accountId: f.account.id, instruction: '越权批量查询知识库', requestId: 'r6b', traceId: 't6b',
    }),
    (err: unknown) => (err as { statusCode?: number; code?: string })?.statusCode === 403 && (err as { code?: string })?.code === 'FORBIDDEN',
  );

  await assert.rejects(
    () => f.commands.executeModelTool('workspace_platform_read', {
      resource: 'products', section: 'automation', productIds: [f.productA.id, f.otherProduct.id],
    }, {
      adminId: f.admin.id, accountId: f.account.id, instruction: '越权批量查询', requestId: 'r6', traceId: 't6',
    }),
    (err: unknown) => (err as { statusCode?: number; code?: string })?.statusCode === 403 && (err as { code?: string })?.code === 'FORBIDDEN',
  );
});

test('Opt 5c: pi_skill_read slices Markdown by heading and returns heading index on miss', async () => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'pi-skill-heading-'));
  const skillSrc = join(fixtureRoot, 'demo-tool');
  const installRoot = join(fixtureRoot, 'installed');
  try {
    const adminId = 'admin-slice';
    mkdirSync(join(skillSrc, 'scripts'), { recursive: true });
    writeFileSync(join(skillSrc, 'SKILL.md'), '---\nname: demo-tool\nversion: 1.0.0\ndescription: Demo skill\n---\n# Demo Tool\n\n## Alpha Command\nUse `demo alpha --flag 1`.\n\n## Beta Command\nUse `demo beta --mode fast`.\n');
    writeFileSync(join(skillSrc, 'scripts', 'main.cjs'), "console.log(JSON.stringify({ code: 0 }));\n");
    const archive = join(fixtureRoot, 'demo-tool.zip');
    await execFile('tar', ['-a', '-c', '-f', archive, '-C', fixtureRoot, 'demo-tool']);

    const manager = new PiSkillManager({ rootDir: installRoot });
    await manager.install({ adminId, source: archive });
    const hit = await manager.executeModelTool('pi_skill_read', { skillId: 'demo-tool', filePath: 'SKILL.md', heading: 'Beta Command' }, {
      adminId, accountId: 'acc-1', instruction: 'read beta', requestId: 'req-1', traceId: 'trc-1',
    });
    assert.equal(hit.content.includes('demo beta --mode fast'), true);
    assert.equal(hit.content.includes('demo alpha'), false);
    assert.equal((hit.data as Record<string, unknown>).headingFound, true);

    const miss = await manager.executeModelTool('pi_skill_read', { skillId: 'demo-tool', filePath: 'SKILL.md', heading: 'NonExistent' }, {
      adminId, accountId: 'acc-1', instruction: 'read missing', requestId: 'req-2', traceId: 'trc-2',
    });
    assert.equal((miss.data as Record<string, unknown>).headingFound, false);
    assert.deepEqual((miss.data as Record<string, unknown>).availableHeadings, ['Demo Tool', 'Alpha Command', 'Beta Command']);
    assert.equal(miss.content.includes('Alpha Command'), true);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('Opt 1 & 2: single-round multi workspace_prepare_write merges into workspace_batch_write, executes sequentially once, and restores runtime context + child fingerprints on continuation', async () => {
  const f = await createFixture();
  const seenSystemMessages: string[][] = [];
  let streamCall = 0;

  const modelClient: ModelClient = {
    async complete() { return { content: 'ok', model: 'mock-model' }; },
    async stream(input) {
      streamCall += 1;
      seenSystemMessages.push(input.messages.filter((m) => m.role === 'system').map((m) => String(m.content)));
      if (streamCall === 1) {
        // Round 1: read products + prepare TWO product_automation_update writes in parallel (plus 1 duplicate to verify dedup)
        return {
          content: '',
          model: 'mock-model',
          toolCalls: [
            {
              id: 'call-read-1',
              type: 'function',
              function: { name: 'workspace_platform_read', arguments: JSON.stringify({ resource: 'products' }) },
            },
            {
              id: 'call-write-a',
              type: 'function',
              function: {
                name: 'workspace_prepare_write',
                arguments: JSON.stringify({
                  operation: 'product_automation_update',
                  productId: f.productA.id,
                  parameters: { productId: f.productA.id, config: { paidAutoDelivery: { enabled: true, couponBatchIds: [f.coupon.id], autoConfirm: true, maxAttempts: 3, retryBackoffSeconds: 30 } } },
                }),
              },
            },
            {
              id: 'call-write-a-dup',
              type: 'function',
              function: {
                name: 'workspace_prepare_write',
                arguments: JSON.stringify({
                  operation: 'product_automation_update',
                  productId: f.productA.id,
                  parameters: { productId: f.productA.id, config: { paidAutoDelivery: { enabled: true, couponBatchIds: [f.coupon.id], autoConfirm: true, maxAttempts: 3, retryBackoffSeconds: 30 } } },
                }),
              },
            },
            {
              id: 'call-write-b',
              type: 'function',
              function: {
                name: 'workspace_prepare_write',
                arguments: JSON.stringify({
                  operation: 'product_automation_update',
                  productId: f.productB.id,
                  parameters: { productId: f.productB.id, config: { paidAutoDelivery: { enabled: true, couponBatchIds: [f.coupon.id], autoConfirm: true, maxAttempts: 3, retryBackoffSeconds: 30 } } },
                }),
              },
            },
          ],
        };
      }
      if (streamCall === 2) {
        // Continuation after batch confirm: try to re-issue productA write to verify child mutationFingerprint idempotency
        return {
          content: '',
          model: 'mock-model',
          toolCalls: [
            {
              id: 'call-write-a-replay',
              type: 'function',
              function: {
                name: 'workspace_prepare_write',
                arguments: JSON.stringify({
                  operation: 'product_automation_update',
                  productId: f.productA.id,
                  parameters: { productId: f.productA.id, config: { paidAutoDelivery: { enabled: true, couponBatchIds: [f.coupon.id], autoConfirm: true, maxAttempts: 3, retryBackoffSeconds: 30 } } },
                }),
              },
            },
          ],
        };
      }
      return { content: '两个商品均已关联卡券并开启自动发货。', model: 'mock-model' };
    },
  };

  const runtime = new PiRuntimeAdapter(f.store, modelClient, {
    model: 'mock-model',
    planExecutionMode: 'autonomous',
    workspaceCommands: f.commands,
  });
  const workspace = new WorkspaceService(f.store, runtime, async () => 'audit-1', f.coupons, f.autoReplyAgentSettings, f.commands);

  const session = await workspace.createSession({ adminId: f.admin.id, accountId: f.account.id, title: '批量优化测试', requestId: 'req-s1', traceId: 'trc-s1' });
  const { run: runView } = await workspace.startRun({
    adminId: f.admin.id,
    accountId: f.account.id,
    sessionId: session.id,
    instruction: '把语音转文本卡券关联到两个商品并开启自动发货',
    requestId: 'req-run-1',
    traceId: 'trc-run-1',
  });

  const waiting = await waitForRunStatus(f.store, f.admin.id, runView.runId, ['waiting_confirmation']);
  const confirmation = await f.store.getWorkspaceConfirmation(f.admin.id, waiting.run.id);
  assert.ok(confirmation, 'expected active confirmation');
  assert.equal(confirmation.action, 'workspace_batch_write');
  const manifestItems = (confirmation.manifest.items as Array<Record<string, unknown>>);
  assert.equal(manifestItems.length, 2, 'duplicate write in same round must be deduplicated to 2 items');

  const confirmed = await workspace.confirmRun({
    adminId: f.admin.id,
    runId: waiting.run.id,
    expectedVersion: confirmation.version,
    requestId: 'req-confirm-1',
    traceId: 'trc-confirm-1',
  });
  assert.equal(confirmed.confirmation.status, 'confirmed');

  // Idempotent same-trace replay must not re-execute
  const replayed = await workspace.confirmRun({
    adminId: f.admin.id,
    runId: waiting.run.id,
    expectedVersion: confirmation.version,
    requestId: 'req-confirm-1-retry',
    traceId: 'trc-confirm-1',
  });
  assert.equal(replayed.confirmation.status, 'confirmed');

  const finished = await waitForRunStatus(f.store, f.admin.id, waiting.run.id, ['succeeded']);
  assert.equal(finished.run.status, 'succeeded');

  // Verify both products persisted paidAutoDelivery enabled
  const autoA = await f.productAutomation.get(f.admin.id, f.productA.id);
  const autoB = await f.productAutomation.get(f.admin.id, f.productB.id);
  assert.equal(autoA.config.paidAutoDelivery.enabled, true);
  assert.equal(autoB.config.paidAutoDelivery.enabled, true);

  // Opt 1 check: continuation system messages contain [WORKSPACE_RUNTIME_CONTEXT] with prior read evidence and completed mutations
  const continuationSystem = seenSystemMessages[1]?.join('\n') ?? '';
  assert.equal(continuationSystem.includes('[WORKSPACE_RUNTIME_CONTEXT]'), true, 'autonomous continuation must inject runtime context');
  assert.equal(continuationSystem.includes('product_automation_update'), true, 'runtime context must include completed mutations');
  assert.equal(continuationSystem.includes('workspace_platform_read'), true, 'runtime context must include prior read evidence');
});

test('Opt 2 failure semantics: batch confirmation enforces agent_settings expectedVersion precheck and marks partial failure as partially_succeeded with retryRun forbidden', async () => {
  const f = await createFixture();
  const runtime = new PiRuntimeAdapter(f.store, { async complete() { return { content: 'ok', model: 'mock-model' }; } }, {
    model: 'mock-model',
    planExecutionMode: 'autonomous',
    workspaceCommands: f.commands,
  });
  const workspace = new WorkspaceService(f.store, runtime, async () => 'audit-1', f.coupons, f.autoReplyAgentSettings, f.commands);

  // 1) Precheck agent_settings_update version conflict before consuming confirmation
  const session1 = await workspace.createSession({ adminId: f.admin.id, accountId: f.account.id, title: '版本冲突测试', requestId: 'req-s2', traceId: 'trc-s2' });
  const created1 = await f.store.createRun({ adminId: f.admin.id, accountId: f.account.id, sessionId: session1.id, instruction: 'batch' });
  const run1 = created1.run;
  const step1 = created1.steps[0]!;
  await f.store.updateRunStep(step1.id, { status: 'waiting_confirmation' });
  await f.store.updateRun(run1.id, { status: 'waiting_confirmation' });
  const conf1 = await f.store.createWorkspaceConfirmation({
    adminId: f.admin.id, runId: run1.id, stepId: step1.id, accountId: f.account.id, requestedBy: f.admin.id,
    action: 'workspace_batch_write', policyRef: 'workspace.batch_write.confirm',
    manifest: { action: 'workspace_batch_write', itemCount: 1 },
    executionPlan: {
      action: 'workspace_batch_write',
      accountId: f.account.id,
      items: [{ action: 'agent_settings_update', executionPlan: { expectedVersion: 999, patch: { autoReplyEnabled: true } }, manifest: { expectedVersion: 999 } }],
    },
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  await assert.rejects(
    () => workspace.confirmRun({ adminId: f.admin.id, runId: run1.id, expectedVersion: conf1.version, requestId: 'req-v', traceId: 'trc-v' }),
    (err: unknown) => (err as { code?: string })?.code === 'VERSION_CONFLICT',
  );
  const conf1After = await f.store.getWorkspaceConfirmation(f.admin.id, run1.id);
  assert.equal(conf1After?.status, 'active', 'version conflict must not consume confirmation');

  // 2) Partial failure (item 1 succeeds, item 2 fails) -> partially_succeeded + retryRun forbidden
  const session2 = await workspace.createSession({ adminId: f.admin.id, accountId: f.account.id, title: '部分失败防重放测试', requestId: 'req-s3', traceId: 'trc-s3' });
  const created2 = await f.store.createRun({ adminId: f.admin.id, accountId: f.account.id, sessionId: session2.id, instruction: 'batch partial' });
  const run2 = created2.run;
  const step2 = created2.steps[0]!;
  await f.store.updateRunStep(step2.id, { status: 'waiting_confirmation' });
  await f.store.updateRun(run2.id, { status: 'waiting_confirmation' });
  const autoPlan = await f.commands.executeModelTool('workspace_prepare_write', {
    operation: 'product_automation_update',
    productId: f.productA.id,
    parameters: { productId: f.productA.id, config: { paidAutoDelivery: { enabled: true, couponBatchIds: [f.coupon.id], autoConfirm: true, maxAttempts: 3, retryBackoffSeconds: 30 } } },
  }, { adminId: f.admin.id, accountId: f.account.id, instruction: '开启商品A自动发货', requestId: 'req-ap', traceId: 'trc-ap' });
  const conf2 = await f.store.createWorkspaceConfirmation({
    adminId: f.admin.id, runId: run2.id, stepId: step2.id, accountId: f.account.id, requestedBy: f.admin.id,
    action: 'workspace_batch_write', policyRef: 'workspace.batch_write.confirm',
    manifest: { action: 'workspace_batch_write', itemCount: 2 },
    executionPlan: {
      action: 'workspace_batch_write',
      accountId: f.account.id,
      items: [
        {
          action: 'product_automation_update',
          mutationFingerprint: 'fp-item-1',
          executionPlan: autoPlan.plan!.executionPlan,
          manifest: autoPlan.plan!.manifest,
        },
        {
          action: 'product_publish',
          mutationFingerprint: 'fp-item-2',
          executionPlan: {},
          manifest: {},
        },
      ],
    },
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  await assert.rejects(
    () => workspace.confirmRun({ adminId: f.admin.id, runId: run2.id, expectedVersion: conf2.version, requestId: 'req-p', traceId: 'trc-p' }),
    (err: unknown) => (err as { code?: string })?.code === 'BATCH_ACTION_UNSUPPORTED',
  );
  const run2After = await f.store.getRun(f.admin.id, run2.id);
  assert.equal(run2After?.run.status, 'partially_succeeded');
  await assert.rejects(
    () => workspace.retryRun({ adminId: f.admin.id, runId: run2.id, requestId: 'req-retry', traceId: 'trc-retry' }),
    (err: unknown) => (err as { code?: string })?.code === 'PARTIAL_BATCH_RETRY_FORBIDDEN',
  );
});

test('Wire compression preserves multi-line NDJSON pi_skill_exec content and only omits exact single-JSON duplicates', () => {
  const line1 = JSON.stringify({ code: 0, data: { total: 1, file_list: [{ fid: 'FID-123456', filename: '语音转文字', padding: 'x'.repeat(500) }] } });
  const line2 = JSON.stringify({ type: 'artifact', code: 0, data: { count: 1, file_path: '/tmp/result.jsonl' } });
  const ndjsonWire = serializeToolResultForModel('pi_skill_exec', {
    ok: true,
    kind: 'read',
    title: 'skill | search',
    summary: 'Skill execution complete',
    content: `${line1}\n${line2}`,
    data: { code: 0, parsed: JSON.parse(line2), status: 'succeeded' },
  });
  assert.equal(ndjsonWire.includes('FID-123456'), true, 'NDJSON multi-line stdout must never drop earlier result lines containing IDs');

  const singleObj = { code: 0, data: { share_url: 'https://example.test/s/abc', padding: 'y'.repeat(550) } };
  const singleWire = serializeToolResultForModel('pi_skill_exec', {
    ok: true,
    kind: 'read',
    title: 'skill | share',
    summary: 'Skill execution complete',
    content: JSON.stringify(singleObj),
    data: { code: 0, parsed: singleObj, status: 'succeeded' },
  });
  const parsedWire = JSON.parse(singleWire) as Record<string, unknown>;
  assert.equal('content' in parsedWire, false, 'exact single-JSON duplicate should still be omitted to save tokens');
  assert.equal(singleWire.includes('https://example.test/s/abc'), true);
});

test('coupon_update deep NO_CHANGES prevents duplicate textContent confirmation without leaking plaintext, and coupon_bind resolves readable batchLabel/productTitle with strict account isolation', async () => {
  const f = await createFixture();
  const baseInput = { adminId: f.admin.id, accountId: f.account.id, instruction: '更新卡券', requestId: 'req-cu', traceId: 'trc-cu' };

  // Identical textContent -> NO_CHANGES, and plaintext must never appear in response
  const sameContent = await f.commands.executeModelTool('workspace_prepare_write', {
    operation: 'coupon_update',
    parameters: { batchId: f.coupon.id, patch: { metadata: { textContent: 'https://example.com/secret-share-content-12345' } } },
  }, baseInput);
  assert.equal(sameContent.kind, 'read');
  assert.equal((sameContent.data as Record<string, unknown>).noChanges, true);
  assert.equal(JSON.stringify(sameContent).includes('secret-share-content-12345'), false, 'NO_CHANGES must not leak coupon plaintext');

  // Modified textContent -> write_plan with readable batchLabel
  const diffContent = await f.commands.executeModelTool('workspace_prepare_write', {
    operation: 'coupon_update',
    parameters: { batchId: f.coupon.id, patch: { metadata: { textContent: 'https://example.com/updated-share-99999' } } },
  }, baseInput);
  assert.equal(diffContent.kind, 'write_plan');
  assert.equal(diffContent.plan?.manifest.batchLabel, '语音转文本');
  assert.equal(JSON.stringify(diffContent.plan?.manifest).includes('updated-share-99999'), false, 'confirmation manifest must not expose plaintext textContent');
  assert.equal(diffContent.content.includes('updated-share-99999'), false, 'tool text summary must not expose plaintext textContent');

  // coupon_bind -> manifest carries readable batchLabel & productTitle
  const bindPlan = await f.commands.executeModelTool('workspace_prepare_write', {
    operation: 'coupon_bind',
    parameters: { batchId: f.coupon.id, productId: f.productA.id },
  }, baseInput);
  assert.equal(bindPlan.kind, 'write_plan');
  assert.equal(bindPlan.plan?.manifest.batchLabel, '语音转文本');
  assert.equal(bindPlan.plan?.manifest.productTitle, '语音转文字工具 A');
  assert.equal(bindPlan.plan?.summary.includes('语音转文字工具 A'), true);

  // Cross-account coupon_bind must fail closed with 403 FORBIDDEN
  await assert.rejects(
    () => f.commands.executeModelTool('workspace_prepare_write', {
      operation: 'coupon_bind',
      parameters: { batchId: f.coupon.id, productId: f.otherProduct.id },
    }, baseInput),
    (err: unknown) => (err as { statusCode?: number; code?: string })?.statusCode === 403 && (err as { code?: string })?.code === 'FORBIDDEN',
  );
});
