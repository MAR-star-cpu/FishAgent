import crypto from 'node:crypto';
import { createApp } from './app.js';
import { loadConfig, validateProductionConfig } from './config.js';
import { InboundInboxWorker } from './inbound-inbox-worker.js';
import { ConversationSyncWorker } from './conversation-sync-worker.js';
import { RecordRetentionWorker } from './record-retention-worker.js';
import { RECORD_RETENTION_DAYS } from './record-retention-policy.js';
import { ProductAutomationOrderRefreshWorker } from './product-automation-order-worker.js';
import { ProductAutomationReminderWorker } from './product-automation-reminder-worker.js';
import { AccountRiskAlertWorker } from './account-risk-alert-worker.js';
import { AutoListingGenerationWorker } from './auto-listing-worker.js';

const config = loadConfig();
try {
  validateProductionConfig(config);
} catch (error) {
  console.error(`refusing to start worker in production: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const runtime = createApp(config, { verificationRecoveryOwner: false,
  imOwnerUrl: process.env.XIANYU_IM_OWNER_URL?.trim() || `http://127.0.0.1:${config.port}` });
const workerId = `inbound-inbox:${process.pid}:${crypto.randomUUID()}`;
const recordCleanupPollMs = positiveNumber(process.env.RECORD_CLEANUP_POLL_MS, 60_000);
const recordCleanupBatchSize = positiveNumber(process.env.RECORD_CLEANUP_BATCH_SIZE, 10_000);
const worker = new InboundInboxWorker(runtime.store, runtime.xianyuIm, {
  workerId,
  batchSize: Number(process.env.INBOUND_INBOX_BATCH_SIZE ?? 10),
  leaseMs: Number(process.env.INBOUND_INBOX_LEASE_MS ?? 120_000),
  pollMs: Number(process.env.INBOUND_INBOX_POLL_MS ?? 1_000),
  maxAttempts: Number(process.env.INBOUND_INBOX_MAX_ATTEMPTS ?? 5),
});
const recordRetentionWorker = new RecordRetentionWorker(runtime.store, {
  pollMs: recordCleanupPollMs,
  batchSize: recordCleanupBatchSize,
  // Stage 7 D-18: the message pass archives expired messages to object
  // storage before deleting them; its failure never blocks quarantine/audit.
  messageRetention: (now) => runtime.messageRetention.archiveExpired(now),
  onError: (error) => console.error('record retention cleanup failed', error),
});
const conversationSyncWorker = new ConversationSyncWorker(runtime.store, runtime.messages, (adminId, accountId, conversationId, limit) => runtime.xianyuIm.listRemoteMessageRefs(adminId, accountId, conversationId, limit), {
  enabled: process.env.CONVERSATION_SYNC_WORKER_ENABLED?.trim().toLowerCase() !== 'false',
  recentConversations: positiveNumber(process.env.CONVERSATION_SYNC_RECENT_CONVERSATIONS, 20),
  remoteMessageLimit: positiveNumber(process.env.CONVERSATION_SYNC_REMOTE_MESSAGE_LIMIT, 100),
  messageCompareIntervalMs: positiveNumber(process.env.CONVERSATION_SYNC_MESSAGE_COMPARE_INTERVAL_MS, 24 * 60 * 60 * 1000),
  onError: (error) => console.error('conversation sync worker poll failed', error),
});
const outcomeReviewWorkerId = `outcome-review:${process.pid}:${crypto.randomUUID()}`;
const outcomeReviewWorker = config.autoReplyOutcomeReviewWorkerEnabled
  ? runtime.autoReplyRepair.createOutcomeReviewWorker({
      workerId: outcomeReviewWorkerId,
      batchSize: config.autoReplyOutcomeReviewWorkerBatchSize,
      leaseSeconds: config.autoReplyOutcomeReviewWorkerLeaseSeconds,
      pollMs: config.autoReplyOutcomeReviewWorkerPollMs,
      onError: (error) => console.error('outcome review worker poll failed', error),
    })
  : undefined;
const productAutomationReminderWorker = new ProductAutomationReminderWorker(runtime.store, runtime.productAutomationWorker, {
  enabled: process.env.PRODUCT_AUTOMATION_REVIEW_REMINDER_WORKER_ENABLED?.trim().toLowerCase() !== 'false',
  pollMs: positiveNumber(process.env.PRODUCT_AUTOMATION_REVIEW_REMINDER_WORKER_POLL_MS, 60_000),
  onError: (error) => console.error('product automation reminder worker poll failed', error),
});
const productAutomationOrderRefreshWorker = new ProductAutomationOrderRefreshWorker(runtime.store, (input) => runtime.orders.refresh(input), {
  enabled: process.env.PRODUCT_AUTOMATION_ORDER_REFRESH_WORKER_ENABLED?.trim().toLowerCase() !== 'false',
  pollMs: Math.max(300_000, positiveNumber(process.env.PRODUCT_AUTOMATION_ORDER_REFRESH_WORKER_POLL_MS, 300_000)),
  pageSize: positiveNumber(process.env.PRODUCT_AUTOMATION_ORDER_REFRESH_PAGE_SIZE, 100),
  maxPages: positiveNumber(process.env.PRODUCT_AUTOMATION_ORDER_REFRESH_MAX_PAGES, 20),
  onError: (error) => console.error('product automation order refresh worker poll failed', error),
});
const accountRiskAlertWorker = new AccountRiskAlertWorker(runtime.store, (error) => console.error('account risk alert worker poll failed', error));
const autoListingGenerationWorker = new AutoListingGenerationWorker(runtime.store, runtime.autoListing, {
  enabled: process.env.AUTO_LISTING_GENERATION_WORKER_ENABLED?.trim().toLowerCase() !== 'false',
  pollMs: positiveNumber(process.env.AUTO_LISTING_GENERATION_WORKER_POLL_MS, 10_000),
  batchSize: positiveNumber(process.env.AUTO_LISTING_GENERATION_WORKER_BATCH_SIZE, 5),
  onError: (error) => console.error('auto listing generation worker poll failed', error),
});
console.log(`xianyu-agent-worker started; redis=${config.redisUrl ?? 'not_configured'} workerId=${workerId} repairMode=${runtime.autoReplyRepair.currentMode} recordRetentionDays=${RECORD_RETENTION_DAYS} messageRetentionDays=${config.messageRetentionDays} recordCleanupPollMs=${recordCleanupPollMs} recordCleanupBatchSize=${recordCleanupBatchSize} outcomeReviewWorker=${outcomeReviewWorker ? 'enabled' : 'disabled'} productAutomationOrderRefreshWorker=${productAutomationOrderRefreshWorker ? 'enabled' : 'disabled'} productAutomationReminderWorker=${productAutomationReminderWorker ? 'enabled' : 'disabled'} conversationSyncWorker=${process.env.CONVERSATION_SYNC_WORKER_ENABLED?.trim().toLowerCase() !== 'false' ? 'enabled' : 'disabled'}`);
worker.start();
recordRetentionWorker.start();
conversationSyncWorker.start();
outcomeReviewWorker?.start();
productAutomationOrderRefreshWorker.start();
runtime.paymentEventWorker.start();
accountRiskAlertWorker.start();
productAutomationReminderWorker.start();
autoListingGenerationWorker.start();
const shutdown = (signal: string) => {
  void (async () => {
    await outcomeReviewWorker?.stop();
    await recordRetentionWorker.stop();
    await conversationSyncWorker.stop();
    await productAutomationOrderRefreshWorker.stop();
    await runtime.paymentEventWorker.stop();
    await accountRiskAlertWorker.stop();
    await productAutomationReminderWorker.stop();
    await autoListingGenerationWorker.stop();
    await worker.stop();
    await runtime.modelProviderRuntime.close();
    await runtime.accountProxy.close();
    await runtime.xianyuIm.close();
    await runtime.redisRealtime?.close();
    await runtime.verificationRecoveryBridge?.close();
    const close = (runtime.store as typeof runtime.store & { close?: () => Promise<void> }).close;
    if (close) await close.call(runtime.store);
    console.log(`worker received ${signal}, exiting`);
    process.exit(0);
  })().catch((error) => { console.error(error); process.exit(1); });
};
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
