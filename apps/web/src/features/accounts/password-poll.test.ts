import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/http';
import { passwordPollRetryMs } from './password-poll';

describe('password login status polling', () => {
  it('obeys Retry-After and never retries a credential submission', () => {
    expect(passwordPollRetryMs(new ApiError('limited', 429, undefined, 45), 3)).toBe(45_000);
    expect(passwordPollRetryMs({ status: 429 }, 2)).toBe(60_000);
  });
  it('retains a pending login after three transient failures, with bounded backoff', () => {
    expect([1, 2, 3, 4, 5, 99].map(n => passwordPollRetryMs(new Error('offline'), n)))
      .toEqual([1500, 3000, 6000, 12000, 15000, 15000]);
    expect(passwordPollRetryMs({ status: 503 }, 3)).toBe(6000);
    expect(passwordPollRetryMs({ status: 408 }, 3)).toBe(6000);
  });
  it('stops polling when a login is missing, unauthorized or expired', () => {
    for (const status of [401, 403, 404, 410, 422]) expect(passwordPollRetryMs({ status }, 1)).toBeNull();
  });
});
