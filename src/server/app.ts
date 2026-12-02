import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { HealthResponse, MetaResponse } from '../shared/index.js';
import type { AppDatabase } from './db/client.js';
import { registerApiRoutes, type WorkspaceLimits } from './routes/api.js';

export type DbHealthCheck = () => Promise<boolean>;

export interface BuildAppOptions {
  logger?: boolean | { level: string; redact: readonly string[] };
  checkDb?: DbHealthCheck;
  db?: AppDatabase;
  nodeEnv?: string;
  adminPassword?: string;
  sessionSecret?: string;
  trustProxy?: boolean | string | string[];
  sandboxTtlMs?: number;
  sandboxMaxActive?: number;
  rateLimits?: {
    loginMaxPerWindow?: number;
    readMaxPerWindow?: number;
    writeMaxPerWindow?: number;
    forkMaxPerWindow?: number;
    importMaxPerWindow?: number;
    exportMaxPerWindow?: number;
  };
  workspaceLimits?: Partial<WorkspaceLimits>;
  staticDir?: string;
  version?: string;
}

export const DEFAULT_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'password',
  'token',
  '*.password',
  '*.token',
  'req.body.password',
  'err.params',
  '*.params',
] as const;

export const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['x-content-type-options', 'nosniff'],
  ['x-frame-options', 'DENY'],
  ['referrer-policy', 'strict-origin-when-cross-origin'],
  ['permissions-policy', 'camera=(), microphone=(), geolocation=()'],
  [
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  ],
];

function stripDrizzleBoundParams(text: string): string {
  return text.replace(/\nparams:[\s\S]*$/i, '\nparams: [REDACTED]');
}

export function sanitizeErrorForLog(err: unknown, depth: number = 0): Record<string, unknown> {
  if (depth > 3 || !err || typeof err !== 'object') {
    return { type: typeof err };
  }
  const e = err as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    stack?: unknown;
    cause?: unknown;
  };
  const name = typeof e.name === 'string' ? e.name : 'Error';
  const rawMessage = typeof e.message === 'string' ? e.message : 'Unexpected error';
  const out: Record<string, unknown> = {
    name,
    message: stripDrizzleBoundParams(rawMessage),
  };
  if (typeof e.code === 'string' || typeof e.code === 'number') {
    out.code = e.code;
  }
  if (typeof e.stack === 'string') {
    out.stack = stripDrizzleBoundParams(e.stack);
  }
  if (e.cause && typeof e.cause === 'object') {
    out.cause = sanitizeErrorForLog(e.cause, depth + 1);
  }
  return out;
}

function appendVaryCookie(reply: FastifyReply): void {
  const current = reply.getHeader('vary');
  if (current === undefined) {
    reply.header('vary', 'Cookie');
    return;
  }
  const existing = Array.isArray(current) ? current.join(', ') : String(current);
  if (existing.trim() === '*') return;
  const tokens = existing
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.includes('cookie')) {
    reply.header('vary', existing.length > 0 ? `${existing}, Cookie` : 'Cookie');
  }
}

function readPackageVersion(): string {
  try {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const pkgPath = resolve(currentDir, '../../package.json');
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // Fallback handled below when running outside the repository layout.
  }
  return '0.0.0-unknown';
}

export const PACKAGE_VERSION = readPackageVersion();

function defaultClientDir(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return resolve(currentDir, '../client');
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const trustProxy = options.trustProxy ?? false;
  const loggerOption =
    options.logger ??
    ({
      level: process.env.LOG_LEVEL ?? 'info',
      redact: [...DEFAULT_REDACT_PATHS],
    });

  const app = Fastify({
    logger:
      typeof loggerOption === 'boolean'
        ? loggerOption
        : { level: loggerOption.level, redact: [...loggerOption.redact] },
    bodyLimit: 5 * 1024 * 1024,
    trustProxy,
  });

  app.addHook('onSend', async (request, reply, payload) => {
    for (const [header, value] of SECURITY_HEADERS) {
      if (!reply.hasHeader(header)) {
        reply.header(header, value);
      }
    }
    const pathname = request.url.split('?')[0] ?? request.url;
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      if (!reply.hasHeader('cache-control')) {
        reply.header('cache-control', 'private, no-store');
      }
      appendVaryCookie(reply);
    } else if (pathname === '/health') {
      if (!reply.hasHeader('cache-control')) {
        reply.header('cache-control', 'no-store');
      }
    }
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const rawStatus = (error as { statusCode?: unknown } | null)?.statusCode;
    const statusCode =
      typeof rawStatus === 'number' &&
      Number.isInteger(rawStatus) &&
      rawStatus >= 400 &&
      rawStatus < 600
        ? rawStatus
        : 500;

    if (statusCode < 500) {
      const msg =
        error &&
        typeof error === 'object' &&
        typeof (error as { message?: unknown }).message === 'string' &&
        (error as { message: string }).message.length > 0
          ? (error as { message: string }).message
          : 'Bad Request';
      return reply.code(statusCode).send({ error: msg });
    }

    request.log.error({ err: sanitizeErrorForLog(error) }, 'unhandled request error');
    return reply.code(500).send({ error: 'Internal server error' });
  });

  app.register(fastifyCookie);

  app.get('/health', async (_request, reply) => {
    if (!options.checkDb) {
      const body: HealthResponse = { status: 'ok', db: 'not_configured' };
      return reply.code(200).send(body);
    }
    try {
      const ok = await options.checkDb();
      if (ok) {
        const body: HealthResponse = { status: 'ok', db: 'ok' };
        return reply.code(200).send(body);
      }
      const body: HealthResponse = { status: 'degraded', db: 'error' };
      return reply.code(503).send(body);
    } catch (err) {
      app.log.error({ err: sanitizeErrorForLog(err) }, 'database health check failed');
      const body: HealthResponse = { status: 'degraded', db: 'error' };
      return reply.code(503).send(body);
    }
  });

  app.get('/api/meta', async () => {
    const body: MetaResponse = {
      name: 'work-planner',
      version: options.version ?? PACKAGE_VERSION,
    };
    return body;
  });

  if (options.db) {
    registerApiRoutes(app, {
      db: options.db,
      nodeEnv: options.nodeEnv ?? process.env.NODE_ENV ?? 'development',
      adminPassword: options.adminPassword,
      sessionSecret: options.sessionSecret,
      trustProxy,
      sandboxTtlMs: options.sandboxTtlMs ?? 24 * 60 * 60 * 1000,
      sandboxMaxActive: options.sandboxMaxActive ?? 50,
      rateLimits: options.rateLimits,
      workspaceLimits: options.workspaceLimits,
    });
  }

  const staticDir = options.staticDir ?? defaultClientDir();
  if (existsSync(join(staticDir, 'index.html'))) {
    app.register(fastifyStatic, {
      root: staticDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((request, reply) => {
      const pathname = request.url.split('?')[0] ?? request.url;
      if (
        (request.method !== 'GET' && request.method !== 'HEAD') ||
        pathname === '/api' ||
        pathname.startsWith('/api/') ||
        pathname === '/health' ||
        pathname.startsWith('/assets/')
      ) {
        return reply.code(404).send({ error: 'Not Found' });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
