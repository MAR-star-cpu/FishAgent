import nodemailer from 'nodemailer';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './invite-registration/test-support.mjs';
import { NotificationWorker } from '../src/notification-worker.js';
import { preferences, defaults, sendNotification } from '../src/notification-channel.js';

test('mail rejects unknown providers and never reuses a password for another address', () => {
  const p = preferences(
    {
      wechat: false,
      email: true,
      sender: 'sender@qq.com',
      recipient: 'target@example.test',
      password: 'private',
    },
    defaults,
  );
  assert.throws(() => preferences({ ...p, sender: 'new@qq.com', password: '' }, p));
  assert.throws(() => preferences({ ...p, sender: 'new@localhost.test' }, p));
  assert.throws(() => preferences({ ...p, recipient: 'x@y.com\r\nBcc:me@example.test' }, p));
  assert.deepEqual(preferences({ wechat: false, email: false }, p), defaults);
});

test('SMTP uses the configured TLS relay and closes on rejection', async (t) => {
  let closed = false;
  t.mock.method(nodemailer, 'createTransport', (options: any) => {
    assert.equal(options.host, 'smtp.qq.com');
    assert.equal(options.port, 465);
    assert.equal(options.secure, true);
    return {
      async sendMail(message: any) {
        assert.equal(message.to, 'target@example.test');
        assert.doesNotMatch(message.text, /fixture-password/);
        throw Error('SMTP_REJECTED');
      },
      close() {
        closed = true;
      },
    };
  });
  const p = preferences(
    {
      wechat: false,
      email: true,
      sender: 'sender@qq.com',
      recipient: 'target@example.test',
      password: 'fixture-password',
    },
    defaults,
  );
  await assert.rejects(sendNotification(p, 'email', 'offline', '测试', new Date()), /SMTP_REJECTED/);
  assert.ok(closed);
});

test('PushPlus requires provider acceptance even on HTTP 200', async (t) => {
  const f = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 905 }));
  await assert.rejects(sendNotification(defaults, 'wechat', 'test', '测试', new Date()), /PUSH_REJECTED/);
  f.mock.mockImplementation(async () => Response.json({ code: 200 }));
  await sendNotification(defaults, 'wechat', 'test', '测试', new Date());
});

test('scoped settings, durable test, retries, stale signal, dedupe, reminder and stable recovery', async () => {
  const f = await fixture('postgres');
  try {
    const owner = await f.actor('owner@example.test');
    const other = await f.actor('other@example.test');
    const account = await f.runtime.store.createAccount({
      adminId: owner.id,
      sellerRef: 'notice',
      platform: 'xianyu',
    });
    const scope = { adminId: owner.id, accountId: account.id };
    const path = '/api/v1/accounts/' + account.id + '/notifications';
    const post = (body: object, key = crypto.randomUUID()) =>
      f.request(path, { ...owner, method: 'POST', key, body });
    const pool = f.db.pool;
    assert.equal((await f.request(path, other)).status, 403);
    assert.equal((await f.request(path, { cookie: owner.cookie, method: 'POST', body: {} })).status, 403);
    const settings = {
      action: 'save',
      revision: 0,
      wechat: true,
      email: true,
      sender: 'x@qq.com',
      recipient: 'user@example.test',
      token: 'test-private-token',
      password: 'test-private-password',
    };
    const saved = await post(settings);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.doesNotMatch(JSON.stringify(saved.body), /test-private/);
    assert.doesNotMatch(
      (await pool.query('select secret from accounts.notification_settings')).rows[0].secret,
      /test-private/,
    );
    assert.equal((await post(settings)).status, 409);
    const key = crypto.randomUUID();
    for (let i = 0; i < 2; i++)
      assert.equal((await post({ action: 'test', channel: 'email', revision: 1 }, key)).status, 200);
    assert.equal((await post({ action: 'test', channel: 'email', revision: 1 })).status, 429);
    const sent: string[] = [];
    const worker = () =>
      new NotificationWorker(pool, f.runtime.config.credentialEncryptionKey, async (p, c, e) => {
        assert.equal(p.token, settings.token);
        sent.push(c + '-' + e);
        if (sent.length === 1) throw Error('temporary');
      });
    const transport = (status: string) => f.runtime.store.setAccountTransport({ ...scope, status });
    await transport('connected');
    await Promise.all([worker().poll(), worker().poll()]);
    assert.deepEqual(sent, ['email-test']);
    await pool.query('update accounts.notification_jobs set due_at=now()');
    await worker().poll();
    assert.equal((await f.request(path, owner)).body.data.history[0].status, 'accepted');
    await pool.query("update accounts.accounts set transport_seen_at=now()-interval '2 minutes'");
    await worker().poll();
    assert.equal(sent.length, 2);
    await pool.query("update accounts.notification_settings set since_at=now()-interval '65 seconds'");
    await Promise.all([worker().poll(), worker().poll()]);
    assert.deepEqual(sent.slice(2).sort(), ['email-offline', 'wechat-offline']);
    await pool.query("update accounts.notification_settings set since_at=now()-interval '16 minutes'");
    await worker().poll();
    await worker().poll();
    assert.equal(sent.length, 6);
    await transport('connected');
    await worker().poll();
    assert.equal(sent.length, 6);
    await pool.query("update accounts.notification_settings set recovered_at=now()-interval '11 seconds'");
    await worker().poll();
    assert.deepEqual(sent.slice(6).sort(), ['email-recovered', 'wechat-recovered']);
    await f.runtime.store.recordAccountRisk({ ...scope, source: 'im', code: 'RGV587' });
    await worker().poll();
    assert.deepEqual(sent.slice(8).sort(), ['email-verification', 'wechat-verification']);
    await pool.query('update accounts.notification_settings set last_test_at=null');
    assert.equal((await post({ action: 'test', channel: 'email', revision: 1 })).status, 200);
    await f.runtime.store.revokeScope(owner.id, account.id, 'manage');
    await worker().poll();
    assert.equal(sent.length, 10);
    assert.equal(
      (await pool.query('select status from accounts.notification_jobs order by id desc limit 1')).rows[0]
        .status,
      'cancelled',
    );
    assert.equal((await f.request(path, owner)).status, 403);
  } finally {
    await f.close();
  }
});
