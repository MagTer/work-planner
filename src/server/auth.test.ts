import { describe, expect, it } from 'vitest';
import {
  createAdminSessionToken,
  isSameOriginRequest,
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

  it('signs and verifies admin tokens with expiry, tamper, and password-rotation checks', () => {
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

    // Even when a dedicated sessionSecret is configured, rotating or removing
    // ADMIN_PASSWORD invalidates existing tokens immediately.
    const withSecret = createAdminSessionToken('admin-pass', 'explicit-secret', now);
    expect(withSecret).toBeTruthy();
    expect(
      verifyAdminSessionToken(withSecret!, 'admin-pass', 'explicit-secret', now + 1000),
    ).toBe(true);
    expect(
      verifyAdminSessionToken(withSecret!, 'rotated-pass', 'explicit-secret', now + 1000),
    ).toBe(false);
    expect(
      verifyAdminSessionToken(withSecret!, undefined, 'explicit-secret', now + 1000),
    ).toBe(false);
    expect(createAdminSessionToken(undefined, 'explicit-secret', now)).toBeNull();
  });

  it('checks same-origin Origin / Sec-Fetch-Site headers for CSRF protection', () => {
    expect(isSameOriginRequest({ headers: { host: 'plan.ternstrom.net' } })).toBe(true);
    expect(
      isSameOriginRequest({
        headers: {
          host: 'plan.ternstrom.net',
          origin: 'https://plan.ternstrom.net',
          'sec-fetch-site': 'same-origin',
        },
      }),
    ).toBe(true);
    expect(
      isSameOriginRequest({
        headers: {
          host: 'plan.ternstrom.net',
          origin: 'https://evil.example.com',
        },
      }),
    ).toBe(false);
    expect(
      isSameOriginRequest({
        headers: {
          host: 'plan.ternstrom.net',
          'sec-fetch-site': 'cross-site',
        },
      }),
    ).toBe(false);
    expect(
      isSameOriginRequest({
        headers: {
          host: 'plan.ternstrom.net',
          origin: 'null',
        },
      }),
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
