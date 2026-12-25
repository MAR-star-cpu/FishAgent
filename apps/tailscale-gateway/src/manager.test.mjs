import assert from 'node:assert/strict';
import test from 'node:test';
import { TailscaleInstanceManager } from './manager.mjs';

function managerHarness() {
  const manager = Object.create(TailscaleInstanceManager.prototype);
  const entry = { accountId: 'a', socketPath: 'test', socksPort: 1234, child: { exitCode: null, killed: false }, exitNodeIp: '100.64.0.1' };
  manager.locks = new Map();
  manager.instances = new Map([['a', entry]]);
  manager.manifest = { accounts: {} };
  manager.ensureDaemonRunning = async () => entry;
  manager.hasDefaultAuthKey = () => false;
  manager.saveManifest = () => {};
  manager.readRawStatus = async () => ({ backendState: 'Running', activeExitNodeIp: '100.64.0.1', exitNodes: [] });
  return { manager, entry };
}

test('failed account task rejects to caller without poisoning the lock queue', async () => {
  const { manager } = managerHarness();
  await assert.rejects(manager.withAccountLock('a', async () => { throw new Error('failed'); }), /failed/);
  assert.equal(await manager.withAccountLock('a', async () => 42), 42);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(manager.locks.size, 0);
});

test('failed or unconfirmed exit switch blocks SOCKS routing', async () => {
  const { manager } = managerHarness();
  manager.runTailscaleCli = async () => { throw new Error('set failed'); };
  await assert.rejects(manager.ensureConnected('a', { exitNodeIp: '100.64.0.2' }), /set failed/);
  assert.equal(manager.resolveSocksUpstream('a'), null);
  manager.runTailscaleCli = async () => ({ stdout: '', stderr: '' });
  await assert.rejects(manager.ensureConnected('a', { exitNodeIp: '100.64.0.2' }), /exit node/i);
  assert.equal(manager.resolveSocksUpstream('a'), null);
});

test('confirmed exit selection enables account routing and clearing disables it', async () => {
  const { manager } = managerHarness();
  manager.runTailscaleCli = async () => ({ stdout: '', stderr: '' });
  manager.readRawStatus = async () => ({ backendState: 'Running', activeExitNodeIp: '100.64.0.2', activeExitNodeOnline: true, exitNodes: [] });
  await manager.ensureConnected('a', { exitNodeIp: '100.64.0.2' });
  assert.deepEqual(manager.resolveSocksUpstream('a'), { host: '127.0.0.1', port: 1234 });
  assert.equal(manager.resolveSocksUpstream('a', '100.64.0.1'), null);
  assert.deepEqual(manager.resolveSocksUpstream('a', '100.64.0.2'), { host: '127.0.0.1', port: 1234 });
  await manager.ensureConnected('a', { clearExitNode: true });
  assert.equal(manager.resolveSocksUpstream('a'), null);
});

test('CLI failure never exposes Auth Key in command diagnostics', async () => {
  const manager = Object.create(TailscaleInstanceManager.prototype);
  manager.tailscaleBin = process.execPath;
  await assert.rejects(manager.runTailscaleCli('test', ['up', '--authkey=secret-test-key']), (error) => {
    assert.equal(error.message.includes('secret-test-key'), false);
    assert.equal(JSON.stringify(error).includes('secret-test-key'), false);
    return true;
  });
});
