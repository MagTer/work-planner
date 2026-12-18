import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp, PACKAGE_VERSION, sanitizeErrorForLog, SECURITY_HEADERS } from './app.js';
import { loadConfig } from './config.js';

describe('server config', () => {
  it('applies defaults and validates port range', () => {
    const cfg = loadConfig({});
    expect(cfg.HOST).toBe('0.0.0.0');
    expect(cfg.PORT).toBe(8000);
    expect(cfg.LOG_LEVEL).toBe('info');

    expect(() => loadConfig({ PORT: '70000' })).toThrow();
  });

  it('accepts a short admin password, rejects an empty or oversized one, and requires session secret in production', () => {
    // No minimum beyond non-empty: the operator's decision of 2026-12-18 while this is a proof of
    // concept (see the comment on WORKPLANNER_ADMIN_PASSWORD in config.ts).
    expect(loadConfig({ WORKPLANNER_ADMIN_PASSWORD: 'pw' }).WORKPLANNER_ADMIN_PASSWORD).toBe('pw');
    expect(
      loadConfig({
        NODE_ENV: 'production',
        WORKPLANNER_ADMIN_PASSWORD: 'pw',
        WORKPLANNER_SESSION_SECRET: 'session-secret-at-least-16!',
      }).WORKPLANNER_ADMIN_PASSWORD,
    ).toBe('pw');
    expect(() => loadConfig({ WORKPLANNER_ADMIN_PASSWORD: '' })).toThrow();
    expect(() => loadConfig({ WORKPLANNER_ADMIN_PASSWORD: 'a'.repeat(257) })).toThrow();
    // The bound is in UTF-8 bytes, the unit verifyAdminPassword hashes: a password that passes
    // startup must never fail every login for its length. 'ä' is two bytes.
    expect(() => loadConfig({ WORKPLANNER_ADMIN_PASSWORD: 'ä'.repeat(129) })).toThrow(/256 bytes/);
    expect(loadConfig({ WORKPLANNER_ADMIN_PASSWORD: 'ä'.repeat(128) }).WORKPLANNER_ADMIN_PASSWORD).toBe(
      'ä'.repeat(128),
    );
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        WORKPLANNER_ADMIN_PASSWORD: 'admin-secret-at-least-16!',
      }),
    ).toThrow(/WORKPLANNER_SESSION_SECRET/);

    const prodWithAdmin = loadConfig({
      NODE_ENV: 'production',
      WORKPLANNER_ADMIN_PASSWORD: 'admin-secret-at-least-16!',
      WORKPLANNER_SESSION_SECRET: 'session-secret-at-least-16!',
    });
    expect(prodWithAdmin.WORKPLANNER_ADMIN_PASSWORD).toBe('admin-secret-at-least-16!');

    const prodReadOnly = loadConfig({ NODE_ENV: 'production' });
    expect(prodReadOnly.WORKPLANNER_ADMIN_PASSWORD).toBeUndefined();
  });
});

