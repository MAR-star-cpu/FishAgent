import { verifyMessageIdentities } from './review-message-identities.js';
import { XianyuImService } from '../src/xianyu-im-service.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { PostgresStore } from '../src/store-postgres.js';
import { MemoryObjectStorage } from '../src/object-storage.js';
import type { ObjectStorage } from '../src/object-storage.js';
import { ProductService, ServiceError } from '../src/services.js';
import { ProductPublishService } from '../src/product-publish.js';
import type { MtopResult, XianyuMtopClient } from '../src/xianyu-mtop.js';
import type { ModelClient } from '../src/model-client.js';
import { AUTO_LISTING_DAILY_LIMIT, ListingDraftService } from '../src/auto-listing.js';
import { MessageService, SYNC_DELETED_MISSING_THRESHOLD } from '../src/messages.js';
import { ConversationSyncWorker } from '../src/conversation-sync-worker.js';
import { MessageRetentionService } from '../src/message-retention.js';
import { RecordRetentionWorker } from '../src/record-retention-worker.js';
import { messageRetentionCutoff, messageRetentionDays } from '../src/record-retention-policy.js';
import { maskApiKey, OpenAISettingsService } from '../src/openai-settings.js';
import { ApiKeyCredentialService } from '../src/credential-store.js';
import { PUBLISH_IDEMPOTENCY_LEASE_MS, PUBLISH_IDEMPOTENCY_TTL_MS, publishRequestFingerprint } from '../src/publish-idempotency.js';

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DAY_START = Date.parse('2026-12-26T08:00:00.000Z');

const ok = (response: Record<string, unknown>): MtopResult => ({ success: true, accountInvalid: false, cookieHeader: 'redacted', response });

function modelClient(content: string): ModelClient {
  return { model: 'model-x', async complete() { return { content, model: 'model-x' }; } } as unknown as ModelClient;
}

const GOOD_COPY = JSON.stringify({
  title: '索尼 WH-1000XM5 黑色耳机',
  sellingPoints: ['9成新，无维修', '带原装盒', '续航正常'],
  description: '商品概况：索尼 WH-1000XM5 黑色，9成新。\n成色与瑕疵：轻微使用痕迹，无维修。\n配件清单：原装盒、充电线。\n适用场景：通勤、办公。\n发货与售后：当天发货。',
  priceMinor: 150000,
  priceReason: '参考价中位数 150000 分，用户区间内',
});

function rejectsWithCode(promise: Promise<unknown>, code: string, statusCode?: number) {
  return assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ServiceError, `expected ServiceError, got ${String(error)}`);
    assert.equal(error.code, code);
    if (statusCode !== undefined) assert.equal(error.statusCode, statusCode);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Publish fixture (stage 5 pattern) — `failFirstPublish` makes the first
// MTOP publish call throw so the unknown-outcome / lease path is testable.
// ---------------------------------------------------------------------------

interface PublishFixture {
  store: MemoryStore;
  service: ListingDraftService;
  adminId: string;
  accountId: string;
  publishCalls: { count: number; itemIds: string[] };
  now: { current: number };
}

async function publishFixture(options: { failFirstPublish?: boolean; failAudit?: boolean; rejectFirst?: string } = {}): Promise<PublishFixture> {
  const { failFirstPublish = false, failAudit = false } = options;
  const store = new MemoryStore();
  const storage = new MemoryObjectStorage();
  // Stage 7 review R2: only the post-publish audit event fails — draft
  // creation / generation audits still succeed, so the fixture can reach
  // publish() with a broken bookkeeping step.
  const audit = async (input?: { action?: string }) => {
    if (failAudit && input?.action === 'listing.draft.published') throw new Error('AUDIT_DOWN');
    return 'audit-1';
  };
  const products = new ProductService(store, audit);
  const publishCalls = { count: 0, itemIds: [] as string[] };
  const xianyu = {
    async uploadChatImage() { return { success: true, accountInvalid: false, cookieHeader: 'redacted', url: 'https://img.example/1.jpg', width: 800, height: 600 }; },
    async callApi(_adminId: string, _accountId: string, api: string) {
      if (api === 'mtop.taobao.idle.kgraph.property.recommend') return ok({ data: { categoryPredictResult: { catId: 'cat-1', catName: '耳机', channelCatId: 'channel-1' }, cardList: [] } });
      publishCalls.count += 1;
      if (options.rejectFirst && publishCalls.count === 1) return { success: false, errorCode: options.rejectFirst, accountInvalid: false, cookieHeader: '' };
      if (failFirstPublish && publishCalls.count === 1) throw new Error('MTOP_DOWN');
      const itemId = `item-${publishCalls.count}`;
      publishCalls.itemIds.push(itemId);
      return ok({ data: { itemId } });
    },
  } as unknown as XianyuMtopClient;
  const publisher = new ProductPublishService(xianyu, products, async () => undefined, audit);
  const admin = await store.createAdmin({ email: `stage7-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 7' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage7-${Date.now()}-${Math.random()}` });
  const now = { current: DAY_START };
  const service = new ListingDraftService(
    store,
    products,
    publisher,
    async () => modelClient(GOOD_COPY),
    audit,
    storage,
    () => now.current,
  );
  return { store, service, adminId: admin.id, accountId: account.id, publishCalls, now };
}

function req(fixtureValue: PublishFixture) {
  return { adminId: fixtureValue.adminId, requestId: 'stage7', traceId: 'stage7' };
}

async function generatedDraft(fixtureValue: PublishFixture) {
  const { draft } = await fixtureValue.service.generate({
    ...req(fixtureValue),
    accountId: fixtureValue.accountId,
    promptText: '9成新索尼 WH-1000XM5 黑色，带原装盒，无维修，急出',
    imageMode: 'own',
    referencePriceMinor: 150000,
    images: [{ filename: 'sony.jpg', contentType: 'image/jpeg', dataBase64: TINY_PNG_BASE64 }],
  });
  const processed = await fixtureValue.service.processGeneration(draft.id);
  assert.equal(processed.status, 'draft');
  return processed;
}

