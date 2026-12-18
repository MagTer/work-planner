import { createHash, createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';

export const ADMIN_COOKIE_NAME = 'wp_admin';
export const SANDBOX_COOKIE_NAME = 'wp_sandbox';

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
// The admin password bound, in UTF-8 bytes. One definition: config.ts refuses a longer
// configured password at startup and the login body schema refuses a longer candidate, both in
// this unit, so no password that passes startup can fail every login for its length.
export const MAX_PASSWORD_BYTES = 256;
const SCRYPT_KEYLEN = 32;
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 } as const;
export const MAX_INFLIGHT_SCRYPT = 32;

let inflightScrypt = 0;

// Thrown when every password check slot is taken and the candidate was never compared. A busy
// server must not answer like a wrong password: the login route maps this to 503 + Retry-After.
export class AdminPasswordCheckBusyError extends Error {
  constructor() {
    super('Admin password check capacity exhausted');
    this.name = 'AdminPasswordCheckBusyError';
  }
}
let cachedConfiguredKey: { cacheId: string; promise: Promise<Buffer> } | null = null;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function derivePasswordKeyAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function getConfiguredPasswordKey(
  configuredPassword: string,
  salt: Buffer,
): Promise<Buffer> {
  const cacheId = `${salt.toString('hex')}:${sha256(configuredPassword).toString('hex')}`;
  if (cachedConfiguredKey && cachedConfiguredKey.cacheId === cacheId) {
    return cachedConfiguredKey.promise;
  }
  const promise = derivePasswordKeyAsync(configuredPassword, salt).catch((err) => {
    if (cachedConfiguredKey?.promise === promise) cachedConfiguredKey = null;
    throw err;
  });
  cachedConfiguredKey = { cacheId, promise };
  return promise;
}

export async function verifyAdminPassword(
  candidate: string,
  configuredPassword: string | undefined,
  sessionSecret?: string,
): Promise<boolean> {
  if (typeof candidate !== 'string' || typeof configuredPassword !== 'string') {
    return false;
  }
  if (
    candidate.length === 0 ||
    configuredPassword.length === 0 ||
    Buffer.byteLength(candidate, 'utf8') > MAX_PASSWORD_BYTES ||
    Buffer.byteLength(configuredPassword, 'utf8') > MAX_PASSWORD_BYTES
  ) {
    return false;
  }
  if (inflightScrypt >= MAX_INFLIGHT_SCRYPT) {
    throw new AdminPasswordCheckBusyError();
  }

  const saltSeed =
    typeof sessionSecret === 'string' && sessionSecret.length >= 16 ? sessionSecret : '';
  const salt = sha256(`wp-admin-kdf-v1:${saltSeed}`);

  inflightScrypt += 1;
  try {
    const [candidateKey, configuredKey] = await Promise.all([
      derivePasswordKeyAsync(candidate, salt),
      getConfiguredPasswordKey(configuredPassword, salt),
    ]);
    if (candidateKey.length !== configuredKey.length) return false;
    return timingSafeEqual(candidateKey, configuredKey);
  } catch {
    return false;
  } finally {
    inflightScrypt -= 1;
  }
}

// Always requires configuredPassword and mixes it into key derivation so
// rotating or removing WORKPLANNER_ADMIN_PASSWORD immediately revokes sessions.
function deriveSigningKey(
  configuredPassword: string | undefined,
  sessionSecret: string | undefined,
): Buffer | null {
  if (typeof configuredPassword !== 'string' || configuredPassword.length === 0) return null;
  const salt =
    typeof sessionSecret === 'string' && sessionSecret.length >= 16 ? sessionSecret : '';
  return sha256(`wp-admin-signing:${salt}:${configuredPassword}`);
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
  if (typeof token !== 'string' || token.length === 0) return false;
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

export function isSameOriginRequest(
  request: Pick<FastifyRequest, 'headers'>,
): boolean {
  const secFetchSite = request.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
    return false;
  }
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || origin.length === 0) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const forwardedHost = request.headers['x-forwarded-host'];
  const rawHost = request.headers.host;
  const expectedHost = (
    (typeof forwardedHost === 'string'
      ? forwardedHost.split(',')[0]?.trim()
      : undefined) ||
    (typeof rawHost === 'string' ? rawHost : '')
  ).toLowerCase();
  return expectedHost.length > 0 && originHost === expectedHost;
}

