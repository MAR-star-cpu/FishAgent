import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'vite';
import { fixture } from '../../api/scripts/invite-registration/test-support.mjs';

const f = await fixture('postgres');
const root = join(import.meta.dirname, '..');
const dir = join(root, '../../artifacts/hot-products-e2e');
mkdirSync(dir, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'fish-hot-'));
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
  for (const [title, categoryCode, wantCount] of [
    ['无线降噪耳机', '数码', 24],
    ['折叠自行车', '运动', 8],
    ['蓝牙音箱', '数码', 16],
  ]) {
    await f.runtime.store.createProduct({
      adminId: owner.id,
      accountId: account.id,
      title,
      categoryCode,
      status: 'published',
      priceMinor: 12900,
      attributes: {
        xianyu: {
          detail: {
            syncedAt: new Date().toISOString(),
            summary: { wantCount, browseCount: 220, collectCount: 4 },
            rawResponse: { data: { itemDO: { soldCnt: 3 } } },
          },
        },
      },
    });
  }
  f.runtime.xianyu.callApi = async () => ({
    success: true,
    accountInvalid: false,
    cookieHeader: '',
    response: {
      data: {
        resultList: [19, 63, 26].map((wantNum, i) => ({
          data: {
            item: {
              main: {
                clickParam: { args: { item_id: String(100 + i), wantNum, displayPrice: [99, 219, 155][i] } },
                exContent: { title: ['运动蓝牙耳机', '无线降噪耳机', '入耳式蓝牙耳机'][i] },
              },
            },
          },
        })),
      },
    },
  });
  process.env.VITE_API_MODE = 'live';
  process.env.VITE_API_PROXY_TARGET = f.origin;
  web = await createServer({ root, server: { host: '127.0.0.1', port: 0 } });
  await web.listen();
  const url = web.resolvedUrls.local[0] + 'products';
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
        (t) => t.type === 'page' && t.url === 'about:blank',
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
  const click = (text) =>
    dom(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===" +
        JSON.stringify(text) +
        ')?.click()',
    );
  const has = (text) => dom('document.body.innerText.includes(' + JSON.stringify(text) + ')');
  await wait(() => has('热点分析'), 'toolbar').catch(async e=>{console.error(await dom('location.pathname + document.body.innerText.slice(0,160)')); throw e;});
  await click('热点分析');
  await wait(() => dom("document.querySelectorAll('.hot-panel li').length===3"), 'shop');
  await dom(
    "(()=>{const el=document.querySelector('.hot-panel select');el.value='数码';el.dispatchEvent(new Event('change',{bubbles:true}))})()",
  );
  await wait(() => dom("document.querySelectorAll('.hot-panel li').length===2"), 'category');
  assert.equal(await dom("document.querySelectorAll('.hot-panel option').length"), 3);
  for (const screen of ['shop', 'market']) {
    if (screen === 'market') {
      await click('闲鱼市场');
      await click('蓝牙耳机');
      await wait(() => has('想要 63'), 'market');
      assert.ok(await has('¥155.00'));
    }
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
        join(dir, screen + '-' + width + '.png'),
        Buffer.from((await send('Page.captureScreenshot')).data, 'base64'),
      );
    }
  }
  await click('返回商品目录');
  await wait(() => has('热点分析'), 'back');
  console.log('Shop and market passed');
} finally {
  socket?.close();
  browser?.kill();
  await web?.close();
  await f.close();
}