describe('server scaffold routes', () => {
  it('returns 200 on /health when no database check is configured', async () => {
    const app = buildApp({ logger: false });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'not_configured' });
    await app.close();
  });

  it('returns 200 on /health when database check succeeds', async () => {
    const app = buildApp({ logger: false, checkDb: async () => true });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
    await app.close();
  });

  it('returns 503 on /health when database check returns false or throws', async () => {
    const appFalse = buildApp({ logger: false, checkDb: async () => false });
    const resFalse = await appFalse.inject({ method: 'GET', url: '/health' });
    expect(resFalse.statusCode).toBe(503);
    expect(resFalse.json()).toEqual({ status: 'degraded', db: 'error' });
    await appFalse.close();

    const appThrow = buildApp({
      logger: false,
      checkDb: async () => {
        throw new Error('connection refused');
      },
    });
    const resThrow = await appThrow.inject({ method: 'GET', url: '/health' });
    expect(resThrow.statusCode).toBe(503);
    expect(resThrow.json()).toEqual({ status: 'degraded', db: 'error' });
    await appThrow.close();
  });

  it('returns application metadata on /api/meta matching package.json by default', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(PACKAGE_VERSION).toBe(pkg.version);

    const app = buildApp({ logger: false });
    const res = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ name: 'work-planner', version: pkg.version });
    await app.close();
  });

  it('attaches hardened response security headers on every response', async () => {
    const app = buildApp({ logger: false });
    const res = await app.inject({ method: 'GET', url: '/api/meta' });
    for (const [header, value] of SECURITY_HEADERS) {
      expect(res.headers[header], header).toBe(value);
    }
    await app.close();
  });

  it('prevents CDN/browser caching on /api/* and /health while leaving static SPA routes cacheable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-cache-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html><title>SPA</title>');
      const app = buildApp({ logger: false, staticDir: dir });

      const apiRes = await app.inject({ method: 'GET', url: '/api/meta' });
      expect(apiRes.headers['cache-control']).toBe('private, no-store');
      expect(String(apiRes.headers.vary)).toContain('Cookie');

      const missingApi = await app.inject({ method: 'GET', url: '/api/export.xlsx' });
      expect(missingApi.headers['cache-control']).toBe('private, no-store');
      expect(String(missingApi.headers.vary)).toContain('Cookie');

      const healthRes = await app.inject({ method: 'GET', url: '/health' });
      expect(healthRes.headers['cache-control']).toBe('no-store');

      const spaRes = await app.inject({ method: 'GET', url: '/wheel' });
      expect(spaRes.statusCode).toBe(200);
      expect(String(spaRes.headers['cache-control'] ?? '')).not.toContain('no-store');

      await app.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redacts SQL and bound parameters from unhandled 500 errors while preserving 4xx client errors', async () => {
    const app = buildApp({ logger: false, nodeEnv: 'production' });
    app.get('/api/boom-sql', async () => {
      const dbErr = Object.assign(
        new Error(
          'Failed query: insert into "people" ("display_name", "note") values ($1, $2)\nparams: Bo Exempel,secret-token-xyz',
        ),
        {
          name: 'DrizzleQueryError',
          query: 'insert into "people" ("display_name", "note") values ($1, $2)',
          params: ['Bo Exempel', 'secret-token-xyz'],
          cause: Object.assign(new Error('relation "people" does not exist'), { code: '42P01' }),
        },
      );
      throw dbErr;
    });
    app.post('/api/echo', async (req) => ({ body: req.body }));

    const boom = await app.inject({ method: 'GET', url: '/api/boom-sql' });
    expect(boom.statusCode).toBe(500);
    expect(boom.json()).toEqual({ error: 'Internal server error' });
    expect(boom.body).not.toContain('Bo Exempel');
    expect(boom.body).not.toContain('secret-token-xyz');
    expect(boom.body).not.toContain('insert into');

    const sanitized = JSON.stringify(
      sanitizeErrorForLog(
        Object.assign(
          new Error(
            'Failed query: insert into "people" ("display_name") values ($1)\nparams: Bo Exempel,secret-token-xyz',
          ),
          { params: ['Bo Exempel', 'secret-token-xyz'] },
        ),
      ),
    );
    expect(sanitized).not.toContain('Bo Exempel');
    expect(sanitized).not.toContain('secret-token-xyz');
    expect(sanitized).toContain('[REDACTED]');

    const badJson = await app.inject({
      method: 'POST',
      url: '/api/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{"broken"',
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json()).toHaveProperty('error');

    await app.close();
  });

  it('does not serve raw src/client source files when running uncompiled without index.html', async () => {
    const app = buildApp({ logger: false });
    const tsxRes = await app.inject({ method: 'GET', url: '/App.tsx' });
    expect(tsxRes.statusCode).toBe(404);
    const rootRes = await app.inject({ method: 'GET', url: '/' });
    expect(rootRes.statusCode).toBe(404);
    await app.close();
  });

  it('serves SPA fallback for GET pages and 404 for unknown /api, /assets, or non-GET routes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wp-static-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html><title>SPA</title>');
      const app = buildApp({ logger: false, staticDir: dir });

      const pageRes = await app.inject({ method: 'GET', url: '/wheel' });
      expect(pageRes.statusCode).toBe(200);
      expect(pageRes.body).toContain('<title>SPA</title>');

      const apiRes = await app.inject({ method: 'GET', url: '/api/missing' });
      expect(apiRes.statusCode).toBe(404);

      const assetRes = await app.inject({ method: 'GET', url: '/assets/missing.js' });
      expect(assetRes.statusCode).toBe(404);

      const postRes = await app.inject({ method: 'POST', url: '/wheel' });
      expect(postRes.statusCode).toBe(404);

      await app.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