export type TrustProxyConfig = boolean | string | readonly string[] | undefined;

export type PeerTrustChecker = (peerIp: string | undefined) => boolean;

function parseIpv6Hextets(canonicalIpv6: string): number[] | null {
  const parts = canonicalIpv6.split('::');
  if (parts.length > 2) return null;
  let groups: string[];
  if (parts.length === 1) {
    groups = canonicalIpv6.split(':');
    if (groups.length !== 8) return null;
  } else {
    const left = parts[0] ? parts[0].split(':') : [];
    const right = parts[1] ? parts[1].split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  }
  const hextets: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    hextets.push(Number.parseInt(g, 16));
  }
  return hextets;
}

function normalizeIpLiteral(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64 || /[\s,]/.test(trimmed)) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const v4Candidate = lower.slice(7);
    if (isIP(v4Candidate) === 4) {
      return v4Candidate;
    }
  }
  const family = isIP(lower);
  if (family === 4) return lower;
  if (family === 6) {
    let canonical = lower;
    try {
      const host = new URL(`http://[${lower}]`).hostname;
      canonical = host.slice(1, -1);
    } catch {
      return null;
    }
    const hextets = parseIpv6Hextets(canonical);
    if (
      hextets &&
      hextets[0] === 0 &&
      hextets[1] === 0 &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0 &&
      hextets[5] === 0xffff
    ) {
      const hi = hextets[6]!;
      const lo = hextets[7]!;
      return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    }
    return canonical;
  }
  return null;
}

/**
 * Canonicalizes an IP string into a rate-limit bucket key: IPv4 (including ::ffff: mapped
 * IPv4 in dotted or hex form) maps to its /32 address, and IPv6 maps to its /64 prefix so
 * rotating interface identifiers within one /64 allocation shares a single budget.
 */
export function rateLimitKeyFromIp(rawIp: string): string {
  if (typeof rawIp !== 'string' || rawIp.length === 0) return 'unknown';
  const normalized = normalizeIpLiteral(rawIp);
  if (!normalized) return rawIp;
  const family = isIP(normalized);
  if (family === 4) return normalized;
  if (family === 6) {
    const hextets = parseIpv6Hextets(normalized);
    if (hextets) {
      return `${hextets[0]!.toString(16)}:${hextets[1]!.toString(16)}:${hextets[2]!.toString(16)}:${hextets[3]!.toString(16)}::/64`;
    }
  }
  return normalized;
}

