import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp, PACKAGE_VERSION, SECURITY_HEADERS } from './app.js';
import { loadConfig } from './config.js';

describe('server config', () => {
  it('applies defaults and validates port range', () => {
    const cfg = loadConfig({});
    expect(cfg.HOST).toBe('0.0.0.0');
    expect(cfg.PORT).toBe(8000);
    expect(cfg.LOG_LEVEL).toBe('info');

    expect(() => loadConfig({ PORT: '70000' })).toThrow();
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
