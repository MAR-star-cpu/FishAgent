import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { parseTailscaleStatusJson } from './manager.mjs';
import { createSocks5Multiplexer } from './socks5-mux.mjs';
import { createGatewayServers } from './server.mjs';

function listenServer(server, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : 0);
    });
  });
}

function createFakeUpstreamSocks5(marker) {
  return net.createServer((sock) => {
    let stage = 0;
    sock.on('data', (chunk) => {
      if (stage === 0) {
        assert.deepEqual(chunk.subarray(0, 3), Buffer.from([0x05, 0x01, 0x00]));
        stage = 1;
        sock.write(Buffer.from([0x05, 0x00]));
        if (chunk.length > 3) {
          sock.write(Buffer.from(`ECHO:${marker}:${chunk.subarray(3).toString('hex')}`));
        }
        return;
      }
      sock.write(Buffer.from(`ECHO:${marker}:${chunk.toString('hex')}`));
    });
  });
}

function sendRawSocks5({ port, username, password, payload }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const chunks = [];
    let stage = 0;
    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write(Buffer.from([0x05, 0x01, 0x02]));
    });
    socket.on('data', (data) => {
      if (stage === 0) {
        if (data[0] !== 0x05 || data[1] !== 0x02) {
          socket.destroy();
          resolve({ stage: 'method', reply: data });
          return;
        }
        stage = 1;
        const u = Buffer.from(username, 'utf8');
        const p = Buffer.from(password, 'utf8');
        socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
        return;
      }
      if (stage === 1) {
        if (data[0] !== 0x01 || data[1] !== 0x00) {
          socket.destroy();
          resolve({ stage: 'auth', reply: data });
          return;
        }
        stage = 2;
        socket.write(payload);
        return;
      }
      chunks.push(data);
      socket.end();
      resolve({ stage: 'tunnel', reply: Buffer.concat(chunks) });
    });
  });
}

test('parseTailscaleStatusJson extracts online exit nodes and active selection', () => {
  const parsed = parseTailscaleStatusJson({
    BackendState: 'Running',
    AuthURL: '',
    Self: { HostName: 'fishagent-acc1', TailscaleIPs: ['100.88.1.2', 'fd7a::1'], Online: true },
    ExitNodeStatus: { ID: 'node-phone', TailscaleIPs: ['100.115.48.3/32'], Online: true },
    Peer: {
      a: { ID: 'node-laptop', HostName: 'laptop-offline', DNSName: 'laptop.ts.net.', OS: 'windows', TailscaleIPs: ['100.100.196.91'], Online: false, ExitNodeOption: true, ExitNode: false },
      b: { ID: 'node-phone', HostName: 'ace-3', DNSName: 'ace-3.ts.net.', OS: 'android', TailscaleIPs: ['fd7a::2', '100.115.48.3'], Online: true, ExitNodeOption: true, ExitNode: true },
      c: { ID: 'node-other', HostName: 'server-no-exit', OS: 'linux', TailscaleIPs: ['100.64.0.9'], Online: true, ExitNodeOption: false },
    },
  });

  assert.equal(parsed.backendState, 'Running');
  assert.equal(parsed.selfIp, '100.88.1.2');
  assert.equal(parsed.activeExitNodeIp, '100.115.48.3');
  assert.equal(parsed.activeExitNodeName, 'ace-3');
  assert.equal(parsed.exitNodes.length, 2);
  assert.equal(parsed.exitNodes[0].hostName, 'ace-3');
  assert.equal(parsed.exitNodes[0].ip, '100.115.48.3');
  assert.equal(parsed.exitNodes[0].online, true);
  assert.equal(parsed.exitNodes[0].active, true);
  assert.equal(parsed.exitNodes[1].hostName, 'laptop-offline');
  assert.equal(parsed.exitNodes[1].online, false);
});

