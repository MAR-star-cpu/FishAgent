import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Redis } from 'ioredis';
import { RateLimiter, RedisRateLimitStore } from '../src/rate-limit.js';

// This suite is opt-in and never inherits the application's Redis URL.
const url = new URL(process.env.RATE_LIMIT_TEST_REDIS_URL ?? 'about:blank');
if (url.protocol !== 'redis:' || url.hostname !== '127.0.0.1' || !url.port) {
  throw new Error('Set RATE_LIMIT_TEST_REDIS_URL to an isolated loopback Redis with an explicit port');
}

test('two cold clients share the budget, counter expiry and concurrent audit threshold', { timeout: 10_000 }, async (t) => {
  const now = Math.floor(Date.now() / 60_000) * 60_000 + 1_000;
  t.mock.method(Date, 'now', () => now);
  const prefix = 'rate-test:' + randomUUID();
  const client = new Redis(url.href, { lazyConnect: true, retryStrategy: () => null });
  const key = prefix + ':' + Math.floor(now / 60_000) + ':login:sample';
  let degraded = 0;
  const pair = [0, 1].map(() => new RateLimiter(new RedisRateLimitStore(url.href, prefix), () => { degraded++; }));
  try {
    await client.connect();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => pair[i % 2].check('login', 'sample')));
    assert.equal(degraded, 0);
    assert.deepEqual(results.filter(r => r.allowed).map(r => r.remaining).sort(), [0, 1, 2, 3, 4]);
    assert.deepEqual(results.filter(r => !r.allowed).map(r => r.retryAfterSeconds), [59, 59, 59]);
    assert.equal(results.filter(r => r.auditThresholdReached).length, 1);
    assert.equal(await client.get(key), '8');
    const ttl = await client.pttl(key);
    assert.ok(ttl > 0 && ttl <= 60_000);
    assert.equal((await pair[0].check('login', 'another')).remaining, 4);
    assert.equal((await pair[1].check('read', 'sample')).remaining, 299);
  } finally {
    await Promise.all(pair.map(limiter => limiter.close()));
    client.disconnect();
  }
});

test('real Redis connection loss falls back locally then rejoins the shared window', { timeout: 12_000 }, async (t) => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const sockets = new Set<Socket>();
  let offline = false;
  const proxy = createServer(downstream => {
    if (offline) { downstream.destroy(); return; }
    const upstream = connect(Number(url.port), url.hostname);
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.on('close', () => {
        sockets.delete(socket);
        if (!downstream.destroyed) downstream.destroy();
        if (!upstream.destroyed) upstream.destroy();
      });
    }
    downstream.pipe(upstream).pipe(downstream);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const address = proxy.address();
  assert.ok(address && typeof address !== 'string');
  const proxyUrl = new URL(url);
  proxyUrl.port = String(address.port);
  const prefix = 'rate-test:' + randomUUID();
  const store = new RedisRateLimitStore(proxyUrl.href, prefix);
  let episodes = 0;
  const first = new RateLimiter(store, () => { episodes++; });
  const peer = new RateLimiter(new RedisRateLimitStore(url.href, prefix));
  try {
    for (let i = 0; i < 3; i++) assert.equal((await peer.check('login', 'sample')).allowed, true);
    assert.equal((await first.check('login', 'sample')).remaining, 1);
    assert.equal(episodes, 0);
    offline = true;
    for (const socket of sockets) socket.destroy();
    assert.equal((await first.check('login', 'sample')).remaining, 0);
    assert.equal((await first.check('login', 'sample')).allowed, false);
    assert.equal(episodes, 1);
    offline = false;
    // Wait for an actual successful command, without advancing the tested key.
    let recovered = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        await store.increment('test:ready', 60_000, Math.floor(now / 60_000), 1);
        recovered = true;
        break;
      } catch { await delay(100); }
    }
    assert.equal(recovered, true);
    assert.equal((await first.check('login', 'sample')).allowed, false);
    assert.equal((await peer.check('login', 'sample')).auditThresholdReached, true);
  } finally {
    await Promise.all([first.close(), peer.close()]);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
});
