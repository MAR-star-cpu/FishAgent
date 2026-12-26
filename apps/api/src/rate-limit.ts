import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';

/**
 * API rate limiting (P0-3 / D-04): fixed-window counters, three tiers.
 *
 * - login:    5 requests / minute per IP + account identifier
 *             (auth, register, bootstrap, password login, QR sessions,
 *             cookie login, invite redemption, verification)
 * - write:   60 requests / minute per session
 * - read:   300 requests / minute per session
 *
 * Counters live in Redis when a URL is configured; when Redis is
 * unavailable the limiter degrades to in-process memory counters and logs
 * a warning — it never degrades to "no limiting". A 429 response carries a
 * Retry-After header; the frontend renders "操作太频繁，X 秒后重试".
 */

export type RateLimitTier = 'login' | 'write' | 'read';

export const RATE_LIMITS: Record<RateLimitTier, { limit: number; windowMs: number }> = {
  login: { limit: 5, windowMs: 60_000 },
  write: { limit: 60, windowMs: 60_000 },
  read: { limit: 300, windowMs: 60_000 },
};

/** Paths (prefix-matched) that belong to the strict login tier. */
export const LOGIN_RATE_LIMIT_PATHS = [
  '/api/v1/auth/',
  '/api/v1/accounts/password-login',
  '/api/v1/verification-sessions',
  '/api/v1/verification/',
] as const;

export function classifyRateLimitTier(method: string, path: string): RateLimitTier {
  if (method === 'GET' || method === 'HEAD') return 'read';
  // Existing, authenticated sessions need many controller operations during a
  // single login. Submitting credentials, verification answers or retries is
  // still restricted even when the account is identified in the route.
  if (/^\/api\/v1\/verification-sessions\/[^/]+\/(presentation|claim|release|auto|request-human)$/.test(path)
    || /^\/api\/v1\/(accounts\/password-login|auth\/qr-sessions)\/[^/]+\/cancel$/.test(path)
    || path === '/api/v1/auth/logout' || path.startsWith('/api/v1/auth/invites/')) return 'write';
  if (/^\/api\/v1\/accounts\/[^/]+\/(password-login\/retry|login-sessions(?:\/[^/]+\/(renew|complete))?)$/i.test(path)) return 'login';
  return LOGIN_RATE_LIMIT_PATHS.some((prefix) => path.startsWith(prefix)) ? 'login' : 'write';
}

/** Use only the identity the matched handler actually authenticates. */
export function loginRateLimitSubject(path: string, body: Record<string, unknown>): string | undefined {
  const owner = /^\/api\/v1\/accounts\/([^/]+)\/(?:password-login\/retry|login-sessions)(?:\/|$)/i.exec(path);
  if (owner) {
    try { return decodeURIComponent(owner[1]); } catch { return undefined; }
  }
  const id = path === '/api/v1/accounts/password-login' ? body.account
    : path === '/api/v1/verification-sessions/retry' ? body.accountId ?? body.loginSessionId
    : /^\/api\/v1\/auth\/(password-login|register|bootstrap)$/.test(path) ? body.email : undefined;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window resets (0 when allowed). */
  retryAfterSeconds: number;
  /** True when this key has now hit the limit 3+ times in the current window. */
  auditThresholdReached: boolean;
}

/** Shared counters use a fixed wall-clock window across API processes. */
export interface RateLimitStore {
  increment(key: string, windowMs: number, windowId: number, minimum: number): Promise<number>;
  close?(): Promise<void>;
}

interface Counter {
  issued: number;
  sharedOffset: number;
  resetAt: number;
}

/** Keep the latest known count locally so an outage cannot reset this process's budget. */
export class MemoryRateLimitStore {
  private readonly windows = new Map<string, Counter>();
  private nextSweep = 0;

  reserve(key: string, windowMs: number, now: number, shared: boolean): Counter {
    if (now >= this.nextSweep) {
      for (const [id, entry] of this.windows) if (entry.resetAt <= now) this.windows.delete(id);
      this.nextSweep = now + windowMs;
    }
    let entry = this.windows.get(key);
    if (!entry || entry.resetAt <= now) {
      const resetAt = shared ? (Math.floor(now / windowMs) + 1) * windowMs : now + windowMs;
      entry = { issued: 0, sharedOffset: 0, resetAt };
      this.windows.set(key, entry);
    }
    entry.issued += 1;
    return entry;
  }
}

// Publish the locally observed lower bound after a fallback without replaying a
// possibly acknowledged increment. Value and expiry must change atomically.
const INCREMENT_WINDOW = `
  local previous = tonumber(redis.call('GET', KEYS[1]) or '0')
  local count = math.max(previous + 1, tonumber(ARGV[1]))
  redis.call('SET', KEYS[1], count, 'PX', ARGV[2])
  return count
`;