test('stage7 N-1: same key + same params replays the first result without a second publish', async () => {
  const value = await publishFixture();
  const draft = await generatedDraft(value);
  const first = await value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-repeat-1' });
  assert.equal(first.itemId, 'item-1');
  assert.equal(first.idempotencyKey, 'key-repeat-1');
  assert.equal(first.replayed, undefined);
  assert.equal(value.publishCalls.count, 1);
  const replayed = await value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-repeat-1' });
  assert.equal(replayed.itemId, 'item-1');
  assert.equal(replayed.productId, first.productId);
  assert.equal(replayed.replayed, true);
  // Stage 7 review N-1: a replay returns the published draft, not the
  // pre-publish snapshot (status 'draft').
  assert.equal(replayed.draft.status, 'published');
  assert.equal(replayed.draft.externalProductRef, 'item-1');
  assert.equal(value.publishCalls.count, 1);
  // A server-generated key behaves the same: reuse the returned key to replay.
  const draft2 = await generatedDraft(value);
  value.now.current += 61_000;
  const generated = await value.service.publish({ ...req(value), draftId: draft2.id });
  assert.match(generated.idempotencyKey, /^auto-listing-publish-/);
  const replayed2 = await value.service.publish({ ...req(value), draftId: draft2.id, idempotencyKey: generated.idempotencyKey });
  assert.equal(replayed2.itemId, generated.itemId);
  assert.equal(replayed2.replayed, true);
  assert.equal(replayed2.draft.status, 'published');
  assert.equal(value.publishCalls.count, 2);
});

test('stage7 N-1: concurrent submits with one key publish once; the loser gets IDEMPOTENCY_IN_PROGRESS', async () => {
  const value = await publishFixture();
  const draft = await generatedDraft(value);
  const settled = await Promise.allSettled([
    value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-race-1' }),
    value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-race-1' }),
  ]);
  const fulfilled = settled.filter((result) => result.status === 'fulfilled');
  const rejected = settled.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  const reason = (rejected[0] as PromiseRejectedResult).reason as ServiceError;
  assert.ok(reason instanceof ServiceError);
  assert.equal(reason.code, 'IDEMPOTENCY_IN_PROGRESS');
  assert.equal(reason.statusCode, 409);
  assert.equal(value.publishCalls.count, 1);
});

test('stage7 N-1: same key + different params conflicts instead of publishing', async () => {
  const value = await publishFixture();
  const draft = await generatedDraft(value);
  const first = await value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-conflict-1' });
  assert.equal(first.itemId, 'item-1');
  await rejectsWithCode(
    value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-conflict-1', confirmPriceDeviation: true }),
    'IDEMPOTENCY_CONFLICT', 409,
  );
  assert.equal(value.publishCalls.count, 1);
  await rejectsWithCode(
    value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'bad key!' }),
    'VALIDATION_FAILED', 422,
  );
});

test('stage7 N-1: a guard failure marks the key failed, so the same key retries after the interval', async () => {
  const value = await publishFixture();
  const first = await generatedDraft(value);
  await value.service.publish({ ...req(value), draftId: first.id });
  const second = await generatedDraft(value);
  await rejectsWithCode(
    value.service.publish({ ...req(value), draftId: second.id, idempotencyKey: 'key-guard-retry' }),
    'PUBLISH_TOO_SOON', 409,
  );
  assert.equal(value.publishCalls.count, 1);
  value.now.current += 61_000;
  const retried = await value.service.publish({ ...req(value), draftId: second.id, idempotencyKey: 'key-guard-retry' });
  assert.equal(retried.itemId, 'item-2');
  assert.equal(value.publishCalls.count, 2);
});

test('unknown MTOP outcome blocks the draft even with another key and after lease/TTL expiry', async () => {
  const value = await publishFixture({ failFirstPublish: true });
  const draft = await generatedDraft(value);
  const publish = (idempotencyKey: string) => value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey });
  await rejectsWithCode(publish('key-lease-1'), 'PUBLISH_OUTCOME_UNKNOWN', 409);
  assert.equal((await value.service.getDraft({ adminId: value.adminId, draftId: draft.id })).draft.status, 'publish_unknown');
  await rejectsWithCode(publish('key-lease-1'), 'PUBLISH_OUTCOME_UNKNOWN', 409);
  await rejectsWithCode(publish('key-new-2'), 'PUBLISH_OUTCOME_UNKNOWN', 409);
  value.now.current += PUBLISH_IDEMPOTENCY_TTL_MS + PUBLISH_IDEMPOTENCY_LEASE_MS;
  await rejectsWithCode(publish('key-lease-1'), 'PUBLISH_OUTCOME_UNKNOWN', 409);
  await rejectsWithCode(publish('key-new-3'), 'PUBLISH_OUTCOME_UNKNOWN', 409);
  assert.equal(value.publishCalls.count, 1);
});

test('stage7 N-1: store-level claim state machine (claimed / in_progress / conflict / replay / failed / reclaim / TTL expiry)', async () => {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: `stage7-claim-${Date.now()}@example.com`, passwordHash: 'hash', displayName: 'Stage 7 Claim' });
  const claim = (draftId: string, key: string, fingerprint: string, now: string) => store.claimListingPublishIdempotency({ adminId: admin.id, draftId, idempotencyKey: key, requestFingerprint: fingerprint, leaseMs: PUBLISH_IDEMPOTENCY_LEASE_MS, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now });
  const t0 = new Date(DAY_START).toISOString();
  const fp = publishRequestFingerprint({});
  assert.equal((await claim('draft-a', 'key-a', fp, t0)).outcome, 'claimed');
  assert.equal((await claim('draft-a', 'key-a', fp, t0)).outcome, 'in_progress');
  assert.equal((await claim('draft-a', 'key-a', publishRequestFingerprint({ confirmPriceDeviation: true }), t0)).outcome, 'conflict');
  const result = { productId: 'p-1', itemId: 'item-1', itemUrl: 'https://www.goofish.com/item?id=item-1', priceMinor: 150000, imageCount: 1 };
  await store.completeListingPublishIdempotency({ adminId: admin.id, draftId: 'draft-a', idempotencyKey: 'key-a', result, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now: t0 });
  const replay = await claim('draft-a', 'key-a', fp, t0);
  assert.equal(replay.outcome, 'replay');
  assert.deepEqual(replay.record.result, result);
  assert.equal((await claim('draft-a', 'key-a', publishRequestFingerprint({ location: '上海' }), t0)).outcome, 'conflict');
  // A completed key past its 24h TTL is a new execution, not a replay.
  assert.equal((await claim('draft-a', 'key-a', fp, new Date(DAY_START + PUBLISH_IDEMPOTENCY_TTL_MS + 1000).toISOString())).outcome, 'claimed');
  // Failed keys are immediately reclaimable.
  assert.equal((await claim('draft-b', 'key-b', fp, t0)).outcome, 'claimed');
  await store.failListingPublishIdempotency({ adminId: admin.id, draftId: 'draft-b', idempotencyKey: 'key-b' });
  assert.equal((await claim('draft-b', 'key-b', fp, t0)).outcome, 'claimed');
  // An in-progress key past its 5-minute lease is reclaimable.
  assert.equal((await claim('draft-c', 'key-c', fp, t0)).outcome, 'claimed');
  assert.equal((await claim('draft-c', 'key-c', fp, new Date(DAY_START + PUBLISH_IDEMPOTENCY_LEASE_MS + 1000).toISOString())).outcome, 'claimed');
});