export function compileTrustProxy(trustProxy: TrustProxyConfig): PeerTrustChecker {
  if (!trustProxy) return () => false;
  if (trustProxy === true) return (peerIp) => typeof peerIp === 'string' && normalizeIpLiteral(peerIp) !== null;

  const entries = (typeof trustProxy === 'string' ? trustProxy.split(',') : trustProxy)
    .map((token) => (typeof token === 'string' ? token.trim().toLowerCase() : ''))
    .filter((token) => token.length > 0);

  if (entries.length === 0) return () => false;

  const blockList = new BlockList();
  for (const token of entries) {
    if (token === 'loopback') {
      blockList.addSubnet('127.0.0.0', 8, 'ipv4');
      blockList.addSubnet('::1', 128, 'ipv6');
      continue;
    }
    if (token === 'linklocal') {
      blockList.addSubnet('169.254.0.0', 16, 'ipv4');
      blockList.addSubnet('fe80::', 10, 'ipv6');
      continue;
    }
    if (token === 'uniquelocal') {
      blockList.addSubnet('10.0.0.0', 8, 'ipv4');
      blockList.addSubnet('172.16.0.0', 12, 'ipv4');
      blockList.addSubnet('192.168.0.0', 16, 'ipv4');
      blockList.addSubnet('fc00::', 7, 'ipv6');
      continue;
    }
    const slashIdx = token.indexOf('/');
    if (slashIdx > 0) {
      const addr = normalizeIpLiteral(token.slice(0, slashIdx));
      const prefix = Number(token.slice(slashIdx + 1));
      const family = addr ? isIP(addr) : 0;
      if (
        addr &&
        Number.isInteger(prefix) &&
        prefix >= 0 &&
        ((family === 4 && prefix <= 32) || (family === 6 && prefix <= 128))
      ) {
        blockList.addSubnet(addr, prefix, family === 4 ? 'ipv4' : 'ipv6');
      }
      continue;
    }
    const addr = normalizeIpLiteral(token);
    const family = addr ? isIP(addr) : 0;
    if (addr && (family === 4 || family === 6)) {
      blockList.addAddress(addr, family === 4 ? 'ipv4' : 'ipv6');
    }
  }

  return (peerIp: string | undefined): boolean => {
    if (typeof peerIp !== 'string') return false;
    const normalized = normalizeIpLiteral(peerIp);
    if (!normalized) return false;
    const family = isIP(normalized);
    if (family !== 4 && family !== 6) return false;
    return blockList.check(normalized, family === 4 ? 'ipv4' : 'ipv6');
  };
}

export function resolveClientIp(
  request: {
    ip?: string;
    headers: Record<string, string | string[] | undefined>;
    raw?: { socket?: { remoteAddress?: string } };
  },
  trustProxy?: TrustProxyConfig | PeerTrustChecker,
): string {
  const isTrustedPeer =
    typeof trustProxy === 'function' ? trustProxy : compileTrustProxy(trustProxy);
  const peerAddress = request.raw?.socket?.remoteAddress;

  if (isTrustedPeer(peerAddress)) {
    const rawCfIp = request.headers['cf-connecting-ip'];
    if (typeof rawCfIp === 'string') {
      const normalizedCf = normalizeIpLiteral(rawCfIp);
      if (normalizedCf) return normalizedCf;
    }
  }

  if (typeof request.ip === 'string' && request.ip.length > 0) {
    return normalizeIpLiteral(request.ip) ?? request.ip;
  }
  if (typeof peerAddress === 'string' && peerAddress.length > 0) {
    return normalizeIpLiteral(peerAddress) ?? peerAddress;
  }
  return 'unknown';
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

  private compact(cutoff: number): void {
    for (const [k, timestamps] of this.hits) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.hits.delete(k);
      } else if (active.length !== timestamps.length) {
        this.hits.set(k, active);
      }
    }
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

    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      this.compact(cutoff);
      if (this.hits.size >= this.maxKeys) {
        // Prefer evicting an unblocked key so single-hit churn cannot reset an active block.
        // If every slot holds an actively blocked key, evict the soonest-expiring block so
        // filling maxKeys cannot 429-lock out unseen clients globally.
        let unblockedKey: string | undefined;
        let soonestBlockedKey: string | undefined;
        let soonestBlockedTs = Infinity;
        for (const [k, timestamps] of this.hits) {
          if (timestamps.length < this.maxRequests) {
            unblockedKey = k;
            break;
          }
          const oldestTs = timestamps[0] ?? 0;
          if (oldestTs < soonestBlockedTs) {
            soonestBlockedTs = oldestTs;
            soonestBlockedKey = k;
          }
        }
        const victimKey = unblockedKey ?? soonestBlockedKey ?? this.hits.keys().next().value;
        if (victimKey !== undefined) {
          this.hits.delete(victimKey);
        }
      }
    }

    recent.push(nowMs);
    this.hits.set(key, recent);

    return { allowed: true, retryAfterSec: 0 };
  }
}
