import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'vite';
import { fixture } from '../../api/scripts/invite-registration/test-support.mjs';
import { NotificationWorker } from '../../api/src/notification-worker.js';

const f = await fixture('postgres');
const root = join(import.meta.dirname, '..');
const dir = join(root, '../../artifacts/notification-e2e');
mkdirSync(dir, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'fish-notice-'));
let web, browser, socket;
async function wait(fn, label) {
  for (let i = 0; i < 120; i++) {
    if (await fn()) return;
    await sleep(200);
  }
  throw Error(label);
}
try {
  const owner = await f.actor('notice@example.test');
  const account = await f.runtime.store.createAccount({
    adminId: owner.id,
    platform: 'xianyu',
    sellerRef: 'notice-test',
    displayName: '通知测试店',
  });
  await f.runtime.store.setAccountTransport({
    adminId: owner.id,
    accountId: account.id,
    status: 'connected',
  });
  process.env.VITE_API_MODE = 'live';
  process.env.VITE_API_PROXY_TARGET = f.origin;
  web = await createServer({ root, server: { host: '127.0.0.1', port: 0 } });
  await web.listen();
  const url = web.resolvedUrls.local[0] + 'settings';
  const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  browser = spawn(
    chrome,
    [
      '--headless=new',
      '--no-first-run',
      '--disable-gpu',
      '--disable-extensions',
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { windowsHide: true, stdio: 'ignore' },
  );
  const { readFileSync } = await import('node:fs');
  let target;
  await wait(async () => {
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0];
      target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(
        (t) => t.type === 'page',
      );
      return target;
    } catch {
      return false;
    }
  }, 'CDP startup');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++id, (m) => (m.error ? reject(Error(m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  const dom = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  console.log((await send('Browser.getVersion')).product);
  for (const pair of owner.cookie.split('; ')) {
    const [name, value] = pair.split('=');
    await send('Network.setCookie', { name, value, url, path: '/' });
  }
  await send('Page.navigate', { url });
  await wait(() => dom("!!document.querySelector('.settings-tabs')"), 'settings');
  await dom(
    "[...document.querySelectorAll('.settings-tabs button')].find(b=>b.textContent.includes('消息通知')).click()",
  );
  const has = (text) => dom('document.body.innerText.includes(' + JSON.stringify(text) + ')');
  await wait(() => has('测试微信'), 'notifications');
  await dom("document.querySelector('.notification-panel input').click()");
  await dom(
    `(()=>{const t=document.querySelector('.notification-panel input[type=password]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(t,'fixture-test-token');t.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await dom("document.querySelectorAll('.notification-panel input[type=checkbox]')[1].click()");
  await dom(`document.querySelectorAll('.notice-fields input').forEach((el,i)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,['fixture@qq.com','fixture-password','fixture@example.test'][i]);
    el.dispatchEvent(new Event('input',{bubbles:true}));
  })`);
  await dom("document.querySelector('.notification-panel .btn-primary').click()");
  await wait(() => has('通知设置已保存'), 'save');
  assert.equal(
    (await f.db.pool.query('select count(*)::int n from accounts.notification_settings')).rows[0].n,
    1,
  );
  await dom("document.querySelector('.notification-panel fieldset button').click()");
  await wait(() => has('测试已排队'), 'test');
  assert.equal(
    await dom(
      "document.querySelectorAll('.notification-panel input[type=password]').length===2 && [...document.querySelectorAll('.notification-panel input[type=password]')].every(el=>!el.value)",
    ),
    true,
  );
  await f.db.pool.query("update accounts.notification_settings set last_test_at=now()-interval '11 seconds'");
  await dom("document.querySelectorAll('.notification-panel fieldset button')[1].click()");
  await wait(
    async () =>
      (await f.db.pool.query('select count(*)::int n from accounts.notification_jobs')).rows[0].n === 2,
    'mail queued',
  );
  const sent = [];
  await new NotificationWorker(f.db.pool, f.runtime.config.credentialEncryptionKey, async (_, ch, e) =>
    sent.push([ch, e]),
  ).poll();
  assert.deepEqual(sent.sort(), [
    ['email', 'test'],
    ['wechat', 'test'],
  ]);
  await wait(
    () => dom("document.querySelectorAll('.notice-log [data-state=accepted]').length===2"),
    'record',
  );
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width === 390,
    });
    await sleep(400);
    assert.ok(await dom('document.documentElement.scrollWidth<=window.innerWidth'));
    writeFileSync(
      join(dir, width + '.png'),
      Buffer.from((await send('Page.captureScreenshot')).data, 'base64'),
    );
  }
  console.log('Notification settings and test history passed');
} finally {
  socket?.close();
  browser?.kill();
  await web?.close();
  await f.close();
}
