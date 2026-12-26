import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import test from 'node:test';
import { loadConfig, validateProductionConfig } from '../src/config.js';
import { DEFAULT_CREDENTIAL_ENCRYPTION_KEY, decryptCredentialValue, decryptCredentialValueWithLegacyFallback, encryptCredentialValue, isLegacyCredentialCiphertext, reencryptCredentialValue } from '../src/credential-crypto.js';
import { ApiKeyCredentialService } from '../src/credential-store.js';
import { MemoryStore } from '../src/store-memory.js';
import { classifyRateLimitTier, loginRateLimitSubject, rateLimitKey, RateLimiter, RedisRateLimitStore } from '../src/rate-limit.js';
import { isMtopRateLimited, MtopRateLimitCircuit, MTOP_RATE_LIMIT_BACKOFF_MS } from '../src/mtop-rate-limit.js';
import { hasImOwnerSecret, XianyuImOwnerClient } from '../src/xianyu-im-owner-rpc.js';
import { XianyuMtopClient } from '../src/xianyu-mtop.js';

const NEW_KEY = 'stage1-test-new-key-that-is-long-enough-0123456789';
const LEGACY_V1 = (() => {
  // A v1 ciphertext as produced before stage 1 (SHA-256 key, no salt).
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(DEFAULT_CREDENTIAL_ENCRYPTION_KEY).digest(), iv);
  const ciphertext = Buffer.concat([cipher.update('legacy-secret-value', 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
})();

test('credential crypto: v2 round-trips with a fresh salt per value', () => {
  const first = encryptCredentialValue('top-secret', NEW_KEY);
  const second = encryptCredentialValue('top-secret', NEW_KEY);
  assert.notEqual(first, second);
  assert.equal(first.split('.')[0], 'v2');
  assert.equal(decryptCredentialValue(first, NEW_KEY), 'top-secret');
  assert.equal(isLegacyCredentialCiphertext(first), false);
  assert.equal(isLegacyCredentialCiphertext(LEGACY_V1), true);
});

test('credential crypto: v1 still decrypts under the key that wrote it', () => {
  assert.equal(decryptCredentialValue(LEGACY_V1, DEFAULT_CREDENTIAL_ENCRYPTION_KEY), 'legacy-secret-value');
  assert.throws(() => decryptCredentialValue(LEGACY_V1, NEW_KEY), /CREDENTIAL_CIPHERTEXT_INVALID|Unable to authenticate|bad decrypt/i);
});

test('credential crypto: dual-read recovers default-key v1 rows under a new key, and re-encrypts them to v2', () => {
  assert.equal(decryptCredentialValueWithLegacyFallback(LEGACY_V1, NEW_KEY), 'legacy-secret-value');
  assert.throws(() => decryptCredentialValueWithLegacyFallback(LEGACY_V1, NEW_KEY, false), /CREDENTIAL_CIPHERTEXT_INVALID|Unable to authenticate|bad decrypt/i);
  const reencrypted = reencryptCredentialValue(LEGACY_V1, NEW_KEY);
  assert.ok(reencrypted && reencrypted.split('.')[0] === 'v2');
  assert.equal(decryptCredentialValue(reencrypted, NEW_KEY), 'legacy-secret-value');
  assert.equal(reencryptCredentialValue(reencrypted, NEW_KEY), null);
});

test('credential store: reading a legacy row re-encrypts it to v2 in place', async () => {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: 'p0-test@example.com', passwordHash: 'hash', displayName: 'P0 test' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'p0-seller' });
  const service = new ApiKeyCredentialService(store, NEW_KEY, async () => 'audit-1');
  const ref = await service.create({ adminId: admin.id, accountId: account.id, provider: 'openai', alias: 'primary', apiKey: 'sk-test-key-12345678', requestId: 'req-1', traceId: 'trace-1' });
  // Rewrite the stored secret as a legacy v1 value under the default key.
  await store.updateCredentialRefCiphertext({ adminId: admin.id, credentialId: ref.id, expectedVersion: ref.version, secretCiphertext: LEGACY_V1 });
  const { apiKey } = await service.getSecret({ adminId: admin.id, accountId: account.id, credentialId: ref.id });
  assert.equal(apiKey, 'legacy-secret-value');
  const stored = await store.getCredentialRefSecret(admin.id, ref.id);
  assert.equal(isLegacyCredentialCiphertext(stored!.secretCiphertext), false);
  assert.equal(decryptCredentialValue(stored!.secretCiphertext, NEW_KEY), 'legacy-secret-value');
});

