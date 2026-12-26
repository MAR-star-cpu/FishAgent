import assert from 'node:assert/strict';
import type { Store } from '../src/domain.js';
import { MessageService } from '../src/messages.js';

export async function verifyMessageIdentities(store: Store, adminId: string, conversationId: string) {
  const service = new MessageService(store, async () => 'audit');
  const base = { adminId, conversationId, direction: 'inbound' as const, senderRole: 'buyer' as const,
    bodyType: 'text' as const, bodyText: 'test', createdAt: new Date().toISOString(), traceId: 'test' };
  const receive = (externalMessageRef: string, externalMessageRefAliases: string[] = []) =>
    service.importExternalMessage({ ...base, externalMessageRef, externalMessageRefAliases });
  const version = async () => (await store.getConversation(adminId, conversationId))!.version;
  const first = await receive('A');
  assert.equal(first.created, true);
  const initial = await version();
  const late = await receive('A', ['B']);
  assert.equal(late.created, false);
  assert.equal(late.event, undefined);
  assert.ok((await version()) > initial);
  assert.equal((await store.findMessageByExternalRef(adminId, conversationId, 'B'))?.id, first.message.messageId);
  const reverse = await receive('C', ['B', 'A']);
  assert.equal(reverse.created, false);
  assert.equal(reverse.event, undefined);
  assert.equal(reverse.message.messageId, first.message.messageId);
  assert.equal((await store.findMessageByExternalRef(adminId, conversationId, 'C'))?.id, first.message.messageId);
  const direct = await store.createMessage({ ...base, externalMessageRef: 'D', externalMessageRefAliases: ['C'] });
  assert.equal(direct.created, false);
  const before = new Date(Date.parse(base.createdAt) + 1000).toISOString();
  const since = new Date(Date.parse(base.createdAt) - 1000).toISOString();
  assert.equal(await store.softDeleteMessagesNotInSince(adminId, conversationId, ['other'], since, 'recalled', { before, expectedVersion: initial }), 0);
  assert.equal(await store.softDeleteMessagesNotInSince(adminId, conversationId, ['D'], since, 'recalled', { before, expectedVersion: await version() }), 0);
  const [one, two] = await Promise.all([receive('E', ['shared']), receive('F', ['shared'])]);
  assert.equal(Number(one.created) + Number(two.created), 1);
  assert.equal(one.message.messageId, two.message.messageId);
  await assert.rejects(receive('A', ['uncommitted', 'E']), /MESSAGE_IDENTITY_CONFLICT/);
  assert.equal(await store.findMessageByExternalRef(adminId, conversationId, 'uncommitted'), undefined);
  assert.equal((await store.listConversationEvents(adminId, conversationId, 0, 50)).filter(e => e.type === 'chat.message.created').length, 2);
}
