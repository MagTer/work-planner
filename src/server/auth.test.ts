import { describe, expect, it } from 'vitest';
import {
  createAdminSessionToken,
  AdminPasswordCheckBusyError,
  isSameOriginRequest,
  MAX_INFLIGHT_SCRYPT,
  rateLimitKeyFromIp,
  resolveClientIp,
  SlidingWindowRateLimiter,
  verifyAdminPassword,
  verifyAdminSessionToken,
} from './auth.js';

describe('admin auth helpers', () => {
  it('verifies passwords asynchronously via slow KDF and fails closed on unconfigured or malformed input', async () => {
    const check = verifyAdminPassword('secret-pass', 'secret-pass');
    expect(check).toBeInstanceOf(Promise);
    expect(await check).toBe(true);

    expect(await verifyAdminPassword('secret-pass', undefined)).toBe(false);
    expect(await verifyAdminPassword('secret-pass', '')).toBe(false);
    expect(await verifyAdminPassword('', 'secret-pass')).toBe(false);
    expect(await verifyAdminPassword('wrong', 'secret-pass')).toBe(false);
    expect(await verifyAdminPassword('a'.repeat(300), 'a'.repeat(300))).toBe(false);
    // Malformed non-string payloads must fail closed rather than throwing (guards skill)
    expect(
      await (verifyAdminPassword as unknown as (a: unknown, b: unknown) => Promise<boolean>)(
        12345,
        'secret-pass',
      ),
    ).toBe(false);
    expect(
      await (verifyAdminPassword as unknown as (a: unknown, b: unknown) => Promise<boolean>)(
        { password: 'secret-pass' },
        'secret-pass',
      ),
    ).toBe(false);
  });

  it('refuses to answer, rather than answering false, when every password check slot is busy', async () => {
    // A false here reads as "wrong password" to the login route: when the check was not
    // performed, the caller must be able to tell (review of pull request 23, 2026-12-18).
    const saturating = Array.from({ length: MAX_INFLIGHT_SCRYPT }, (_, i) =>
      verifyAdminPassword(`wrong-${i}`, 'secret-pass'),
    );
    await expect(verifyAdminPassword('secret-pass', 'secret-pass')).rejects.toBeInstanceOf(
      AdminPasswordCheckBusyError,
    );
    expect(await Promise.all(saturating)).toEqual(saturating.map(() => false));
    expect(await verifyAdminPassword('secret-pass', 'secret-pass')).toBe(true);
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

  it('protects blocked keys from single-hit churn without locking out unseen clients when all slots hold blocks', () => {
    const limiter = new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 10_000, maxKeys: 3 });
    expect(limiter.check('attacker', 1000).allowed).toBe(true);
    expect(limiter.check('attacker', 1100).allowed).toBe(true);
    expect(limiter.check('attacker', 1200).allowed).toBe(false);

    // Churn 20 distinct single-hit keys within the active window
    for (let i = 0; i < 20; i++) {
      expect(limiter.check(`churn-${i}`, 1500 + i).allowed).toBe(true);
    }
    // Blocked attacker MUST remain blocked under single-hit churn
    expect(limiter.check('attacker', 2000).allowed).toBe(false);

    // When every slot in maxKeys holds a blocked key, an unseen client is admitted by evicting
    // the soonest-expiring block (bot-1) rather than globally 429-locking out legitimate users.
    const tiny = new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 10_000, maxKeys: 2 });
    tiny.check('bot-1', 1000);
    tiny.check('bot-1', 1100);
    expect(tiny.check('bot-1', 1200).allowed).toBe(false);
    tiny.check('bot-2', 2000);
    tiny.check('bot-2', 2100);
    expect(tiny.check('bot-2', 2200).allowed).toBe(false);

    expect(tiny.check('admin-ip', 2500).allowed).toBe(true);
    expect(tiny.check('bot-2', 2600).allowed).toBe(false);
  });

  it('groups IPv6 rate-limit keys by /64 subnet and canonicalizes IPv4-mapped IPv6 addresses', () => {
    expect(rateLimitKeyFromIp('2001:db8:abcd:12::1')).toBe('2001:db8:abcd:12::/64');
    expect(rateLimitKeyFromIp('2001:0db8:ABCD:0012:dead:beef:cafe:9999')).toBe(
      '2001:db8:abcd:12::/64',
    );
    expect(rateLimitKeyFromIp('2001:db8:abcd:13::1')).toBe('2001:db8:abcd:13::/64');
    expect(rateLimitKeyFromIp('::ffff:198.51.100.42')).toBe('198.51.100.42');
    expect(rateLimitKeyFromIp('::ffff:c633:642a')).toBe('198.51.100.42');
    expect(rateLimitKeyFromIp('198.51.100.42')).toBe('198.51.100.42');
  });

  it('resolves CF-Connecting-IP only when immediate peer matches trustProxy and header is a single valid IP', () => {
    // Trusted internal proxy (e.g. Cilium Gateway / cloudflared in 10.0.0.0/8)
    expect(
      resolveClientIp(
        {
          ip: '10.42.0.15',
          headers: { 'cf-connecting-ip': '198.51.100.42' },
          raw: { socket: { remoteAddress: '10.42.0.8' } },
        },
        'loopback, uniquelocal',
      ),
    ).toBe('198.51.100.42');

    // IPv6 and IPv4-mapped IPv6 normalization
    expect(
      resolveClientIp(
        {
          ip: '127.0.0.1',
          headers: { 'cf-connecting-ip': '::ffff:198.51.100.42' },
          raw: { socket: { remoteAddress: '::ffff:10.42.0.8' } },
        },
        'loopback, uniquelocal',
      ),
    ).toBe('198.51.100.42');

    // Untrusted when trustProxy is false
    expect(
      resolveClientIp(
        {
          ip: '127.0.0.1',
          headers: { 'cf-connecting-ip': '198.51.100.42' },
          raw: { socket: { remoteAddress: '127.0.0.1' } },
        },
        false,
      ),
    ).toBe('127.0.0.1');

    // Direct public peer MUST NOT be able to spoof CF-Connecting-IP under "loopback, uniquelocal"
    expect(
      resolveClientIp(
        {
          ip: '203.0.113.99',
          headers: { 'cf-connecting-ip': '198.51.100.42' },
          raw: { socket: { remoteAddress: '203.0.113.99' } },
        },
        'loopback, uniquelocal',
      ),
    ).toBe('203.0.113.99');

    // Malformed, multi-value, array or non-string CF-Connecting-IP headers fall back safely
    for (const bad of [
      '198.51.100.1, 198.51.100.2',
      'not-an-ip',
      '',
      ['198.51.100.1', '198.51.100.2'],
      42 as unknown as string,
    ]) {
      expect(
        resolveClientIp(
          {
            ip: '198.51.100.77',
            headers: { 'cf-connecting-ip': bad },
            raw: { socket: { remoteAddress: '127.0.0.1' } },
          },
          'loopback, uniquelocal',
        ),
      ).toBe('198.51.100.77');
    }
  });
});