test('SOCKS5 multiplexer enforces token, isolates accounts, and fails closed when unbound', async (t) => {
  const upstreamA = createFakeUpstreamSocks5('PHONE_A');
  const upstreamB = createFakeUpstreamSocks5('PHONE_B');
  const portA = await listenServer(upstreamA);
  const portB = await listenServer(upstreamB);

  const mux = createSocks5Multiplexer({
    token: 'secret-gateway-token',
    resolveUpstream: (accountId) => {
      if (accountId === 'acc-a') return { host: '127.0.0.1', port: portA };
      if (accountId === 'acc-b') return { host: '127.0.0.1', port: portB };
      return null;
    },
  });
  const muxPort = await listenServer(mux);
  t.after(() => {
    mux.close();
    upstreamA.close();
    upstreamB.close();
  });

  const connectReq = Buffer.from([0x05, 0x01, 0x00, 0x03, 0x07, ...Buffer.from('api.com'), 0x01, 0xbb]);

  const badAuth = await sendRawSocks5({ port: muxPort, username: 'acc-a', password: 'wrong', payload: connectReq });
  assert.equal(badAuth.stage, 'auth');
  assert.deepEqual(badAuth.reply, Buffer.from([0x01, 0x01]));

  const unbound = await sendRawSocks5({ port: muxPort, username: 'acc-unbound', password: 'secret-gateway-token', payload: connectReq });
  assert.equal(unbound.stage, 'tunnel');
  assert.equal(unbound.reply[0], 0x05);
  assert.equal(unbound.reply[1], 0x04);

  const resA = await sendRawSocks5({ port: muxPort, username: 'acc-a', password: 'secret-gateway-token', payload: connectReq });
  assert.equal(resA.stage, 'tunnel');
  assert.ok(resA.reply.toString('utf8').startsWith('ECHO:PHONE_A:'));

  const resB = await sendRawSocks5({ port: muxPort, username: 'acc-b', password: 'secret-gateway-token', payload: connectReq });
  assert.equal(resB.stage, 'tunnel');
  assert.ok(resB.reply.toString('utf8').startsWith('ECHO:PHONE_B:'));
});

test('HTTP control server requires gateway token on instance endpoints', async (t) => {
  const fakeManager = {
    instances: new Map(),
    hasDefaultAuthKey: () => false,
    getStatus: async (accountId) => ({ accountId, backendState: 'NotStarted', running: false, hasServerAuthKey: false, exitNodes: [] }),
    ensureConnected: async (accountId) => ({ accountId, backendState: 'NeedsLogin', running: false, authUrl: 'https://login.tailscale.com/a/demo', hasServerAuthKey: false, exitNodes: [] }),
    stopInstance: async (accountId) => ({ accountId, stopped: true, purged: false }),
    resolveSocksUpstream: () => null,
  };
  const { httpServer, socksServer } = createGatewayServers({ manager: fakeManager, token: 'gw-token-123' });
  const httpPort = await listenServer(httpServer);
  t.after(() => {
    httpServer.close();
    socksServer.close();
  });

  const health = await fetch(`http://127.0.0.1:${httpPort}/healthz`);
  assert.equal(health.status, 200);

  const unauth = await fetch(`http://127.0.0.1:${httpPort}/v1/instances/acc-1/status`);
  assert.equal(unauth.status, 401);

  const authed = await fetch(`http://127.0.0.1:${httpPort}/v1/instances/acc-1/status`, {
    headers: { 'x-gateway-token': 'gw-token-123' },
  });
  assert.equal(authed.status, 200);
  const body = await authed.json();
  assert.equal(body.backendState, 'NotStarted');
});

test('gateway binds SOCKS identity to both account and expected exit', async (t) => {
  const upstream = createFakeUpstreamSocks5('EXPECTED_EXIT');
  const port = await listenServer(upstream);
  const { httpServer, socksServer } = createGatewayServers({
    token: 'token',
    manager: {
      resolveSocksUpstream: (accountId, exit) => accountId === 'a' && exit === '100.64.0.2' ? { port } : null,
    },
  });
  const muxPort = await listenServer(socksServer);
  t.after(() => { socksServer.close(); httpServer.close(); upstream.close(); });
  const payload = Buffer.from([5, 1, 0, 3, 7, ...Buffer.from('api.com'), 1, 187]);
  for (const username of ['a', 'a@100.64.0.1', 'b@100.64.0.2']) {
    const response = await sendRawSocks5({ port: muxPort, username, password: 'token', payload });
    assert.equal(response.reply[1], 4);
  }
  const response = await sendRawSocks5({ port: muxPort, username: 'a@100.64.0.2', password: 'token', payload });
  assert.ok(response.reply.toString().startsWith('ECHO:EXPECTED_EXIT:'));
});
