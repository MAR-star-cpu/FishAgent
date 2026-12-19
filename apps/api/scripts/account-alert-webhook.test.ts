import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { AccountAlertWebhookNotifier } from '../src/account-alert-webhook.js';
import { MemoryStore } from '../src/store-memory.js';

test('webhook delivers a disconnect alert once and marks it sent', async () => {
  const received: unknown[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: 'webhook-alert@example.com', passwordHash: 'hash', displayName: 'Webhook' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller-webhook-alert' });
  await store.setAccountTransport({ adminId: admin.id, accountId: account.id, status: 'connected' });
  await store.setAccountTransport({ adminId: admin.id, accountId: account.id, status: 'disconnected' });

  try {
    const notifier = new AccountAlertWebhookNotifier(store, { url: `http://127.0.0.1:${address.port}`, timeoutMs: 2_000 });
    assert.equal(await notifier.pollOnce(), 1);
    assert.equal(await notifier.pollOnce(), 0);
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], { event: 'account.transport_disconnected', accountId: account.id, episode: (await store.getAccount(admin.id, account.id))?.transportEpisode, occurredAt: (received[0] as { occurredAt: string }).occurredAt });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
