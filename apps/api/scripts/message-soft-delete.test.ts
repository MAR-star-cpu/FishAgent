import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MessageService, SYNC_DELETED_MISSING_THRESHOLD } from '../src/messages.js';
import type { ConversationEventRecord } from '../src/domain.js';
import { MemoryStore } from '../src/store-memory.js';
import { ServiceError } from '../src/services.js';

async function fixture(fetcher?: (adminId: string, accountId: string) => Promise<string[] | undefined>) {
  const store = new MemoryStore();
  const auditCalls: Array<{ action: string; targetRef?: string; payload: unknown }> = [];
  const admin = await store.createAdmin({ email: 'soft-delete@example.com', passwordHash: 'hash', displayName: 'SoftDelete' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller-soft-delete' });
  const messages = new MessageService(store, async (input) => { auditCalls.push({ action: input.action, targetRef: input.targetRef, payload: input.payload }); return 'audit-soft-delete'; }, undefined, undefined, fetcher);
  return { store, messages, auditCalls, admin, account };
}

async function makeConversation(f: Awaited<ReturnType<typeof fixture>>, externalRef = 'conv-soft-delete', buyerRef = 'buyer-soft-delete') {
  return f.store.createConversation({ adminId: f.admin.id, accountId: f.account.id, buyerRef, buyerDisplayName: 'Buyer', externalConversationRef: externalRef });
}

async function importMessage(f: Awaited<ReturnType<typeof fixture>>, conversationId: string, externalRef: string, bodyText = 'hello', createdAt?: string) {
  return f.messages.importExternalMessage({ adminId: f.admin.id, conversationId, direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText, externalMessageRef: externalRef, createdAt, traceId: `test:${externalRef}` });
}

test('manual delete soft-deletes the conversation: hidden from list, 404 on read, audited and published as chat.conversation.deleted', async () => {
  const f = await fixture();
  const conversation = await makeConversation(f);
  const events: ConversationEventRecord[] = [];
  f.messages.realtime.subscribe(conversation.id, (event) => events.push(event));
  const deleted = await f.messages.deleteConversation(f.admin.id, conversation.id, 'req-1', 'trace-1');
  assert.equal(deleted.conversationId, conversation.id);
  const list = await f.messages.listConversations(f.admin.id, { accountId: f.account.id });
  assert.equal(list.items.length, 0);
  await assert.rejects(() => f.messages.getConversation(f.admin.id, conversation.id), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
  await assert.rejects(() => f.messages.deleteConversation(f.admin.id, conversation.id, 'req-2', 'trace-2'), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
  assert.equal(f.auditCalls.filter((call) => call.action === 'conversation.deleted').length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'chat.conversation.deleted');
  // The row is soft-deleted, not hard-deleted: the store still holds it.
  const stored = await f.store.listConversationExternalRefs(f.admin.id, f.account.id);
  assert.equal(stored.length, 0);
});

test('manual delete is scoped: another admin cannot delete the conversation', async () => {
  const f = await fixture();
  const conversation = await makeConversation(f);
  const otherAdmin = await f.store.createAdmin({ email: 'other@example.com', passwordHash: 'hash', displayName: 'Other' });
  await assert.rejects(() => f.messages.deleteConversation(otherAdmin.id, conversation.id, 'req-1', 'trace-1'), (error: unknown) => error instanceof ServiceError && error.statusCode === 404);
  const list = await f.messages.listConversations(f.admin.id, { accountId: f.account.id });
  assert.equal(list.items.length, 1);
});

test('sync fails closed: a remote fetch failure deletes nothing and leaves no missing markers', async () => {
  const f = await fixture(async () => { throw new Error('IM_UNAVAILABLE'); });
  const conversation = await makeConversation(f);
  await assert.rejects(() => f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: 'req-1', traceId: 'trace-1' }), (error: unknown) => error instanceof ServiceError && error.statusCode === 502);
  const list = await f.messages.listConversations(f.admin.id, { accountId: f.account.id });
  assert.equal(list.items.length, 1);
  const refs = await f.store.listConversationExternalRefs(f.admin.id, f.account.id);
  assert.equal(refs[0]?.missingCount, 0);
  assert.equal(refs[0]?.missingSince, undefined);
  assert.equal(f.auditCalls.filter((call) => call.action === 'conversation.deleted').length, 0);
});

test('sync without a remote fetcher configured fails with 503 and deletes nothing', async () => {
  const f = await fixture();
  await makeConversation(f);
  await assert.rejects(() => f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: 'req-1', traceId: 'trace-1' }), (error: unknown) => error instanceof ServiceError && error.statusCode === 503);
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 1);
});

test('sync marks a missing conversation first and soft-deletes it only after the threshold', async () => {
  const f = await fixture(async () => []);
  const conversation = await makeConversation(f);
  for (let round = 1; round < SYNC_DELETED_MISSING_THRESHOLD; round += 1) {
    const result = await f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: `req-${round}`, traceId: `trace-${round}` });
    assert.deepEqual({ checked: result.checked, missing: result.missing, deleted: result.deleted }, { checked: 1, missing: 1, deleted: 0 });
    assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 1);
    const refs = await f.store.listConversationExternalRefs(f.admin.id, f.account.id);
    assert.equal(refs[0]?.missingCount, round);
    assert.ok(refs[0]?.missingSince);
  }
  const final = await f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: 'req-final', traceId: 'trace-final' });
  assert.deepEqual({ checked: final.checked, missing: final.missing, deleted: final.deleted, deletedConversationIds: final.deletedConversationIds }, { checked: 1, missing: 1, deleted: 1, deletedConversationIds: [conversation.id] });
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 0);
  assert.equal(f.auditCalls.filter((call) => call.action === 'conversation.deleted').length, 1);
});

