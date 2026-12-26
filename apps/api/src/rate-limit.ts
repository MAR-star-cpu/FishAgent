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

export interface RateLimitStore {
  increment(key: string, windowMs: number): Promise<{ count: number; hits: number }>;
  close?(): Promise<void>;
}

/** In-process fallback store. Counts reset per window; never shared across processes. */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; hits: number; resetAt: number }>();

  async increment(key: string, windowMs: number): Promise<{ count: number; hits: number }> {
    const now = Date.now();
    const entry = this.windows.get(key);
    if (!entry || entry.resetAt <= now) {
      const fresh = { count: 1, hits: 0, resetAt: now + windowMs };
      this.windows.set(key, fresh);
      return { count: 1, hits: 0 };
    }
    entry.count += 1;
    return { count: entry.count, hits: entry.hits };
  }

  /** Test/support hook: record a hit for audit-threshold accounting. */
  noteHit(key: string): void {
    const entry = this.windows.get(key);
    if (entry) entry.hits += 1;
  }
}

/** Redis store: INCR + first-write EXPIRE, one key per tier/key/window. */
export class RedisRateLimitStore implements RateLimitStore {
  private readonly redis: Redis;
  private readonly prefix: string;

  constructor(redisUrl: string, prefix = 'xianyu:rate-limit:v1') {
    this.prefix = prefix;
    this.redis = new Redis(redisUrl, {
      lazyConnect: true,
      connectTimeout: 1_000,
      enableReadyCheck: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (attempt: number) => Math.min(1_000, Math.max(100, attempt * 100)),
    });
    this.redis.on('error', () => { /* surfaced by increment() fallback */ });
  }

  async increment(key: string, windowMs: number): Promise<{ count: number; hits: number }> {
    const windowId = Math.floor(Date.now() / windowMs);
    const redisKey = `${this.prefix}:${windowId}:${key}`;
    const count = await this.redis.incr(redisKey);
    if (count === 1) await this.redis.pexpire(redisKey, windowMs);
    const hits = Number(await this.redis.get(`${redisKey}:hits`) ?? 0);
    return { count, hits };
  }

  async noteHit(key: string): Promise<void> {
    const windowId = Math.floor(Date.now() / 60_000);
    const redisKey = `${this.prefix}:${windowId}:${key}:hits`;
    const count = await this.redis.incr(redisKey);
    if (count === 1) await this.redis.pexpire(redisKey, 60_000);
  }

  async close(): Promise<void> {
    this.redis.disconnect();
  }
}

export class RateLimiter {
  private readonly memory = new MemoryRateLimitStore();
  private redisFailed = false;
  private warnedDegraded = false;

  constructor(private readonly redisStore?: RedisRateLimitStore, private readonly onDegraded?: (error: unknown) => void) {}

  async check(tier: RateLimitTier, key: string): Promise<RateLimitResult> {
    const { limit, windowMs } = RATE_LIMITS[tier];
    const namespaced = `${tier}:${key}`;
    let count = 0;
    let hits = 0;
    if (this.redisStore && !this.redisFailed) {
      try {
        ({ count, hits } = await this.redisStore.increment(namespaced, windowMs));
      } catch (error) {
        this.redisFailed = true;
        if (!this.warnedDegraded) {
          this.warnedDegraded = true;
          this.onDegraded?.(error);
          console.warn(JSON.stringify({ component: 'rate-limit', event: 'redis_degraded_fallback_memory', errorCode: error instanceof Error ? error.message : String(error) }));
        }
      }
    }
    if (!this.redisStore || this.redisFailed) {
      ({ count, hits } = await this.memory.increment(namespaced, windowMs));
    }
    const allowed = count <= limit;
    if (!allowed) {
      const newHits = hits + 1;
      if (this.redisStore && !this.redisFailed) {
        try { await this.redisStore.noteHit(namespaced); } catch { /* audit accounting is best effort */ }
      } else {
        this.memory.noteHit(namespaced);
      }
      const retryAfterSeconds = Math.max(1, Math.ceil(windowMs / 1000));
      if (newHits >= 3) {
        console.warn(JSON.stringify({ component: 'rate-limit', event: 'rate_limit_audit', tier, key: namespaced, hits: newHits, limit }));
      }
      return { allowed: false, limit, remaining: 0, retryAfterSeconds, auditThresholdReached: newHits >= 3 };
    }
    return { allowed: true, limit, remaining: limit - count, retryAfterSeconds: 0, auditThresholdReached: false };
  }

  async close(): Promise<void> {
    await this.redisStore?.close();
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