test('production config: refuses to start with a missing or default credential key, and without an owner secret', () => {
  const missing = loadConfig({ NODE_ENV: 'production', XIANYU_IM_OWNER_SECRET: 'a'.repeat(40) });
  assert.throws(() => validateProductionConfig(missing), /CREDENTIAL_ENCRYPTION_KEY/);
  const def = loadConfig({ NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: DEFAULT_CREDENTIAL_ENCRYPTION_KEY, XIANYU_IM_OWNER_SECRET: 'a'.repeat(40) });
  assert.throws(() => validateProductionConfig(def), /CREDENTIAL_ENCRYPTION_KEY/);
  const noOwner = loadConfig({ NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: 'a-real-production-key-that-is-long-enough-1' });
  assert.throws(() => validateProductionConfig(noOwner), /XIANYU_IM_OWNER_SECRET/);
  const ok = loadConfig({ NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: 'a-real-production-key-that-is-long-enough-1', XIANYU_IM_OWNER_SECRET: 'b'.repeat(40) });
  validateProductionConfig(ok);
  const dev = loadConfig({ NODE_ENV: 'development' });
  validateProductionConfig(dev);
});

test('owner RPC: the public default key is never a valid owner secret', () => {
  assert.equal(hasImOwnerSecret(DEFAULT_CREDENTIAL_ENCRYPTION_KEY), false);
  assert.equal(hasImOwnerSecret('short'), false);
  assert.equal(hasImOwnerSecret('a'.repeat(32)), true);
  assert.throws(() => new XianyuImOwnerClient('http://127.0.0.1:8080', DEFAULT_CREDENTIAL_ENCRYPTION_KEY), /XIANYU_IM_OWNER_SECRET_REQUIRED/);
});

test('status polls, cancellations and authenticated controller operations preserve the login budget', async () => {
  const limiter = new RateLimiter();
  for (const path of ['accounts/password-login/pending', 'accounts/password-login/session', 'accounts/a/password-login/saved',
    'auth/qr-sessions/qr', 'auth/invites', 'accounts/a/login-sessions/qr', 'verification-sessions/v']) {
    for (const method of ['GET', 'HEAD']) assert.equal(classifyRateLimitTier(method, '/api/v1/' + path), 'read');
  }
  for (let i = 0; i < 40; i++) {
    assert.equal((await limiter.check(classifyRateLimitTier('GET', '/api/v1/accounts/password-login/session'), 'same')).allowed, true);
  }
  for (const path of ['accounts/password-login/session/cancel', 'auth/qr-sessions/qr/cancel', 'auth/logout',
    ...['claim', 'release', 'auto', 'presentation', 'request-human'].map(action => 'verification-sessions/v/' + action)]) {
    assert.equal(classifyRateLimitTier('POST', '/api/v1/' + path), 'write');
  }
  for (const path of ['accounts/password-login', 'accounts/password-login/session/verification', 'verification-sessions/retry',
    'accounts/a/password-login/retry', 'accounts/a/login-sessions', 'accounts/a/login-sessions/qr/renew', 'auth/qr-sessions', 'auth/cookie-login']) {
    assert.equal(classifyRateLimitTier('POST', '/api/v1/' + path), 'login');
  }
  const subject = loginRateLimitSubject('/api/v1/auth/password-login', { email: 'Buyer@Example.org', accountId: 'irrelevant' });
  const key = rateLimitKey('login', { accountId: subject });
  assert.equal(key, rateLimitKey('login', { accountId: ' buyer@example.org ' }));
  assert.doesNotMatch(key, /buyer|example/i);
  assert.equal(loginRateLimitSubject('/api/v1/accounts/owner/password-login/retry', { accountId: 'other' }), 'owner');
  assert.equal(loginRateLimitSubject('/api/v1/accounts/password-login', { account: 'actual', accountId: 'other' }), 'actual');
});

test('rate limiter: tiers are classified and enforced with Retry-After', async () => {
  assert.equal(classifyRateLimitTier('POST', '/api/v1/auth/password-login'), 'login');
  assert.equal(classifyRateLimitTier('POST', '/api/v1/auth/invites'), 'login');
  assert.equal(classifyRateLimitTier('GET', '/api/v1/auth/session'), 'read');
  assert.equal(classifyRateLimitTier('GET', '/api/v1/verification-sessions/abc/stream'), 'read');
  assert.equal(classifyRateLimitTier('GET', '/api/v1/accounts'), 'read');
  assert.equal(classifyRateLimitTier('POST', '/api/v1/conversations/sync-deleted'), 'write');
  const limiter = new RateLimiter();
  for (let i = 0; i < 5; i += 1) assert.equal((await limiter.check('login', 'login:test')).allowed, true);
  const sixth = await limiter.check('login', 'login:test');
  assert.equal(sixth.allowed, false);
  assert.equal(sixth.retryAfterSeconds, 60);
  for (let i = 0; i < 60; i += 1) assert.equal((await limiter.check('write', 'write:test')).allowed, true);
  assert.equal((await limiter.check('write', 'write:test')).allowed, false);
});

