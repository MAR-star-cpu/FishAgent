/** A failed read does not imply that the server stopped the login attempt. */
export function passwordPollRetryMs(cause: unknown, failureCount: number): number | null {
  const problem = cause && typeof cause === 'object' ? cause as { status?: unknown; retryAfterSeconds?: unknown } : {};
  const status = Number(problem.status);
  if (status === 429) {
    const seconds = Number(problem.retryAfterSeconds);
    return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : 60_000;
  }
  if (status >= 400 && status < 500 && status !== 408) return null;
  return Math.min(15_000, 1_500 * 2 ** Math.min(4, Math.max(failureCount - 1, 0)));
}
