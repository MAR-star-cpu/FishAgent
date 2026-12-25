import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium, type Browser, type Page } from 'patchright';
import { basename, dirname, join, resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

// Real React and HTTP client against actual HTTP error responses. The platform
// and verification socket are controlled; no real account challenge is created.
const entry = `
import React from 'react';import {createRoot} from 'react-dom/client';
import {VerificationProvider,useVerification} from '/src/features/verification/VerificationProvider.tsx';
import {createHttpClient} from '/src/api/http.ts';
import {session} from '/src/features/verification/test-fixtures.ts';
import {ToastProvider} from '/src/shared/ui/ToastProvider.tsx';
import {AccountContextProvider} from '/src/app/account-context.tsx';
import {AccountRiskFeedback} from '/src/app/AccountRiskFeedback.tsx';
import {AccountsPage} from '/src/features/accounts/components/AccountsPage.tsx';
import '/src/styles.css';
const params=new URLSearchParams(location.search);const key=params.get('key');const view=params.get('view');let sockets=0,round=0;
class Socket{static OPEN=1;readyState=1;constructor(){sockets++;document.documentElement.setAttribute('data-sockets',String(sockets));setTimeout(()=>this.onopen?.(),0);}send(){}close(){this.readyState=3;}}
window.WebSocket=Socket;
function Probe(){const ctx=useVerification();return React.createElement(React.Fragment,null,
 React.createElement('output',{'data-testid':'enabled'},String(ctx.enabled)),
 React.createElement('output',{'data-testid':'availability'},String(ctx.availability)),
 React.createElement('button',{onClick:()=>ctx.update(session({id:'round-'+(++round),state:'preparing',serverTime:Date.now(),createdAt:Date.now(),expiresAt:Date.now()+60000}))},'新增验证'))}
const http=createHttpClient({baseUrl:'/_availability/'+key});
const transport={...http,get:async path=>{try{return await http.get(path);}finally{setTimeout(()=>document.documentElement.setAttribute('data-http-settled','true'),0);}}};
const riskAccount={id:'acc-risk-1',platform:'xianyu',sellerRef:'seller-risk-1',displayName:'测试店铺',status:'verification_required',riskCode:'RGV587',connection:{status:'unknown'},enabled:true,aiEnabled:true,credentialState:'active',version:1,updatedAt:'2026-12-22T02:38:58.000Z'};
const accountsApi={list:async()=>({items:[riskAccount],total:1,page:1,pageSize:20,totalPages:1}),listRiskNotifications:async()=>[{id:'n-1',accountId:'acc-risk-1',eventType:'verification_required',createdAt:'2026-12-22T02:38:58.000Z'}],acknowledgeRiskNotifications:async()=>undefined,remove:async()=>undefined};
createRoot(document.getElementById('root')).render(
 view==='accounts'
  ? React.createElement(ToastProvider,null,React.createElement(AccountContextProvider,{api:accountsApi},React.createElement(VerificationProvider,{transport},React.createElement(AccountRiskFeedback,{onViewAccounts:()=>{}}),React.createElement(AccountsPage,{api:accountsApi}),React.createElement(Probe))))
  : React.createElement(VerificationProvider,{transport},React.createElement(Probe))
);
`;
let vite: ViteDevServer, browser: Browser, baseUrl = '', cacheDir = '', nextKey = 0;
const requests = new Map<string, number>();
beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'xianyu-verification-availability-'));
  vite = await createServer({ configFile: false, root: resolve(import.meta.dirname, '../../..'), cacheDir,
    plugins: [react(), { name: 'verification-availability-test',
      resolveId(id) { if (id === '/__availability-entry.js') return id; },
      load(id) { if (id === '/__availability-entry.js') return entry; },
      configureServer(server) {
        server.middlewares.use('/_availability/', (request, response) => {
          const key = request.url!.split('/')[1], mode = key.split('--')[0], count = (requests.get(key) ?? 0) + 1;
          requests.set(key, count);
          const disabled = mode === 'disabled' || mode === 'disable-on-retry' && count > 1;
          const recovered = mode === 'recover' && count > 1 || mode === 'active';
          response.statusCode = recovered ? 200 : mode === 'missing' ? 404 : disabled || mode === 'outage' ? 503 : 500;
          response.setHeader('Content-Type', 'application/json');
          const reply = () => response.end(JSON.stringify(recovered ? { success: true, data: { sessions: [], serverTime: Date.now() } }
            : { success: false, error: { code: disabled ? 'VERIFICATION_DISABLED' : 'UPSTREAM_UNAVAILABLE', message: 'controlled availability response' } }));
          if (mode === 'recover' && count > 1) setTimeout(reply, 250); else reply();
        });
        server.middlewares.use('/__availability.html', async (request, response, next) => {
          try {
            const html = await server.transformIndexHtml(request.url ?? '/', '<div id="root"></div><script type="module" src="/__availability-entry.js"></script>');
            response.setHeader('Content-Type', 'text/html'); response.end(html);
          } catch (error) { next(error); }
        });
      },
    }], server: { host: '127.0.0.1', port: 0 } });
  await vite.listen(); baseUrl = vite.resolvedUrls!.local[0];
  browser = await chromium.launch({ channel: 'chrome', headless: true });
}, 30_000);
afterAll(async () => {
  await Promise.allSettled([browser?.close(), vite?.close()]);
  if (cacheDir) {
    const path = resolve(cacheDir);
    if (dirname(path) !== resolve(tmpdir()) || !basename(path).startsWith('xianyu-verification-availability-')) throw Error('Unsafe availability test cleanup');
    await rm(path, { recursive: true, force: true });
  }
});
async function pageFor(mode: string, viewport = { width: 1440, height: 900 }, view?: 'accounts'): Promise<{ page: Page; key: string }> {
  const page = await browser.newPage({ viewport }), key = `${mode}--${++nextKey}`;
  const response = page.waitForResponse(value => value.url().includes('/_availability/'));
  await page.goto(`${baseUrl}__availability.html?key=${key}${view ? `&view=${view}` : ''}`); await response;
  await page.locator('html[data-http-settled="true"]').waitFor();
  return { page, key };
}
it.each(['disabled', 'missing'])('silently hides an unavailable feature (%s) without opening a socket', async mode => {
  const { page, key } = await pageFor(mode);
  try {
    expect(await page.locator('.verification-entry').count()).toBe(0);
    expect(await page.locator('.verification-modal').count()).toBe(0);
    expect(await page.getByTestId('enabled').textContent()).toBe('false');
    expect(await page.getByTestId('availability').textContent()).toBe('disabled');
    expect(await page.locator('html').getAttribute('data-sockets')).toBeNull();
    expect(requests.get(key)).toBe(1);
  } finally { await page.close(); }
}, 30_000);
it.each([{ width: 1440, height: 900 }, { width: 390, height: 844 }])('keeps real 503 errors visible but dismissible at $width px', async viewport => {
  const { page } = await pageFor('outage', viewport);
  try {
    await page.getByText('验证状态暂不可用，请刷新后重试。', { exact: true }).waitFor();
    const geometry = await page.locator('.verification-entry').evaluate(element => {
      const box = element.getBoundingClientRect(), close = element.querySelector('.icon-button')!.getBoundingClientRect();
      return { left: box.left, right: box.right, width: innerWidth, closeWidth: close.width, closeHeight: close.height };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0); expect(geometry.right).toBeLessThanOrEqual(geometry.width);
    expect(geometry.closeWidth).toBe(32); expect(geometry.closeHeight).toBe(32);
    await page.screenshot({ path: join(tmpdir(), `xianyu-verification-notice-${viewport.width}.png`) });
    await page.getByRole('button', { name: '关闭验证提示', exact: true }).click();
    await page.locator('.verification-entry').waitFor({ state: 'detached' });
    expect(await page.getByTestId('enabled').textContent()).toBe('false');
    expect(await page.getByTestId('availability').textContent()).toBe('unavailable');
  } finally { await page.close(); }
}, 30_000);
it.each([{ width: 1440, height: 900 }, { width: 390, height: 844 }])('shows explicit manual verification guidance on AccountsPage and risk toast when remote verification is disabled at $width px', async viewport => {
  const { page } = await pageFor('disabled', viewport, 'accounts');
  try {
    await page.getByTestId('accounts-manual-verification-guide').waitFor();
    const guideText = await page.getByTestId('accounts-manual-verification-guide').textContent();
    expect(guideText).toContain('当前未开启网页内远程验证');
    expect(guideText).toContain('Cookie 登录');
    await page.locator('.app-toast').waitFor();
    const toastText = await page.locator('.app-toast').textContent();
    expect(toastText).toContain('当前未开启网页内远程验证');
    expect(toastText).not.toContain('查看账号的验证进度');
    const geometry = await page.getByTestId('accounts-manual-verification-guide').evaluate(el => {
      const box = el.getBoundingClientRect();
      return { left: box.left, right: box.right, width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.overflow).toBe(false);
    await page.screenshot({ path: join(tmpdir(), `xianyu-accounts-manual-verification-guide-${viewport.width}.png`) });
  } finally { await page.close(); }
}, 30_000);
it('retries once, disables the pending retry and clears the error after recovery', async () => {
  const { page, key } = await pageFor('recover');
  try {
    const retry = page.getByRole('button', { name: '重试连接', exact: true }); await retry.click();
    expect(await page.getByRole('button', { name: '连接中…', exact: true }).isEnabled()).toBe(false);
    await expect.poll(() => page.getByTestId('enabled').textContent()).toBe('true');
    expect(await page.locator('.verification-entry').count()).toBe(0); expect(requests.get(key)).toBe(2);
    expect(await page.locator('html').getAttribute('data-sockets')).toBe('1');
  } finally { await page.close(); }
}, 30_000);
it('clears a stale error if a retry reports the feature was disabled', async () => {
  const { page, key } = await pageFor('disable-on-retry');
  try {
    await page.getByRole('button', { name: '重试连接', exact: true }).click();
    await expect.poll(() => requests.get(key)).toBe(2);
    await page.locator('.verification-entry').waitFor({ state: 'detached' });
    expect(await page.getByTestId('enabled').textContent()).toBe('false');
    expect(await page.locator('html').getAttribute('data-sockets')).toBeNull();
  } finally { await page.close(); }
}, 30_000);
it('dismissing the entry retains its session and a new round is announced again', async () => {
  const { page } = await pageFor('active');
  try {
    await expect.poll(() => page.getByTestId('enabled').textContent()).toBe('true');
    await page.getByRole('button', { name: '新增验证', exact: true }).click();
    await page.getByRole('button', { name: '收起验证弹窗', exact: true }).click();
    await page.getByRole('button', { name: '关闭验证提示', exact: true }).click();
    expect(await page.locator('.verification-entry').count()).toBe(0);
    await page.getByRole('button', { name: '新增验证', exact: true }).click();
    await page.getByRole('button', { name: '收起验证弹窗', exact: true }).click();
    expect(await page.locator('.verification-entry').innerText()).toContain('2 个验证处理中');
  } finally { await page.close(); }
}, 30_000);
