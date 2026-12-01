import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { HealthResponse, MetaResponse } from '../shared/index.js';
import type { AppDatabase } from './db/client.js';
import { registerApiRoutes } from './routes/api.js';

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
    writeMaxPerWindow?: number;
    forkMaxPerWindow?: number;
    importMaxPerWindow?: number;
    exportMaxPerWindow?: number;
  };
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
    trustProxy: options.trustProxy ?? false,
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    for (const [header, value] of SECURITY_HEADERS) {
      if (!reply.hasHeader(header)) {
        reply.header(header, value);
      }
    }
    return payload;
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
      app.log.error({ err }, 'database health check failed');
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
      sandboxTtlMs: options.sandboxTtlMs ?? 24 * 60 * 60 * 1000,
      sandboxMaxActive: options.sandboxMaxActive ?? 50,
      rateLimits: options.rateLimits,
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
