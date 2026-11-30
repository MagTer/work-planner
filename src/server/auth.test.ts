import { describe, expect, it } from 'vitest';
import {
  createAdminSessionToken,
  SlidingWindowRateLimiter,
  verifyAdminPassword,
  verifyAdminSessionToken,
} from './auth.js';

describe('admin auth helpers', () => {
  it('verifies passwords in constant time and fails closed when unconfigured', () => {
    expect(verifyAdminPassword('secret-pass', undefined)).toBe(false);
    expect(verifyAdminPassword('secret-pass', '')).toBe(false);
    expect(verifyAdminPassword('wrong', 'secret-pass')).toBe(false);
    expect(verifyAdminPassword('secret-pass', 'secret-pass')).toBe(true);
  });

  it('signs and verifies admin tokens with expiry and tamper checks', () => {
    const now = 1_700_000_000_000;
    const token = createAdminSessionToken('admin-pass', undefined, now);
    expect(token).toBeTruthy();

    expect(verifyAdminSessionToken(token!, 'admin-pass', undefined, now + 1000)).toBe(true);
    expect(verifyAdminSessionToken(token!, 'other-pass', undefined, now + 1000)).toBe(false);
    expect(
      verifyAdminSessionToken(`${token!}x`, 'admin-pass', undefined, now + 1000),
    ).toBe(false);
    // Expired after 12h
    expect(
      verifyAdminSessionToken(
        token!,
        'admin-pass',
        undefined,
        now + 12 * 60 * 60 * 1000 + 1,
      ),
    ).toBe(false);
  });

  it('enforces sliding window rate limits and recovers after window passes', () => {
    const limiter = new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 10_000 });
    expect(limiter.check('1.2.3.4', 1000).allowed).toBe(true);
    expect(limiter.check('1.2.3.4', 2000).allowed).toBe(true);
    const blocked = limiter.check('1.2.3.4', 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
    // Different IP unaffected
    expect(limiter.check('5.6.7.8', 3000).allowed).toBe(true);
    // Window passed
    expect(limiter.check('1.2.3.4', 12_000).allowed).toBe(true);
  });
});