test('rate limiter: concurrent cold requests share one bounded connection and retain local limits', { timeout: 6_000 }, async (t) => {
  t.mock.method(Date, 'now', () => 61_000);
  const clients = new Set<Socket>();
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    socket.resume(); // Accept TCP, but never deliver the Redis ready response.
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const store = new RedisRateLimitStore('redis://127.0.0.1:' + address.port);
  let episodes = 0;
  const limiter = new RateLimiter(store, () => { episodes++; });
  try {
    const results = await Promise.all(Array.from({ length: 6 }, () => limiter.check('login', 'sample')));
    assert.equal(connections, 1);
    assert.equal(episodes, 1);
    assert.equal(results.filter(r => r.allowed).length, 5);
    assert.equal((await limiter.check('login', 'sample')).allowed, false);
  } finally {
    await limiter.close();
    for (const socket of clients) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('rate limiter: outages keep the known budget and recovery publishes only a lower bound', async (t) => {
  let now = 61_500;
  t.mock.method(Date, 'now', () => now);
  let offline = false;
  let remote = 3;
  let episodes = 0;
  const limiter = new RateLimiter({
    async increment(key, windowMs, windowId, minimum) {
      assert.equal(key, 'login:seller');
      assert.equal(windowMs, 60_000);
      assert.equal(windowId, Math.floor(now / windowMs));
      if (offline) throw new Error('fixture unavailable');
      remote = Math.max(remote + 1, minimum);
      return remote;
    },
  }, () => { episodes += 1; });
  assert.equal((await limiter.check('login', 'seller')).remaining, 1);
  offline = true;
  assert.equal((await limiter.check('login', 'seller')).remaining, 0);
  const denied = await limiter.check('login', 'seller');
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSeconds, 59);
  assert.equal(episodes, 1);
  offline = false;
  assert.equal((await limiter.check('login', 'seller')).allowed, false);
  assert.equal(remote, 7);
  // A lost reply for a command Redis already applied must not be replayed.
  offline = true;
  remote += 1;
  assert.equal((await limiter.check('login', 'seller')).auditThresholdReached, true);
  assert.equal(episodes, 2);
  offline = false;
  await limiter.check('login', 'seller');
  assert.equal(remote, 9);
  now = 120_000;
  remote = 0;
  assert.equal((await limiter.check('login', 'seller')).remaining, 4);
  await limiter.close();
});

test('rate limiter: an in-flight failure includes earlier reservations confirmed while it waited', async (t) => {
  t.mock.method(Date, 'now', () => 62_000);
  const first = Promise.withResolvers<number>();
  const second = Promise.withResolvers<number>();
  const third = Promise.withResolvers<number>();
  const pending = [first, second, third];
  const minima: number[] = [];
  const limiter = new RateLimiter({
    async increment(_key, _ms, _windowId, minimum) {
      minima.push(minimum);
      return pending.shift()?.promise ?? minimum;
    },
  });
  const one = limiter.check('login', 'seller');
  const two = limiter.check('login', 'seller');
  const three = limiter.check('login', 'seller');
  first.resolve(5);
  assert.equal((await one).remaining, 0);
  third.reject(new Error('disconnected'));
  assert.equal((await three).allowed, false);
  second.reject(new Error('disconnected'));
  assert.equal((await two).allowed, false);
  const recovered = await limiter.check('login', 'seller');
  assert.equal(recovered.allowed, false);
  assert.equal(recovered.auditThresholdReached, true);
  assert.deepEqual(minima, [1, 2, 3, 8]);
  await limiter.close();
});

test('rate limiter: a late shared counter cannot reset an in-flight reservation or a new window', async (t) => {
  let now = 60_500;
  t.mock.method(Date, 'now', () => now);
  const delayed = Promise.withResolvers<number>();
  const last = Promise.withResolvers<number>();
  let calls = 0;
  const limiter = new RateLimiter({
    async increment(_key, _ms, _windowId, minimum) {
      calls += 1;
      if (calls === 1) return delayed.promise;
      if (calls === 2) return 5;
      if (calls === 3) throw new Error('unavailable');
      if (calls === 4) return last.promise;
      return minimum;
    },
  });
  const first = limiter.check('login', 'seller');
  assert.equal((await limiter.check('login', 'seller')).remaining, 0);
  delayed.resolve(1);
  assert.equal((await first).remaining, 4);
  assert.equal((await limiter.check('login', 'seller')).allowed, false);
  const oldWindow = limiter.check('login', 'seller');
  now = 120_000;
  assert.equal((await limiter.check('login', 'seller')).remaining, 4);
  last.resolve(7);
  assert.equal((await oldWindow).allowed, false);
  assert.equal((await limiter.check('login', 'seller')).remaining, 3);
  await limiter.close();
});

test('rate limiter: a real HTTP login endpoint returns 429 with Retry-After after 5 attempts', async () => {
  const { createApp } = await import('../src/app.js');
  const config = loadConfig({ NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '0', ALLOW_IN_MEMORY: 'true', XIANYU_QR_MODE: 'stub', AGENT_RUNTIME: 'in-process', AUTO_REPLY_MODEL_ENABLED: 'false' });
  const api = createApp(config);
  try {
    await api.listen();
    const port = (api.server.address() as { port: number }).port;
    const statuses: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 6; i += 1) {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/password-login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: 'rate-limit-test-account' }),
      });
      statuses.push(response.status);
      if (response.status === 429) retryAfter = response.headers.get('Retry-After');
      await response.text();
    }
    assert.ok(statuses.slice(0, 5).every((code) => code !== 429), `first 5 attempts must not be rate limited, got ${statuses}`);
    assert.equal(statuses[5], 429);
    assert.equal(retryAfter, '60');
    // Health/readiness stay unthrottled.
    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200);
    await health.text();
  } finally {
    await api.close();
  }
});

