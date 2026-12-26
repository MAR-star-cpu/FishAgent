import { verifyMessageIdentities } from './review-message-identities.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { Pool } from 'pg';
import { PostgresStore } from '../src/store-postgres.js';
import { MemoryObjectStorage } from '../src/object-storage.js';
import { MessageRetentionService } from '../src/message-retention.js';
import { MessageService, SYNC_DELETED_MISSING_THRESHOLD } from '../src/messages.js';

const url = process.env.FISH_FIX_TEST_DATABASE_URL;
if (!url) throw new Error('Set FISH_FIX_TEST_DATABASE_URL to an isolated migrated PostgreSQL database');

async function fixture(t: TestContext) {
  const store = new PostgresStore(url!);
  const db = new Pool({ connectionString: url });
  t.after(async () => { await db.end(); await store.close(); });
  const admin = await store.createAdmin({ email: randomUUID() + '@example.test', passwordHash: 'fixture', displayName: 'Test' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: randomUUID() });
  const req = { adminId: admin.id, accountId: account.id, requestId: randomUUID(), traceId: randomUUID() };
  const convo = await store.createConversation({ ...req, externalConversationRef: randomUUID(), buyerRef: randomUUID() });
  const create = async (ref: string, createdAt: string, aliases: string[] = [], riskFlags: string[] = []) =>
    (await store.createMessage({ adminId: admin.id, conversationId: convo.id, direction: 'inbound', senderRole: 'buyer',
      bodyType: 'text', bodyText: 'test', source: 'system', createdAt, externalMessageRef: ref, riskFlags, externalMessageRefAliases: aliases })).message;
  const current = async () => (await store.getConversation(admin.id, convo.id))!;
  return { store, db, req, convo, create, current };
}

test('PostgreSQL recall needs both strict bounds, canonical/alias exclusion and an unchanged conversation', async (t) => {
  const { store, req, convo, create, current } = await fixture(t);
  const at = (ms: number) => new Date(Date.now() - 10_000 + ms).toISOString();
  const lower = at(0), middle = at(1000), upper = at(2000);
  for (const [ref, when] of [['edge1', lower], ['edge2', upper], ['missing', middle], ['after', at(3000)]]) await create(ref, when);
  await create('canonical', middle, ['other-id']);
  await create('bad-time', middle, [], ['source_timestamp_invalid']);
  const compare = (expectedVersion: number) => store.softDeleteMessagesNotInSince(req.adminId, convo.id,
    ['other-id', 'remote-first', 'remote-last'], lower, 'recalled', { before: upper, expectedVersion });
  const stale = (await current()).version;
  await create('delayed', middle);
  assert.equal(await compare(stale), 0);
  assert.equal(await compare((await current()).version), 2);
  const visible = (await store.listMessages(req.adminId, convo.id, {})).items;
  assert.deepEqual(visible.map(row => row.externalMessageRef).sort(), ['after', 'bad-time', 'canonical', 'edge1', 'edge2']);
});

test('manual deletion needs independent evidence and must abort on a concurrent arrival', async (t) => {
  const { store, req, convo, create, current } = await fixture(t);
  let remote: () => Promise<string[] | undefined> = async () => [];
  const service = new MessageService(store, async () => randomUUID(), undefined, undefined, () => remote());
  const sync = (markOnly = false) => service.syncDeletedConversations({ ...req, markOnly });
  for (let i = 0; i < 4; i++) await sync(true);
  assert.equal((await sync()).deleted, 0);
  assert.equal((await current()).manualMissingCount, 1);
  remote = async () => undefined;
  await assert.rejects(sync(), { code: 'XIANYU_SYNC_FAILED' });
  assert.equal((await current()).manualMissingCount, 1);
  remote = async () => { await create('new', new Date().toISOString()); return []; };
  assert.equal((await sync()).missing, 0);
  assert.equal((await current()).manualMissingCount, 0);
  remote = async () => [];
  for (let i = 1; i < SYNC_DELETED_MISSING_THRESHOLD; i++) assert.equal((await sync()).deleted, 0);
  assert.deepEqual((await sync()).deletedConversationIds, [convo.id]);
  const manual = await store.restoreDeletedConversation(req.adminId, convo.id);
  assert.equal(manual?.event.type, 'chat.conversation.restored');
  assert.equal((await current()).deletedAt, undefined);
  await store.softDeleteConversation(req.adminId, convo.id, 'user_deleted');
  await create('restore', new Date().toISOString());
  assert.equal((await current()).deletedAt, undefined);
  assert.equal((await current()).missingCount, 0);
});

test('retention skips referenced rows, restores aliases and flags atomically, and protects restored rows', async t => {
  const { store, db, req, convo, create } = await fixture(t);
  const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
  const referenced = await create('protected', old);
  const aliased = await create('main', old, ['alias1', 'alias2'], ['test_flag']);
  const changed = await create('changed', old);
  await db.query(`insert into messages.auto_reply_inbound_inbox
    (admin_id,account_id,conversation_id,inbound_message_id,external_conversation_ref,external_message_ref,status,processed_at)
    values ($1,$2,$3,$4,$5,$6,'succeeded',now())`, [req.adminId, req.accountId, convo.id, referenced.id, convo.externalConversationRef, 'protected']);
  const storage = new MemoryObjectStorage();
  const put = storage.putObject.bind(storage);
  storage.putObject = async input => {
    if (input.key.includes(changed.id)) {
      await db.query("update messages.messages set body_text='new text' where id=$1", [changed.id]);
    }
    return store.withAccountArtifactWrite(input.key, () => put(input));
  };
  const retention = new MessageRetentionService(store, storage, { retentionDays: 180, batchSize: 1, maxBatches: 100 });
  assert.deepEqual((await retention.archiveExpired()).errors, []);
  const archives = await retention.listArchives(req.adminId, { accountId: req.accountId });
  assert.deepEqual(archives.map(row => row.messageId), [aliased.id]);
  assert.equal((await store.findMessageByExternalRef(req.adminId, convo.id, 'changed'))?.bodyText, 'new text');
  assert.equal((await store.findMessageByExternalRef(req.adminId, convo.id, 'protected'))?.id, referenced.id);
  const [entry] = archives;
  assert.deepEqual(entry.payload.externalMessageRefAliases, ['alias1', 'alias2']);
  const bytes = await storage.getObject(entry.storageKey);
  assert.deepEqual(JSON.parse(bytes!.body.toString()).externalMessageRefAliases, ['alias1', 'alias2']);
  assert.equal(await retention.restoreArchive(randomUUID(), entry.id), undefined);
  const restored = await Promise.all([retention.restoreArchive(req.adminId, entry.id), retention.restoreArchive(req.adminId, entry.id)]);
  assert.deepEqual(restored.filter(Boolean).map(row => row!.riskFlags), [['test_flag']]);
  assert.equal((await create('alias2', old)).id, aliased.id);
  await retention.archiveExpired();
  assert.equal((await store.findMessageByExternalRef(req.adminId, convo.id, 'alias1'))?.id, aliased.id);
  assert.equal((await store.findMessageByExternalRef(req.adminId, convo.id, 'changed')), undefined);
});

test('PostgreSQL: late or swapped aliases remain idempotent across concurrent imports', async t => {
  const { store, req, convo } = await fixture(t);
  await verifyMessageIdentities(store, req.adminId, convo.id);
});