test('stage7 N-2: omitted vs explicitly-the-same effective values hash identically (no false conflict)', async () => {
  const value = await publishFixture();
  const draft = await generatedDraft(value);
  const first = await value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-n2-1' });
  assert.equal(first.itemId, 'item-1');
  // Same effective request spelled out explicitly: the draft's category,
  // the default postage mode ('free'), and a location value the publisher
  // ignores (the draft prompt location is used instead). Before the fix
  // this was a 409 IDEMPOTENCY_CONFLICT; now it replays.
  const replayed = await value.service.publish({
    ...req(value), draftId: draft.id, idempotencyKey: 'key-n2-1',
    categoryCode: draft.categoryCode, postageMode: 'free', location: '上海',
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.itemId, 'item-1');
  assert.equal(value.publishCalls.count, 1);
  // A genuinely different effective category still conflicts.
  await rejectsWithCode(
    value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-n2-1', categoryCode: `${draft.categoryCode ?? 'cat'}-other` }),
    'IDEMPOTENCY_CONFLICT', 409,
  );
  assert.equal(value.publishCalls.count, 1);
});

test('stage7 R2: a failing post-publish audit does not report the successful publish as failed', async () => {
  const value = await publishFixture({ failAudit: true });
  const draft = await generatedDraft(value);
  const first = await value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-r2-audit' });
  assert.equal(first.itemId, 'item-1');
  assert.equal(first.idempotencyKey, 'key-r2-audit');
  assert.equal(first.replayed, undefined);
  assert.equal(value.publishCalls.count, 1);
  assert.equal((await value.service.getDraft({ adminId: value.adminId, draftId: draft.id })).draft.status, 'published');
  // The complete step still ran, so the same key replays normally.
  const replayed = await value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-r2-audit' });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.itemId, 'item-1');
  assert.equal(value.publishCalls.count, 1);
});

test('stage7 R2: a failing idempotency complete still returns the successful publish; later retries hit the documented degradation', async () => {
  const value = await publishFixture();
  const draft = await generatedDraft(value);
  value.store.completeListingPublishIdempotency = async () => { throw new Error('IDEMPOTENCY_COMPLETE_DOWN'); };
  const first = await value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-r2-complete' });
  assert.equal(first.itemId, 'item-1');
  assert.equal(first.replayed, undefined);
  assert.equal(value.publishCalls.count, 1);
  assert.equal((await value.service.getDraft({ adminId: value.adminId, draftId: draft.id })).draft.status, 'published');
  // The key is still in_progress (complete failed), so an immediate retry
  // is refused while the lease runs.
  await rejectsWithCode(
    value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-r2-complete' }),
    'IDEMPOTENCY_IN_PROGRESS', 409,
  );
  assert.equal(value.publishCalls.count, 1);
  // Past the lease the key is reclaimable, but the draft is already
  // published: the retry reports DRAFT_ALREADY_PUBLISHED instead of
  // replaying. Accepted degradation (review R2) — the client already
  // holds the first result from the successful call above.
  value.now.current += PUBLISH_IDEMPOTENCY_LEASE_MS + 60_000;
  await rejectsWithCode(
    value.service.publish({ ...req(value), draftId: draft.id, idempotencyKey: 'key-r2-complete' }),
    'DRAFT_ALREADY_PUBLISHED', 409,
  );
  assert.equal(value.publishCalls.count, 1);
});

// ---------------------------------------------------------------------------
// R1: Postgres claim through a fake pool with real Postgres abort semantics
// ---------------------------------------------------------------------------
//
// No real PostgreSQL is available in this sandbox (no server, no Docker),
// so the PG claim is covered with a fake pool that enforces the two
// Postgres rules the old code violated: a failed statement aborts the
// transaction (any later statement in it gets 25P02), and a duplicate
// plain INSERT gets 23505. `ON CONFLICT DO NOTHING` never raises either.
// If the claim ever regressed to the bare INSERT, the concurrency test
// below would fail with 25P02 instead of returning `in_progress`.
// Real-Postgres concurrent-claim verification + migration 088/089 replay
// are still pending in a real environment (see the verify log).

interface FakePgRow {
  id: string;
  admin_id: string;
  draft_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  status: string;
  result: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

function fakePgPool() {
  const table = new Map<string, FakePgRow>();
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const key = (draftId: string, idempotencyKey: string) => `${draftId}:${idempotencyKey}`;
  const makeClient = () => {
    let aborted = false;
    return {
      release() { /* no-op */ },
      async query(sql: string, params: unknown[] = []) {
        queries.push({ sql, params });
        if (aborted && !/^\s*rollback/i.test(sql)) {
          const error = new Error('current transaction is aborted, commands ignored until end of transaction block') as Error & { code: string };
          error.code = '25P02';
          throw error;
        }
        if (/^\s*begin/i.test(sql) || /^\s*commit/i.test(sql)) { aborted = false; return { rows: [] }; }
        if (/^\s*rollback/i.test(sql)) { aborted = false; return { rows: [] }; }
        if (/^\s*set local/i.test(sql)) return { rows: [] };
        if (/insert into products\.listing_publish_idempotency/i.test(sql)) {
          const rowKey = key(String(params[2]), String(params[3]));
          if (/on conflict \(draft_id, idempotency_key\) do nothing/i.test(sql)) {
            if (table.has(rowKey)) return { rows: [] };
            const row: FakePgRow = { id: String(params[0]), admin_id: String(params[1]), draft_id: String(params[2]), idempotency_key: String(params[3]), request_fingerprint: String(params[4]), status: 'in_progress', result: null, created_at: String(params[6]), updated_at: String(params[6]), expires_at: String(params[5]) };
            table.set(rowKey, row);
            return { rows: [{ ...row }] };
          }
          // Bare INSERT (the pre-fix shape): a duplicate aborts the txn.
          if (table.has(rowKey)) {
            aborted = true;
            const error = new Error('duplicate key value violates unique constraint "listing_publish_idempotency_draft_key_unique"') as Error & { code: string };
            error.code = '23505';
            throw error;
          }
          const row: FakePgRow = { id: String(params[0]), admin_id: String(params[1]), draft_id: String(params[2]), idempotency_key: String(params[3]), request_fingerprint: String(params[4]), status: 'in_progress', result: null, created_at: String(params[6]), updated_at: String(params[6]), expires_at: String(params[5]) };
          table.set(rowKey, row);
          return { rows: [{ ...row }] };
        }
        if (/select \* from products\.listing_publish_idempotency/i.test(sql)) {
          const row = table.get(key(String(params[0]), String(params[1])));
          return { rows: row ? [{ ...row }] : [] };
        }
        if (/update products\.listing_publish_idempotency/i.test(sql)) {
          const row = [...table.values()].find((candidate) => candidate.id === String(params[0]) && candidate.admin_id === String(params[1]));
          if (!row) return { rows: [] };
          row.request_fingerprint = String(params[2]);
          row.status = 'in_progress';
          row.result = null;
          row.expires_at = String(params[3]);
          row.updated_at = String(params[4]);
          return { rows: [{ ...row }] };
        }
        throw new Error(`fakePgPool: unexpected SQL: ${sql.slice(0, 120)}`);
      },
    };
  };
  const pool = {
    connect: async () => makeClient(),
    // complete/fail use pool.query directly (no explicit transaction).
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      if (/update products\.listing_publish_idempotency/i.test(sql) && /status='completed'/i.test(sql)) {
        const row = [...table.values()].find((candidate) => candidate.draft_id === String(params[0]) && candidate.idempotency_key === String(params[1]) && candidate.admin_id === String(params[2]) && candidate.status === 'in_progress');
        if (!row) return { rows: [] };
        row.status = 'completed';
        row.result = JSON.parse(String(params[3])) as Record<string, unknown>;
        row.expires_at = String(params[4]);
        row.updated_at = String(params[5]);
        return { rows: [{ ...row }] };
      }
      if (/update products\.listing_publish_idempotency/i.test(sql) && /status='failed'/i.test(sql)) {
        const row = [...table.values()].find((candidate) => candidate.draft_id === String(params[0]) && candidate.idempotency_key === String(params[1]) && candidate.admin_id === String(params[2]) && candidate.status === 'in_progress');
        if (!row) return { rows: [] };
        row.status = 'failed';
        return { rows: [{ ...row }] };
      }
      throw new Error(`fakePgPool: unexpected pool SQL: ${sql.slice(0, 120)}`);
    },
  };
  return { pool, queries, table };
}

function pgClaimStore() {
  const { pool, queries, table } = fakePgPool();
  const store = Object.create(PostgresStore.prototype) as PostgresStore;
  (store as unknown as { pool: unknown }).pool = pool;
  return { store, queries, table };
}

test('stage7 R1 (PG): concurrent claims on one key via ON CONFLICT DO NOTHING — one claimed, one in_progress, no 23505/25P02', async () => {
  const { store, queries } = pgClaimStore();
  const adminId = 'admin-pg-race';
  const t0 = new Date(DAY_START).toISOString();
  const fp = publishRequestFingerprint({});
  const settled = await Promise.allSettled([
    store.claimListingPublishIdempotency({ adminId, draftId: 'draft-pg', idempotencyKey: 'key-pg-race', requestFingerprint: fp, leaseMs: PUBLISH_IDEMPOTENCY_LEASE_MS, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now: t0 }),
    store.claimListingPublishIdempotency({ adminId, draftId: 'draft-pg', idempotencyKey: 'key-pg-race', requestFingerprint: fp, leaseMs: PUBLISH_IDEMPOTENCY_LEASE_MS, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now: t0 }),
  ]);
  assert.deepEqual(settled.map((result) => result.status), ['fulfilled', 'fulfilled']);
  const outcomes = settled.map((result) => (result as PromiseFulfilledResult<{ outcome: string }>).value.outcome).sort();
  assert.deepEqual(outcomes, ['claimed', 'in_progress']);
  // The claim issued an ON CONFLICT DO NOTHING insert (never a bare one),
  // and no statement ever raised 23505/25P02.
  const inserts = queries.filter((entry) => /insert into products\.listing_publish_idempotency/i.test(entry.sql));
  assert.equal(inserts.length, 2);
  for (const entry of inserts) assert.match(entry.sql, /on conflict \(draft_id, idempotency_key\) do nothing/i);
  assert.equal(queries.filter((entry) => /^\s*rollback/i.test(entry.sql)).length, 0);
});

test('stage7 R1 (PG): claim state machine through the PG store (replay / conflict / failed reclaim / TTL + lease expiry)', async () => {
  const { store } = pgClaimStore();
  const adminId = 'admin-pg-claim';
  const claim = (draftId: string, key: string, fingerprint: string, now: string) => store.claimListingPublishIdempotency({ adminId, draftId, idempotencyKey: key, requestFingerprint: fingerprint, leaseMs: PUBLISH_IDEMPOTENCY_LEASE_MS, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now });
  const t0 = new Date(DAY_START).toISOString();
  const fp = publishRequestFingerprint({});
  assert.equal((await claim('draft-a', 'key-a', fp, t0)).outcome, 'claimed');
  assert.equal((await claim('draft-a', 'key-a', fp, t0)).outcome, 'in_progress');
  assert.equal((await claim('draft-a', 'key-a', publishRequestFingerprint({ confirmPriceDeviation: true }), t0)).outcome, 'conflict');
  const result = { productId: 'p-1', itemId: 'item-1', itemUrl: 'https://www.goofish.com/item?id=item-1', priceMinor: 150000, imageCount: 1 };
  await store.completeListingPublishIdempotency({ adminId, draftId: 'draft-a', idempotencyKey: 'key-a', result, ttlMs: PUBLISH_IDEMPOTENCY_TTL_MS, now: t0 });
  const replay = await claim('draft-a', 'key-a', fp, t0);
  assert.equal(replay.outcome, 'replay');
  assert.deepEqual(replay.record.result, result);
  assert.equal((await claim('draft-a', 'key-a', publishRequestFingerprint({ location: '上海' }), t0)).outcome, 'conflict');
  assert.equal((await claim('draft-a', 'key-a', fp, new Date(DAY_START + PUBLISH_IDEMPOTENCY_TTL_MS + 1000).toISOString())).outcome, 'claimed');
  assert.equal((await claim('draft-b', 'key-b', fp, t0)).outcome, 'claimed');
  await store.failListingPublishIdempotency({ adminId, draftId: 'draft-b', idempotencyKey: 'key-b' });
  assert.equal((await claim('draft-b', 'key-b', fp, t0)).outcome, 'claimed');
  assert.equal((await claim('draft-c', 'key-c', fp, t0)).outcome, 'claimed');
  assert.equal((await claim('draft-c', 'key-c', fp, new Date(DAY_START + PUBLISH_IDEMPOTENCY_LEASE_MS + 1000).toISOString())).outcome, 'claimed');
});

// ---------------------------------------------------------------------------
// OpenAI settings short-key fix (stage 6 leftover)
// ---------------------------------------------------------------------------

async function openaiFixture() {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: `stage7-openai-${Date.now()}@example.com`, passwordHash: 'hash', displayName: 'Stage 7 OpenAI' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage7-openai-${Date.now()}` });
  const credentials = new ApiKeyCredentialService(store, 'test-encryption-key', async () => 'audit');
  const service = new OpenAISettingsService(store, credentials, 'test-encryption-key', async () => 'audit', async () => new Response(JSON.stringify({ data: [] }), { status: 200 }) as unknown as Response, 'responses');
  return { store, admin, account, service };
}

function openaiInput(adminId: string, accountId: string, apiKey: string, role: 'primary' | 'backup' = 'primary') {
  return { adminId, accountId, role, provider: role === 'primary' ? 'openai' : 'deepseek', alias: role, baseUrl: `https://${role}.example/v1`, model: `${role}-model`, wireApi: 'responses' as const, timeoutMs: 5_000, apiKey, requestId: 'stage7', traceId: 'stage7' };
}

test('stage7 openai: maskApiKey never leaks a short key (2 / 8 / 9 chars)', () => {
  assert.equal(maskApiKey('ab'), '**');
  assert.equal(maskApiKey('12345678'), '********');
  assert.equal(maskApiKey('abcdefghi'), 'abcd*fghi');
  assert.equal(maskApiKey('abcdefghi').includes('abcdefghi'), false);
  assert.equal(maskApiKey(''), '');
});

test('stage7 openai: save() rejects keys shorter than 8 chars and masks 8-char keys fully', async () => {
  const { admin, account, service } = await openaiFixture();
  await rejectsWithCode(service.save(openaiInput(admin.id, account.id, 'ab')), 'VALIDATION_FAILED', 422);
  await rejectsWithCode(service.save(openaiInput(admin.id, account.id, '1234567')), 'VALIDATION_FAILED', 422);
  const saved8 = await service.save(openaiInput(admin.id, account.id, '12345678'));
  assert.equal(saved8.apiKeyHint, '********');
  const saved9 = await service.save(openaiInput(admin.id, account.id, 'abcdefghi', 'backup'));
  assert.equal(saved9.apiKeyHint, 'abcd*fghi');
});

// ---------------------------------------------------------------------------
// Message retention (180 days) + RecordRetentionWorker message pass
// ---------------------------------------------------------------------------

async function retentionFixture(fetcher?: (adminId: string, accountId: string) => Promise<string[] | undefined>) {
  const store = new MemoryStore();
  const storage = new MemoryObjectStorage();
  const admin = await store.createAdmin({ email: `stage7-retention-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 7 Retention' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage7-retention-${Date.now()}-${Math.random()}` });
  const messages = new MessageService(store, async () => 'audit-1', undefined, undefined, fetcher);
  const conversation = await store.createConversation({ adminId: admin.id, accountId: account.id, buyerRef: 'buyer-retention', buyerDisplayName: 'Buyer', externalConversationRef: 'conv-retention' });
  return { store, storage, admin, account, messages, conversation };
}

async function seedMessage(f: Awaited<ReturnType<typeof retentionFixture>>, externalRef: string, createdAt: string, bodyText = 'hello') {
  const { message } = await f.messages.importExternalMessage({ adminId: f.admin.id, conversationId: f.conversation.id, direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText, externalMessageRef: externalRef, createdAt, traceId: `stage7:${externalRef}` });
  return message;
}

test('stage7 retention: cutoff math and clamp (180d default, 1–3650)', () => {
  assert.equal(messageRetentionDays(), 180);
  assert.equal(messageRetentionDays(0), 1);
  assert.equal(messageRetentionDays(5000), 3650);
  assert.equal(messageRetentionDays(90), 90);
  assert.equal(messageRetentionCutoff('2026-12-26T08:00:00.000Z', 180), '2026-06-29T08:00:00.000Z');
});

test('stage7 retention: expired messages are archived to object storage then deleted; recent and boundary messages stay', async () => {
  const f = await retentionFixture();
  const old1 = await seedMessage(f, 'msg-old-1', '2026-06-01T00:00:00.000Z');
  const old2 = await seedMessage(f, 'msg-old-2', '2026-06-01T01:00:00.000Z');
  const boundary = await seedMessage(f, 'msg-boundary', '2026-06-29T08:00:00.000Z');
  const recent = await seedMessage(f, 'msg-recent', '2026-12-20T00:00:00.000Z');
  const service = new MessageRetentionService(f.store, f.storage, { retentionDays: 180, now: () => DAY_START });
  const result = await service.archiveExpired();
  assert.equal(result.cutoff, '2026-06-29T08:00:00.000Z');
  assert.equal(result.archived, 2);
  assert.equal(result.deleted, 2);
  assert.deepEqual(result.errors, []);
  const remaining = await f.messages.listMessages(f.admin.id, f.conversation.id, { limit: 50 });
  assert.deepEqual(remaining.items.map((item) => item.messageId).sort(), [boundary.messageId, recent.messageId].sort());
  const archives = await service.listArchives(f.admin.id, {});
  assert.equal(archives.length, 2);
  assert.deepEqual(archives.map((row) => row.messageId).sort(), [old1.messageId, old2.messageId].sort());
  for (const row of archives) {
    const object = await f.storage.getObject(row.storageKey);
    assert.ok(object, `archive object missing for ${row.messageId}`);
    assert.equal(JSON.parse(object.body.toString()).id, row.messageId);
    assert.match(row.storageKey, /^message-retention\//);
  }
  // Restore puts the message back; a second restore is a no-op (live row exists).
  const restored = await service.restoreArchive(f.admin.id, archives[0]!.id);
  assert.equal(restored?.id, archives[0]!.messageId);
  assert.equal(await service.restoreArchive(f.admin.id, archives[0]!.id), undefined);
  const afterRestore = await f.messages.listMessages(f.admin.id, f.conversation.id, { limit: 50 });
  assert.equal(afterRestore.items.length, 3);
});

test('stage7 retention: soft-deleted messages follow the same 180-day rule and keep deleted_at/deleted_reason in the archive', async () => {
  const f = await retentionFixture();
  await seedMessage(f, 'msg-keep', '2026-06-01T00:00:00.000Z');
  const recalled = await seedMessage(f, 'msg-recalled', '2026-06-01T02:00:00.000Z');
  // Soft-delete the recalled one (recall path) before the retention sweep.
  assert.equal(await f.store.softDeleteMessagesNotInSince(f.admin.id, f.conversation.id, ['msg-keep'], '2026-06-01T00:00:00.000Z', 'recalled', {
    before: '2026-06-01T03:00:00.000Z', expectedVersion: (await f.store.getConversation(f.admin.id, f.conversation.id))!.version,
  }), 1);
  const service = new MessageRetentionService(f.store, f.storage, { retentionDays: 180, now: () => DAY_START });
  const result = await service.archiveExpired();
  assert.equal(result.archived, 2);
  const archives = await service.listArchives(f.admin.id, {});
  const recalledRow = archives.find((row) => row.messageId === recalled.messageId);
  assert.ok(recalledRow);
  assert.equal(recalledRow.deletedReason, 'recalled');
  assert.ok(recalledRow.deletedAt);
  assert.equal(recalledRow.payload.deletedReason, 'recalled');
});

test('stage7 retention: a failed object-storage write deletes nothing and records the error', async () => {
  const f = await retentionFixture();
  await seedMessage(f, 'msg-old-3', '2026-06-01T00:00:00.000Z');
  const failingStorage = { async putObject() { throw new Error('OBJECT_STORAGE_DOWN'); } } as unknown as ObjectStorage;
  const service = new MessageRetentionService(f.store, failingStorage, { retentionDays: 180, now: () => DAY_START });
  const result = await service.archiveExpired();
  assert.equal(result.archived, 0);
  assert.equal(result.deleted, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!, /archive_failed/);
  assert.equal((await f.messages.listMessages(f.admin.id, f.conversation.id, { limit: 50 })).items.length, 1);
  assert.equal((await service.listArchives(f.admin.id, {})).length, 0);
});

test('stage7 retention: a failing message pass never blocks the quarantine/audit cleanup', async () => {
  const f = await retentionFixture();
  const worker = new RecordRetentionWorker(f.store, {
    messageRetention: async () => { throw new Error('RETENTION_DOWN'); },
    onError: () => undefined,
  });
  const result = await worker.pollOnce(new Date(DAY_START).toISOString());
  assert.equal(result.messagesArchived, 0);
  assert.equal(result.messagesDeleted, 0);
  assert.equal(result.messageArchiveErrors.length, 1);
  const okWorker = new RecordRetentionWorker(f.store, {
    messageRetention: async () => ({ cutoff: '2026-06-29T08:00:00.000Z', retentionDays: 180, archived: 2, deleted: 2, errors: [] }),
  });
  const okResult = await okWorker.pollOnce(new Date(DAY_START).toISOString());
  assert.equal(okResult.messagesArchived, 2);
  assert.equal(okResult.messagesDeleted, 2);
  assert.equal(okResult.messageRetentionCutoff, '2026-06-29T08:00:00.000Z');
  assert.deepEqual(okResult.messageArchiveErrors, []);
});

test('stage7 N-3: a throwing message pass records a cleaned short error, not the raw message', async () => {
  const f = await retentionFixture();
  const worker = new RecordRetentionWorker(f.store, {
    messageRetention: async () => { throw new Error('RETENTION_DOWN <secret-body> {json}'); },
    onError: () => undefined,
  });
  const result = await worker.pollOnce(new Date(DAY_START).toISOString());
  assert.equal(result.messageArchiveErrors.length, 1);
  // Do not preserve a body or secret merely because it is alphanumeric.
  assert.equal(result.messageArchiveErrors[0], 'UNKNOWN');
  assert.doesNotMatch(result.messageArchiveErrors[0]!, /secret|json|[<> {}]/);
});

// ---------------------------------------------------------------------------
// Conversation sync worker (stage 7 B, mark-only)
// ---------------------------------------------------------------------------

interface SyncFixture {
  store: MemoryStore;
  messages: MessageService;
  worker: ConversationSyncWorker;
  adminId: string;
  accountId: string;
  conversationId: string;
  remoteConvs: { current: string[] | undefined };
  remoteMsgs: Map<string, { refs: string[]; oldestCreatedAt?: string; newestCreatedAt?: string; complete?: boolean; hasMore?: boolean }>;
  failingMsgFetch: Set<string>;
}

async function syncFixture(): Promise<SyncFixture> {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: `stage7-sync-${Date.now()}-${Math.random()}@example.com`, passwordHash: 'hash', displayName: 'Stage 7 Sync' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `stage7-sync-${Date.now()}-${Math.random()}` });
  // createAccount leaves the account 'pending'; the worker only syncs accounts
  // that can still talk to Xianyu (connected/degraded/disconnected).
  await store.updateAccount(admin.id, account.id, { status: 'connected' });
  const remoteConvs: { current: string[] | undefined } = { current: [] };
  const remoteMsgs = new Map<string, { refs: string[]; oldestCreatedAt?: string; newestCreatedAt?: string; complete?: boolean; hasMore?: boolean }>();
  const failingMsgFetch = new Set<string>();
  const messages = new MessageService(store, async () => 'audit-1', undefined, undefined, async () => remoteConvs.current);
  const conversation = await store.createConversation({ adminId: admin.id, accountId: account.id, buyerRef: 'buyer-sync', buyerDisplayName: 'Buyer', externalConversationRef: 'conv-sync' });
  const worker = new ConversationSyncWorker(store, messages, async (_adminId, _accountId, conversationId, _limit) => {
    if (failingMsgFetch.has(conversationId)) throw new Error('IM_DOWN');
    const entry = remoteMsgs.get(conversationId);
    if (!entry) throw new Error('NO_REMOTE_PAGE');
    return { complete: true, hasMore: false, ...entry };
  }, { messageCompareIntervalMs: 24 * 60 * 60 * 1000, random: () => 0, onError: () => undefined });
  return { store, messages, worker, adminId: admin.id, accountId: account.id, conversationId: conversation.id, remoteConvs, remoteMsgs, failingMsgFetch };
}