test('mtop rate limit: detection and per-account write circuit', () => {
  assert.equal(isMtopRateLimited({ status: 429 }), true);
  assert.equal(isMtopRateLimited({ retMessage: 'FAIL_SYS_RATE_LIMIT::too frequent' }), true);
  assert.equal(isMtopRateLimited({ retMessage: 'FAIL_SYS_TOKEN_EXPIRED' }), false);
  assert.equal(isMtopRateLimited({ retMessage: 'SUCCESS::OK' }), false);
  const circuit = new MtopRateLimitCircuit();
  for (let i = 0; i < 4; i += 1) assert.equal(circuit.recordRateLimit('admin-1', 'acct-1').circuitOpened, false);
  const opened = circuit.recordRateLimit('admin-1', 'acct-1');
  assert.equal(opened.circuitOpened, true);
  assert.ok(circuit.writePausedUntil('admin-1', 'acct-1') > Date.now());
  assert.equal(circuit.writePausedUntil('admin-1', 'acct-2'), 0);
});

test('mtop client: rate-limited calls back off 1s then 2s and then succeed', async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    const limited = calls <= 2;
    return {
      status: 200,
      url: 'https://h5api.m.goofish.com/h5/mtop.test/1.0/',
      headers: { get: () => null },
      text: async () => JSON.stringify(limited
        ? { ret: ['FAIL_SYS_RATE_LIMIT::request too frequent'], data: {} }
        : { ret: ['SUCCESS::OK'], data: { ok: true } }),
    } as unknown as Response;
  }) as typeof fetch;
  try {
    const client = new XianyuMtopClient({
      loadCredential: async () => ({ cookieHeader: '_m_h5_tk=token123_abc; unb=user1', deviceId: 'device-1' }),
      saveCookie: async () => undefined,
      sleepMs: async (ms) => { sleeps.push(ms); },
    });
    const result = await client.call('admin-1', 'acct-1', 'mtop.test.api', '1.0', {});
    assert.equal(result.success, true);
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, MTOP_RATE_LIMIT_BACKOFF_MS.slice(0, 2));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('mtop client: a paused account rejects writes without calling the network', async () => {
  const circuit = new MtopRateLimitCircuit();
  for (let i = 0; i < 5; i += 1) circuit.recordRateLimit('admin-1', 'acct-1');
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { calls += 1; throw new Error('network should not be reached'); }) as typeof fetch;
  try {
    const client = new XianyuMtopClient({
      loadCredential: async () => ({ cookieHeader: '_m_h5_tk=token123_abc', deviceId: 'device-1' }),
      saveCookie: async () => undefined,
      rateLimitCircuit: circuit,
      sleepMs: async () => undefined,
    });
    const paused = await client.call('admin-1', 'acct-1', 'mtop.taobao.idle.logistic.consign.dummy', '1.0', {});
    assert.equal(paused.success, false);
    assert.equal(paused.errorCode, 'MTOP_WRITE_PAUSED');
    assert.equal(calls, 0);
    // Reads are not paused: the client still reaches the network and the
    // (mocked, failing) transport reports retry exhaustion.
    const callsBeforeRead = calls;
    const read = await client.call('admin-1', 'acct-1', 'mtop.idle.web.xyh.item.list', '1.0', {});
    assert.ok(calls > callsBeforeRead);
    assert.equal(read.errorCode, 'MTOP_RETRY_EXHAUSTED');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