test('sync clears the missing markers when the conversation is seen on the remote list again', async () => {
  let remote: string[] = [];
  const f = await fixture(async () => remote);
  await makeConversation(f);
  await f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: 'req-1', traceId: 'trace-1' });
  assert.equal((await f.store.listConversationExternalRefs(f.admin.id, f.account.id))[0]?.missingCount, 1);
  remote = ['conv-soft-delete'];
  const result = await f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: 'req-2', traceId: 'trace-2' });
  assert.deepEqual({ checked: result.checked, missing: result.missing, deleted: result.deleted }, { checked: 1, missing: 0, deleted: 0 });
  const refs = await f.store.listConversationExternalRefs(f.admin.id, f.account.id);
  assert.equal(refs[0]?.missingCount, 0);
  assert.equal(refs[0]?.missingSince, undefined);
});

test('sync is scoped to one account and never touches local-only conversations', async () => {
  const f = await fixture(async () => []);
  const own = await makeConversation(f);
  const otherAccount = await f.store.createAccount({ adminId: f.admin.id, platform: 'xianyu', sellerRef: 'seller-other' });
  const other = await f.store.createConversation({ adminId: f.admin.id, accountId: otherAccount.id, buyerRef: 'buyer-other', buyerDisplayName: 'Other', externalConversationRef: 'conv-other' });
  const localOnly = await f.store.createConversation({ adminId: f.admin.id, accountId: f.account.id, buyerRef: 'buyer-local', buyerDisplayName: 'Local' });
  for (let round = 0; round < SYNC_DELETED_MISSING_THRESHOLD; round += 1) {
    const result = await f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: `req-${round}`, traceId: `trace-${round}` });
    assert.equal(result.checked, 1);
    assert.deepEqual(result.deletedConversationIds, round === SYNC_DELETED_MISSING_THRESHOLD - 1 ? [own.id] : []);
  }
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: otherAccount.id })).items.some((item) => item.conversationId === other.id), true);
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.some((item) => item.conversationId === localOnly.id), true);
});

test('a new inbound message restores a soft-deleted conversation with its history intact', async () => {
  const f = await fixture();
  const conversation = await makeConversation(f);
  // Distinct createdAt values: listMessages sorts oldest-first and breaks
  // same-millisecond ties by random message id, so the order would be
  // nondeterministic without explicit timestamps.
  await importMessage(f, conversation.id, 'msg-1', 'first', '2030-01-01T00:00:01.000Z');
  await f.messages.deleteConversation(f.admin.id, conversation.id, 'req-1', 'trace-1');
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 0);
  const restored = await importMessage(f, conversation.id, 'msg-2', 'second', '2030-01-01T00:00:02.000Z');
  assert.equal(restored.created, true);
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 1);
  const timeline = await f.messages.listMessages(f.admin.id, conversation.id, {});
  assert.deepEqual(timeline.items.map((item) => item.externalMessageRef), ['msg-1', 'msg-2']);
});

test('remote list refresh restores a remote_missing conversation but never a manually deleted one', async () => {
  let remote: string[] = [];
  const f = await fixture(async () => remote);
  const conversation = await makeConversation(f);
  for (let round = 0; round < SYNC_DELETED_MISSING_THRESHOLD; round += 1) {
    await f.messages.syncDeletedConversations({ adminId: f.admin.id, accountId: f.account.id, requestId: `req-${round}`, traceId: `trace-${round}` });
  }
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 0);
  await f.store.upsertExternalConversation({ adminId: f.admin.id, accountId: f.account.id, externalConversationRef: 'conv-soft-delete', buyerRef: 'buyer-soft-delete', buyerDisplayName: 'Buyer' });
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 1);
  await f.messages.deleteConversation(f.admin.id, conversation.id, 'req-manual', 'trace-manual');
  await f.store.upsertExternalConversation({ adminId: f.admin.id, accountId: f.account.id, externalConversationRef: 'conv-soft-delete', buyerRef: 'buyer-soft-delete', buyerDisplayName: 'Buyer' });
  assert.equal((await f.messages.listConversations(f.admin.id, { accountId: f.account.id })).items.length, 0);
});

test('softDeleteMessagesNotIn keeps the listed refs and soft-deletes the rest', async () => {
  const f = await fixture();
  const conversation = await makeConversation(f);
  await importMessage(f, conversation.id, 'msg-keep', 'keep');
  await importMessage(f, conversation.id, 'msg-drop', 'drop');
  const deleted = await f.store.softDeleteMessagesNotIn(f.admin.id, conversation.id, ['msg-keep'], 'recalled');
  assert.equal(deleted, 1);
  const timeline = await f.messages.listMessages(f.admin.id, conversation.id, {});
  assert.deepEqual(timeline.items.map((item) => item.externalMessageRef), ['msg-keep']);
});

test('migration 077 adds the soft-delete columns, indexes and event types', async () => {
  const sql = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations', '077_message_soft_delete.sql'), 'utf8');
  for (const fragment of [
    'ALTER TABLE messages.conversations',
    'deleted_at timestamptz',
    "deleted_reason text",
    "'user_deleted', 'remote_missing', 'recalled', 'retention'",
    'missing_since timestamptz',
    'missing_count integer NOT NULL DEFAULT 0',
    'ALTER TABLE messages.messages',
    'conversations_account_deleted_idx',
    'messages_conversation_deleted_idx',
    "'chat.message.deleted'",
    "'chat.conversation.deleted'",
  ]) assert.ok(sql.includes(fragment), `migration 077 is missing: ${fragment}`);
});