test('stage7 sync worker: a missing conversation is marked (count + since) and never deleted in markOnly mode', async () => {
  const f = await syncFixture();
  const now = new Date(DAY_START).toISOString();
  for (let round = 1; round <= SYNC_DELETED_MISSING_THRESHOLD; round += 1) {
    const result = await f.worker.pollOnce(now);
    assert.equal(result.conversationsChecked, 1);
    assert.equal(result.conversationsMissing, 1);
    assert.equal(result.wouldDelete, round >= SYNC_DELETED_MISSING_THRESHOLD ? 1 : 0);
  }
  // Still listed after the threshold round: mark-only never deletes.
  const list = await f.messages.listConversations(f.adminId, { accountId: f.accountId });
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0]?.missingCount, SYNC_DELETED_MISSING_THRESHOLD);
  assert.ok(list.items[0]?.missingSince);
  // The remote list coming back clears the markers.
  f.remoteConvs.current = ['conv-sync'];
  const cleared = await f.worker.pollOnce(now);
  assert.equal(cleared.conversationsMissing, 0);
  const refs = await f.store.listConversationExternalRefs(f.adminId, f.accountId);
  assert.equal(refs[0]?.missingCount, 0);
  assert.equal(refs[0]?.missingSince, undefined);
});

test('stage7 sync worker: accounts that never connected (pending) are skipped, not synced', async () => {
  const f = await syncFixture();
  const pending = await f.store.createAccount({ adminId: f.adminId, platform: 'xianyu', sellerRef: `stage7-sync-pending-${Date.now()}-${Math.random()}` });
  await f.store.createConversation({ adminId: f.adminId, accountId: pending.id, buyerRef: 'buyer-pending', buyerDisplayName: 'Buyer', externalConversationRef: 'conv-pending' });
  const result = await f.worker.pollOnce(new Date(DAY_START).toISOString());
  assert.equal(result.accountsChecked, 1);
  assert.equal(result.conversationsChecked, 1);
  const refs = await f.store.listConversationExternalRefs(f.adminId, pending.id);
  assert.equal(refs[0]?.missingCount, 0);
});

