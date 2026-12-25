import net from 'node:net';

/**
 * Minimal RFC 1928 + RFC 1929 SOCKS5 multiplexer.
 *
 * Clients authenticate with username = <accountId> and password = <gatewayToken>.
 * After validating credentials, the router looks up that account's dedicated local
 * userspace tailscaled SOCKS5 endpoint (127.0.0.1:<port>) and splices the tunnel
 * directly into it. If the account has no active running exit-node instance, the
 * connection fails closed (never falls back to host networking).
 */
export function createSocks5Multiplexer({
  token,
  resolveUpstream,
  connectTimeoutMs = 10_000,
  logger = console,
}) {
  const server = net.createServer((client) => {
    client.setNoDelay(true);
    let closed = false;
    let upstream = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      client.destroy();
      if (upstream && !upstream.destroyed) upstream.destroy();
    };

    client.on('error', () => cleanup());

    void handleClient(client, {
      token,
      resolveUpstream,
      connectTimeoutMs,
      setUpstream: (sock) => { upstream = sock; },
      onClose: cleanup,
    }).catch((error) => {
      if (!closed) {
        logger.warn?.('[tailscale-gateway:socks5] connection failed:', error instanceof Error ? error.message : String(error));
        cleanup();
      }
    });
  });

  return server;
}

class SocketReader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.waiters = [];
    this.ended = false;
    this.error = null;

    this.onData = (chunk) => {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      this.flush();
    };
    this.onEnd = () => {
      this.ended = true;
      this.flush();
    };
    this.onError = (err) => {
      this.error = err;
      this.flush();
    };

    socket.on('data', this.onData);
    socket.once('end', this.onEnd);
    socket.once('close', this.onEnd);
    socket.once('error', this.onError);
  }

  flush() {
    while (this.waiters.length > 0) {
      const waiter = this.waiters[0];
      if (this.buffer.length >= waiter.size) {
        this.waiters.shift();
        const slice = this.buffer.subarray(0, waiter.size);
        this.buffer = this.buffer.subarray(waiter.size);
        waiter.resolve(slice);
        continue;
      }
      if (this.error) {
        this.waiters.shift();
        waiter.reject(this.error);
        continue;
      }
      if (this.ended) {
        this.waiters.shift();
        waiter.reject(new Error('unexpected EOF during SOCKS5 handshake'));
        continue;
      }
      break;
    }
  }

  readExact(size, timeoutMs = 10_000) {
    if (size === 0) return Promise.resolve(Buffer.alloc(0));
    if (this.buffer.length >= size) {
      const slice = this.buffer.subarray(0, size);
      this.buffer = this.buffer.subarray(size);
      return Promise.resolve(slice);
    }
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.reject(new Error('unexpected EOF during SOCKS5 handshake'));

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(entry);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('SOCKS5 handshake timeout'));
      }, timeoutMs);
      const entry = {
        size,
        resolve: (data) => { clearTimeout(timer); resolve(data); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      };
      this.waiters.push(entry);
    });
  }

  detach() {
    this.socket.off('data', this.onData);
    this.socket.off('end', this.onEnd);
    this.socket.off('close', this.onEnd);
    this.socket.off('error', this.onError);
    const remaining = this.buffer;
    this.buffer = Buffer.alloc(0);
    return remaining;
  }
}

async function handleClient(client, { token, resolveUpstream, connectTimeoutMs, setUpstream, onClose }) {
  const reader = new SocketReader(client);

  // 1. Client greeting: VER (1), NMETHODS (1), METHODS (NMETHODS)
  const greetingHead = await reader.readExact(2, connectTimeoutMs);
  if (greetingHead[0] !== 0x05) {
    client.end();
    return;
  }
  const methodsCount = greetingHead[1];
  const methods = await reader.readExact(methodsCount, connectTimeoutMs);

  // Require username/password auth (0x02) so every connection explicitly identifies its accountId.
  if (!methods.includes(0x02)) {
    client.end(Buffer.from([0x05, 0xff]));
    return;
  }
  client.write(Buffer.from([0x05, 0x02]));

  // 2. RFC 1929 Username/Password subnegotiation: VER(1)=0x01, ULEN(1), UNAME, PLEN(1), PASSWD
  const authHead = await reader.readExact(2, connectTimeoutMs);
  if (authHead[0] !== 0x01) {
    client.end(Buffer.from([0x01, 0x01]));
    return;
  }
  const ulen = authHead[1];
  const usernameBuf = await reader.readExact(ulen, connectTimeoutMs);
  const plenBuf = await reader.readExact(1, connectTimeoutMs);
  const passwordBuf = await reader.readExact(plenBuf[0], connectTimeoutMs);

  const accountId = usernameBuf.toString('utf8').trim();
  const providedToken = passwordBuf.toString('utf8');

  if (!accountId || (token && providedToken !== token)) {
    client.end(Buffer.from([0x01, 0x01]));
    return;
  }

  // 3. Look up the account's dedicated tailscaled SOCKS5 endpoint (Fail-Closed if inactive/unhealthy).
  const target = await resolveUpstream(accountId);
  if (!target || !target.port) {
    // Acknowledge auth succeeded, then reject the actual SOCKS5 CONNECT request with host unreachable (0x04)
    // so callers classify it as ACCOUNT_PROXY_UNREACHABLE rather than ACCOUNT_PROXY_AUTH_FAILED.
    client.write(Buffer.from([0x01, 0x00]));
    try {
      await reader.readExact(4, 3_000);
    } catch {
      client.end();
      return;
    }
    client.end(Buffer.from([0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    return;
  }

  // 4. Connect to the account's dedicated userspace tailscaled SOCKS5 server (no-auth on container loopback).
  const upstream = net.createConnection({ host: target.host || '127.0.0.1', port: target.port });
  setUpstream(upstream);
  upstream.setNoDelay(true);
  upstream.on('error', () => onClose());

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('upstream tailscaled connect timeout')), connectTimeoutMs);
    upstream.once('connect', () => { clearTimeout(timer); resolve(); });
    upstream.once('error', (err) => { clearTimeout(timer); reject(err); });
  });

  // Perform SOCKS5 No-Auth greeting with upstream tailscaled.
  const upstreamReader = new SocketReader(upstream);
  upstream.write(Buffer.from([0x05, 0x01, 0x00]));
  const upstreamReply = await upstreamReader.readExact(2, connectTimeoutMs);
  if (upstreamReply[0] !== 0x05 || upstreamReply[1] !== 0x00) {
    throw new Error(`upstream tailscaled rejected no-auth greeting: ${upstreamReply.toString('hex')}`);
  }

  // 5. Tell client auth succeeded, then splice raw streams so the client's SOCKS5 CONNECT
  // (including remote DNS domain ATYP=0x03) flows straight into that account's tailscaled.
  client.write(Buffer.from([0x01, 0x00]));
  const clientRemainder = reader.detach();
  const upstreamRemainder = upstreamReader.detach();

  if (clientRemainder.length > 0) upstream.write(clientRemainder);
  if (upstreamRemainder.length > 0) client.write(upstreamRemainder);

  client.pipe(upstream);
  upstream.pipe(client);
  client.once('close', onClose);
  upstream.once('close', onClose);
}
