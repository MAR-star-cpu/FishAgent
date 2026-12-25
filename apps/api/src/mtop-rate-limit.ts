/**
 * MTOP rate-limit detection, exponential backoff and per-account write
 * circuit breaker (P0-3 / D-05).
 *
 * - A response is rate-limited when its HTTP status is 429 or its `ret` /
 *   message text carries a known rate-limit marker.
 * - Rate-limited calls are retried with backoff 1s -> 2s -> 4s -> 8s,
 *   at most 3 retries. The delays are injected (sleepMs) so tests can
 *   run without waiting.
 * - 5 rate-limit events for one account inside 10 minutes pause that
 *   account's MTOP *writes* for 30 minutes. Reads are unaffected. The
 *   pause is enforced in XianyuMtopClient.call() for mutation APIs; when
 *   the circuit opens, the client reports MTOP_RATE_LIMIT_CIRCUIT_OPEN
 *   through onFailure, which the app maps to recordAccountDegraded so the
 *   event is visible on the account health page.
 */

export const MTOP_RATE_LIMIT_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000] as const;
export const MTOP_RATE_LIMIT_MAX_RETRIES = 3;
export const MTOP_CIRCUIT_WINDOW_MS = 10 * 60_000;
export const MTOP_CIRCUIT_THRESHOLD = 5;
export const MTOP_CIRCUIT_PAUSE_MS = 30 * 60_000;

const RATE_LIMIT_MARKERS = [
  'FAIL_SYS_RATE_LIMIT',
  'RATE_LIMIT',
  'TOO_MANY_REQUESTS',
  'FAIL_SYS_TOO_MANY',
  'FAIL_SYS_REQUEST_TOO_FREQUENT',
  '限流',
  '请求过于频繁',
  '访问过于频繁',
  '请求太频繁',
];

export function isMtopRateLimited(input: { status?: number; retMessage?: string; raw?: string }): boolean {
  if (input.status === 429) return true;
  const text = `${input.retMessage ?? ''} ${input.raw ?? ''}`;
  return RATE_LIMIT_MARKERS.some((marker) => text.includes(marker));
}

/** Mutation (write) MTOP APIs whose calls the circuit may pause. */
export const MTOP_MUTATION_APIS = new Set([
  'mtop.taobao.idle.logistic.consign.dummy',
  'mtop.taobao.idle.trade.user.adjust.price',
  'mtop.idle.pc.idleitem.publish',
]);

export class MtopRateLimitCircuit {
  private readonly events = new Map<string, number[]>();
  private readonly pausedUntil = new Map<string, number>();

  /** Records one rate-limit event. Returns the pause deadline when the circuit just opened. */
  recordRateLimit(adminId: string, accountId: string, now = Date.now()): { circuitOpened: boolean; pausedUntil: number } {
    const key = `${adminId}:${accountId}`;
    const windowStart = now - MTOP_CIRCUIT_WINDOW_MS;
    const kept = (this.events.get(key) ?? []).filter((at) => at > windowStart);
    kept.push(now);
    this.events.set(key, kept);
    const existing = this.pausedUntil.get(key) ?? 0;
    if (existing > now) return { circuitOpened: false, pausedUntil: existing };
    if (kept.length >= MTOP_CIRCUIT_THRESHOLD) {
      const until = now + MTOP_CIRCUIT_PAUSE_MS;
      this.pausedUntil.set(key, until);
      return { circuitOpened: true, pausedUntil: until };
    }
    return { circuitOpened: false, pausedUntil: 0 };
  }

  /** Epoch ms until which writes are paused for this account, or 0. */
  writePausedUntil(adminId: string, accountId: string, now = Date.now()): number {
    const until = this.pausedUntil.get(`${adminId}:${accountId}`) ?? 0;
    return until > now ? until : 0;
  }

  reset(): void {
    this.events.clear();
    this.pausedUntil.clear();
  }
}

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