test('stage7 sync worker: a failed remote conversation fetch skips the account and deletes nothing', async () => {
  const f = await syncFixture();
  f.remoteConvs.current = undefined as unknown as string[];
  const result = await f.worker.pollOnce(new Date(DAY_START).toISOString());
  assert.equal(result.accountsChecked, 0);
  assert.equal(result.accountsSkipped, 1);
  assert.equal(result.conversationsChecked, 0);
  const refs = await f.store.listConversationExternalRefs(f.adminId, f.accountId);
  assert.equal(refs[0]?.missingCount, 0);
});

test('stage7 sync worker: message-level comparison recalls only in-window missing messages, once a day', async () => {
  const f = await syncFixture();
  f.remoteConvs.current = ['conv-sync'];
  const t0 = '2026-12-20T00:00:00.000Z';
  const t1 = '2026-12-21T00:00:00.000Z';
  const t2 = '2026-12-22T00:00:00.000Z';
  const t3 = '2026-12-23T00:00:00.000Z';
  const seed = async (ref: string, createdAt: string) => f.messages.importExternalMessage({ adminId: f.adminId, conversationId: f.conversationId, direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText: ref, externalMessageRef: ref, createdAt, traceId: `stage7:${ref}` });
  await seed('msg-a', t0);
  await seed('msg-b', t1);
  await seed('msg-c', t2);
  await seed('msg-d', t3);
  const t4 = '2026-12-24T00:00:00.000Z';
  await seed('msg-e', t4);
  await seed('at-lower', t2);
  await seed('at-upper', t4);
  await seed('new-arrival', '2026-12-25T00:00:00.000Z');
  f.remoteMsgs.set(f.conversationId, { refs: ['msg-c', 'msg-e'], oldestCreatedAt: t2, newestCreatedAt: t4 });
  const now = new Date(DAY_START).toISOString();
  const first = await f.worker.pollOnce(now);
  assert.equal(first.messagesCompared, 1);
  assert.equal(first.messagesRecalled, 1);
  const remaining = await f.messages.listMessages(f.adminId, f.conversationId, { limit: 50 });
  assert.deepEqual(remaining.items.map((item) => item.externalMessageRef).sort(), ['at-lower', 'at-upper', 'msg-a', 'msg-b', 'msg-c', 'msg-e', 'new-arrival']);
  // Same day again: the message pass is skipped (daily frequency).
  const second = await f.worker.pollOnce(now);
  assert.equal(second.messagesCompared, 0);
  // 25h later it runs again and finds nothing new to recall.
  const third = await f.worker.pollOnce(new Date(DAY_START + 25 * 60 * 60 * 1000).toISOString());
  assert.equal(third.messagesCompared, 1);
  assert.equal(third.messagesRecalled, 0);
});

