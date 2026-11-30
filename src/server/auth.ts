import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';

export const ADMIN_COOKIE_NAME = 'wp_admin';
export const SANDBOX_COOKIE_NAME = 'wp_sandbox';

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function verifyAdminPassword(
  candidate: string,
  configuredPassword: string | undefined,
): boolean {
  if (!configuredPassword || configuredPassword.length === 0) return false;
  return timingSafeEqual(sha256(candidate), sha256(configuredPassword));
}

function deriveSigningKey(
  configuredPassword: string | undefined,
  sessionSecret: string | undefined,
): Buffer | null {
  if (sessionSecret && sessionSecret.length >= 16) {
    return sha256(`wp-admin-signing:${sessionSecret}`);
  }
  if (configuredPassword && configuredPassword.length > 0) {
    return sha256(`wp-admin-signing:${configuredPassword}`);
  }
  return null;
}

export function createAdminSessionToken(
  configuredPassword: string | undefined,
  sessionSecret: string | undefined,
  nowMs: number = Date.now(),
): string | null {
  const key = deriveSigningKey(configuredPassword, sessionSecret);
  if (!key) return null;
  const expiresAt = nowMs + ADMIN_SESSION_TTL_MS;
  const payload = `v1.${expiresAt}`;
  const sig = createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAdminSessionToken(
  token: string | undefined,
  configuredPassword: string | undefined,
  sessionSecret: string | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!token) return false;
  const key = deriveSigningKey(configuredPassword, sessionSecret);
  if (!key) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [version, expStr, providedSig] = parts;
  if (version !== 'v1' || !expStr || !providedSig) return false;
  if (!/^\d+$/.test(expStr)) return false;

  const expiresAt = Number(expStr);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowMs) return false;

  const payload = `${version}.${expStr}`;
  const expectedSig = createHmac('sha256', key).update(payload).digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function shouldUseSecureCookie(
  request: FastifyRequest,
  nodeEnv: string,
): boolean {
  if (nodeEnv === 'production') return true;
  const forwardedProto = request.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return request.protocol === 'https';
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(options: { maxRequests: number; windowMs: number; maxKeys?: number }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 5000;
  }

  check(key: string, nowMs: number = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const cutoff = nowMs - this.windowMs;
    const prev = this.hits.get(key);
    const recent = prev ? prev.filter((ts) => ts > cutoff) : [];

    if (recent.length >= this.maxRequests) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }

    recent.push(nowMs);
    this.hits.set(key, recent);

    // Prevent unbounded memory growth under IP-spray attacks.
    if (this.hits.size > this.maxKeys) {
      for (const [k, timestamps] of this.hits) {
        if (timestamps.every((ts) => ts <= cutoff)) {
          this.hits.delete(k);
        }
        if (this.hits.size <= this.maxKeys) break;
      }
      if (this.hits.size > this.maxKeys) {
        const oldestKey = this.hits.keys().next().value;
        if (oldestKey !== undefined) this.hits.delete(oldestKey);
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }
}