export class RedisRateLimitStore implements RateLimitStore {
  private readonly redis: Redis;
  private connecting?: Promise<void>;
  private closed = false;

  constructor(redisUrl: string, private readonly prefix = 'xianyu:rate-limit:v1') {
    this.redis = new Redis(redisUrl, {
      lazyConnect: true,
      connectTimeout: 1_000,
      commandTimeout: 1_000,
      enableReadyCheck: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
      retryStrategy: (attempt: number) => Math.min(1_000, Math.max(100, attempt * 100)),
    });
    this.redis.on('error', () => { /* surfaced by increment() fallback */ });
  }

  private async ready(): Promise<void> {
    if (this.closed) throw new Error('RATE_LIMIT_STORE_CLOSED');
    if (this.redis.status === 'ready') return;
    // Share the cold-start handshake. During reconnect ioredis owns the retry
    // timer, and new requests use local counters until the client is ready.
    if (!this.connecting && (this.redis.status === 'wait' || this.redis.status === 'end')) {
      // TCP can connect while Redis is still loading its dataset. Bound the
      // entire handshake, not just the TCP connection or an individual INFO.
      let timeout: NodeJS.Timeout;
      const deadline = new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('RATE_LIMIT_READY_TIMEOUT')), 1_000);
      });
      this.connecting = Promise.race([this.redis.connect(), deadline]).finally(() => {
        clearTimeout(timeout);
        this.connecting = undefined;
      });
    }
    if (!this.connecting) throw new Error('RATE_LIMIT_STORE_RECONNECTING');
    await this.connecting;
  }

  async increment(key: string, windowMs: number, windowId: number, minimum: number): Promise<number> {
    await this.ready();
    const redisKey = `${this.prefix}:${windowId}:${key}`;
    const count = await this.redis.eval(INCREMENT_WINDOW, 1, redisKey, minimum, windowMs);
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < minimum) {
      throw new Error('RATE_LIMIT_COUNTER_INVALID');
    }
    return count;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.redis.disconnect();
  }
}

export class RateLimiter {
  private readonly memory = new MemoryRateLimitStore();
  private warnedDegraded = false;

  constructor(private readonly redisStore?: RateLimitStore, private readonly onDegraded?: (error: unknown) => void) {}

  async check(tier: RateLimitTier, key: string): Promise<RateLimitResult> {
    const { limit, windowMs } = RATE_LIMITS[tier];
    const namespaced = `${tier}:${key}`;
    const now = Date.now();
    const local = this.memory.reserve(namespaced, windowMs, now, Boolean(this.redisStore));
    // Each request retains its own sequence even when replies arrive out of order.
    const sequence = local.issued;
    let count = local.sharedOffset + sequence;
    if (this.redisStore) {
      try {
        count = await this.redisStore.increment(namespaced, windowMs, Math.floor(now / windowMs), count);
        // A count of 5 for local request 1 means local request 2 has a floor
        // of 6, even if it already started. Old windows have their own object.
        local.sharedOffset = Math.max(local.sharedOffset, count - sequence);
        if (this.warnedDegraded) console.info(JSON.stringify({ component: 'rate-limit', event: 'redis_recovered' }));
        this.warnedDegraded = false;
      } catch {
        count = local.sharedOffset + sequence;
        if (!this.warnedDegraded) {
          this.warnedDegraded = true;
          this.onDegraded?.(new Error('RATE_LIMIT_STORE_UNAVAILABLE'));
          console.warn(JSON.stringify({ component: 'rate-limit', event: 'redis_degraded_fallback_memory' }));
        }
      }
    }
    if (count > limit) {
      const hits = count - limit;
      if (hits >= 3) {
        const keyHash = createHash('sha256').update(namespaced).digest('hex').slice(0, 16);
        console.warn(JSON.stringify({ component: 'rate-limit', event: 'rate_limit_audit', tier, keyHash, hits, limit }));
      }
      const retryAfterSeconds = Math.max(1, Math.ceil((local.resetAt - now) / 1000));
      return { allowed: false, limit, remaining: 0, retryAfterSeconds, auditThresholdReached: hits >= 3 };
    }
    return { allowed: true, limit, remaining: limit - count, retryAfterSeconds: 0, auditThresholdReached: false };
  }

  async close(): Promise<void> {
    await this.redisStore?.close?.();
  }
}

/** Builds the identity key for a request: login tier uses IP + account id, other tiers use the session cookie hash (or IP when anonymous). */
export function rateLimitKey(tier: RateLimitTier, input: { ip?: string; sessionHash?: string; accountId?: string }): string {
  if (tier === 'login') {
    const subject = createHash('sha256').update(input.accountId?.trim().toLowerCase() || 'unknown').digest('hex').slice(0, 32);
    return `ip:${input.ip ?? 'unknown'}:acct:${subject}`;
  }
  return `session:${input.sessionHash ?? `ip:${input.ip ?? 'unknown'}`}`;
}