test('stage7 sync worker: a failed remote message fetch recalls nothing', async () => {
  const f = await syncFixture();
  f.remoteConvs.current = ['conv-sync'];
  await f.messages.importExternalMessage({ adminId: f.adminId, conversationId: f.conversationId, direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText: 'x', externalMessageRef: 'msg-x', createdAt: '2026-12-22T00:00:00.000Z', traceId: 'stage7:msg-x' });
  f.failingMsgFetch.add(f.conversationId);
  const result = await f.worker.pollOnce(new Date(DAY_START).toISOString());
  assert.equal(result.messagesCompared, 0);
  assert.equal(result.messagesRecalled, 0);
  assert.equal(result.messageComparisonSkipped, 1);
  assert.equal((await f.messages.listMessages(f.adminId, f.conversationId, { limit: 50 })).items.length, 1);
});

test('stage7 sync worker: an empty remote message page recalls nothing (no window, no refs)', async () => {
  const f = await syncFixture();
  f.remoteConvs.current = ['conv-sync'];
  await f.messages.importExternalMessage({ adminId: f.adminId, conversationId: f.conversationId, direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText: 'x', externalMessageRef: 'msg-y', createdAt: '2026-12-22T00:00:00.000Z', traceId: 'stage7:msg-y' });
  f.remoteMsgs.set(f.conversationId, { refs: [], oldestCreatedAt: undefined });
  const result = await f.worker.pollOnce(new Date(DAY_START).toISOString());
  assert.equal(result.messagesRecalled, 0);
  assert.equal(result.messageComparisonSkipped, 1);
  assert.equal((await f.messages.listMessages(f.adminId, f.conversationId, { limit: 50 })).items.length, 1);
});

test('stage7 sync worker: nextDelayMs follows the planXianyuChatRefresh day/night periods', async () => {
  const f = await syncFixture();
  // 12:00 Asia/Shanghai -> day period, random 0 -> 25 minutes.
  assert.equal(f.worker.nextDelayMs(Date.parse('2026-12-26T12:00:00+08:00'), () => 0), 25 * 60 * 1000);
  // 02:00 Asia/Shanghai -> night period, random 0 -> 90 minutes.
  assert.equal(f.worker.nextDelayMs(Date.parse('2026-12-26T02:00:00+08:00'), () => 0), 90 * 60 * 1000);
});

test('stage7: daily cap constant is still 10 (stage 5 guard untouched)', () => {
  assert.equal(AUTO_LISTING_DAILY_LIMIT, 10);
});

test('proven unsent and rejected MTOP operations unlock the editable draft', async () => {
  for (const code of ['MTOP_WRITE_PAUSED', 'CREDENTIAL_MISSING', 'MTOP_TOKEN_MISSING', 'MTOP_PERMISSION_DENIED']) {
    const f = await publishFixture({ rejectFirst: code });
    const draft = await generatedDraft(f);
    const input = { ...req(f), draftId: draft.id, idempotencyKey: 'safe-retry' };
    await assert.rejects(f.service.publish(input));
    assert.equal((await f.service.getDraft(input)).draft.status, 'draft');
    assert.equal((await f.service.publish(input)).draft.status, 'published');
  }
});

test('incomplete and truncated remote snapshots never recall a message inside the apparent window', async () => {
  for (const flags of [{ complete: false }, { hasMore: true }]) {
    const f = await syncFixture();
    f.remoteConvs.current = ['conv-sync'];
    await f.messages.importExternalMessage({ adminId: f.adminId, conversationId: f.conversationId,
      direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText: 'keep', externalMessageRef: 'keep',
      createdAt: '2026-12-22T00:00:00.000Z', traceId: 'stage7:keep' });
    f.remoteMsgs.set(f.conversationId, { refs: ['before', 'after'], oldestCreatedAt: '2026-12-21T00:00:00.000Z',
      newestCreatedAt: '2026-12-23T00:00:00.000Z', ...flags });
    const result = await f.worker.pollOnce(new Date(DAY_START).toISOString());
    assert.equal(result.messageComparisonSkipped, 1);
    assert.equal(result.messagesRecalled, 0);
    assert.equal((await f.messages.listMessages(f.adminId, f.conversationId, {})).items.length, 1);
  }
});

test('background observations cannot turn the first manual check into a deletion', async () => {
  const f = await syncFixture();
  const input = { adminId: f.adminId, accountId: f.accountId, requestId: 'manual', traceId: 'test' };
  for (let i = 0; i < SYNC_DELETED_MISSING_THRESHOLD + 1; i++) await f.messages.syncDeletedConversations({ ...input, markOnly: true });
  assert.equal((await f.messages.syncDeletedConversations(input)).deleted, 0);
  assert.equal((await f.store.getConversation(f.adminId, f.conversationId))?.manualMissingCount, 1);
  f.remoteConvs.current = ['conv-sync'];
  await f.messages.syncDeletedConversations({ ...input, markOnly: true });
  assert.equal((await f.store.getConversation(f.adminId, f.conversationId))?.manualMissingCount, 0);
});

test('memory: enrichment, reversed IDs and concurrent replay keep a single message', async () => {
  const f = await syncFixture();
  await verifyMessageIdentities(f.store, f.adminId, f.conversationId);
});

test('IM pagination rejects invalid, repeated and backwards cursors, and skipped rows', async () => {
  const f = await syncFixture();
  const service = new XianyuImService(f.store, {} as XianyuMtopClient, f.messages);
  const row = { cid: 'conv-sync', pairFirst: 'self', pairSecond: 'buyer-sync',
    extension: { peerNick: 'Buyer', peerAvatar: 'https://example.invalid/a.png' } };
  let pages: unknown[] = [];
  let calls = 0;
  Object.assign(service, { ensureClient: async () => ({ selfUserIds: ['self'], listConversations: async () => pages[calls++] }) });
  const list = async (...input: unknown[]) => {
    calls = 0;
    pages = input;
    return service.listConversations(f.adminId, f.accountId);
  };
  const last = { hasMore: false, userConvs: [] };
  for (const nextCursor of [null, undefined, '', ' ', true, false, {}, [], '1e3', '1.0', -5, 0, Number.MAX_SAFE_INTEGER, 1.5]) {
    const page = await list({ hasMore: true, userConvs: [row], nextCursor }, last);
    assert.equal(page.complete, false, String(nextCursor));
    assert.equal(calls, 1);
  }
  for (const cursor of [5, 6]) {
    assert.equal((await list({ userConvs: [row], hasMore: true, nextCursor: 5 },
      { userConvs: [row], hasMore: true, nextCursor: cursor }, last)).complete, false);
    assert.equal(calls, 2);
  }
  assert.equal((await list({ hasMore: false, userConvs: [row, {}] })).complete, false);
  assert.equal((await list({ userConvs: [row] })).complete, false);
  for (const cid of [{}, true, [], Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await list({ userConvs: [{ ...row, cid }], hasMore: false })).complete, false);
  }
  const page = await list({ userConvs: [row], hasMore: true, nextCursor: '5' }, last);
  assert.equal(page.complete, true);
  assert.deepEqual(page.externalConversationRefs, ['conv-sync']);
});

test('IM history cannot claim a complete recall window from a coerced timestamp or a lossy ID', async () => {
  const f = await syncFixture();
  const service = new XianyuImService(f.store, {} as XianyuMtopClient, f.messages);
  const now = Date.now() - 5000;
  let first: { createAt: unknown; messageId: unknown };
  Object.assign(service, { ensureClient: async () => ({ selfUserIds: ['self'], listMessages: async () => ({
    hasMore: false, userMessageModels: [{ message: first }, { message: { createAt: now + 3000, messageId: 'last' } }],
  }) }) });
  const read = () => service.listRemoteMessageRefs(f.adminId, f.accountId, f.conversationId);
  for (const createAt of [true, false, [], [now], {}, '1e9', '123.456', -42, 1, 123.5, 1e14, now + 86_400_000]) {
    first = { createAt, messageId: 'first' };
    assert.equal((await read()).complete, false, String(createAt));
  }
  for (const messageId of [true, {}, [], 0, Number.MAX_SAFE_INTEGER + 1]) {
    first = { createAt: now, messageId };
    assert.equal((await read()).complete, false);
  }
  for (const createAt of [now, String(now), Math.floor(now / 1000), String(Math.floor(now / 1000))]) {
    first = { createAt, messageId: '9999999999999999999999999' };
    const page = await read();
    assert.equal(page.complete, true);
    assert.ok(page.refs.includes(String(first.messageId)));
  }
});
