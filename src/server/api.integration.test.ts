import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Evaluation, LeadCandidate, WorkspaceSnapshot } from '../shared/index.js';
import { buildApp } from './app.js';
import { MAX_INFLIGHT_SCRYPT, verifyAdminPassword } from './auth.js';
import { loadConfig } from './config.js';
import { createDatabase, type DatabaseHandle } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { workspaces } from './db/schema.js';
import { ensureCanonicalWorkspace, resetCanonicalWorkspace } from './db/seed.js';
import { buildFixtureWorkbook, FIXTURE_NAMES } from './xlsx/__fixtures__/teamPlanning.js';
import { buildWorkbookXlsx, type ExportRecords } from './xlsx/export.js';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const REQUIRE_DB_TESTS = process.env.REQUIRE_DB_TESTS === '1';

if (REQUIRE_DB_TESTS && !TEST_DATABASE_URL) {
  throw new Error('REQUIRE_DB_TESTS=1 but TEST_DATABASE_URL is not set');
}

function assertSafeTestDatabaseUrl(urlStr: string): void {
  const parsed = new URL(urlStr);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run destructive integration tests against database "${dbName}" — database name must end with "_test"`,
    );
  }
}

function extractCookieHeader(
  setCookies: string | string[] | undefined,
  name: string,
): string | undefined {
  const list = Array.isArray(setCookies)
    ? setCookies
    : setCookies
      ? [setCookies]
      : [];
  const match = list.find((c) => c.startsWith(`${name}=`));
  return match ? match.split(';')[0] : undefined;
}

describe.skipIf(!TEST_DATABASE_URL)('Postgres migrations, seed, sandbox & REST API', () => {
  let dbHandle: DatabaseHandle;
  let app: FastifyInstance;
  const ADMIN_PASS = 'test-admin-passcode-42';

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(TEST_DATABASE_URL!);
    dbHandle = createDatabase(TEST_DATABASE_URL!);
    // Clean slate for deterministic test run
    await dbHandle.sql`DROP SCHEMA IF EXISTS public CASCADE`;
    await dbHandle.sql`CREATE SCHEMA public`;

    const firstApplied = await runMigrations(dbHandle.sql);
    expect(firstApplied).toContain('0000_initial.sql');

    // Second & concurrent migration runs must be no-ops (advisory lock + idempotency)
    const [secondA, secondB] = await Promise.all([
      runMigrations(dbHandle.sql),
      runMigrations(dbHandle.sql),
    ]);
    expect(secondA).toEqual([]);
    expect(secondB).toEqual([]);

    const [canonicalA, canonicalB] = await Promise.all([
      ensureCanonicalWorkspace(dbHandle.db),
      ensureCanonicalWorkspace(dbHandle.db),
    ]);
    expect(canonicalB).toBe(canonicalA);
    const sameCanonicalId = await ensureCanonicalWorkspace(dbHandle.db);
    expect(sameCanonicalId).toBe(canonicalA);

    app = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: ADMIN_PASS,
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 3,
      rateLimits: {
        loginMaxPerWindow: 5,
        writeMaxPerWindow: 200,
        forkMaxPerWindow: 20,
      },
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (dbHandle) await dbHandle.close();
  });

  it('reports 200 healthy on /health against live Postgres', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
  });

  it('serves the rich 54-person synthetic canonical workspace with zero login wall', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/workspace' });
    expect(res.statusCode).toBe(200);
    const snap = res.json<WorkspaceSnapshot>();

    expect(snap.session.mode).toBe('canonical');
    expect(snap.session.isAdmin).toBe(false);
    expect(snap.teams).toHaveLength(12);
    expect(snap.teams.filter((t) => t.participatesInDeployRotation)).toHaveLength(5);
    expect(snap.people).toHaveLength(54);
    expect(snap.calendars.map((c) => c.code)).toEqual(['DE', 'DK', 'IN', 'NO', 'SE']);
    expect(snap.roleCapacityRules).toHaveLength(3);
    expect(snap.deploySlots.length).toBeGreaterThanOrEqual(70);
    expect(snap.planningItems.length).toBeGreaterThanOrEqual(30);

    // Split-team memberships (0.5 / 0.5) and cross-team managers (0 teams) exist
    const splitPeople = snap.people.filter((p) => p.teams.length === 2);
    expect(splitPeople.length).toBeGreaterThanOrEqual(3);
    expect(splitPeople.every((p) => p.teams.every((t) => t.weight === 0.5))).toBe(true);

    const crossTeam = snap.people.filter((p) => p.teams.length === 0);
    expect(crossTeam.length).toBeGreaterThanOrEqual(6);

    // All 5 absence statuses are seeded
    const statuses = new Set(snap.absences.map((a) => a.status));
    expect(statuses).toEqual(
      new Set(['confirmed', 'preliminary', 'half_day', 'parental_leave', 'other_leave']),
    );
  });

  it('transparently forks an ephemeral sandbox on first visitor write without mutating canonical', async () => {
    const canonicalSnap = (
      await app.inject({ method: 'GET', url: '/api/workspace' })
    ).json<WorkspaceSnapshot>();
    const targetSlot = canonicalSnap.deploySlots[0]!;
    const originalComment = targetSlot.comment;

    // Visitor immediately patches a canonical deploy slot with no prior sandbox cookie
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/deploy-slots/${targetSlot.id}`,
      payload: { comment: 'Visitor sandbox edit' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.headers['x-sandbox-forked']).toBe('true');

    const sandboxCookie = extractCookieHeader(
      patchRes.headers['set-cookie'],
      'wp_sandbox',
    );
    expect(sandboxCookie).toMatch(/^wp_sandbox=sbx_[0-9a-f]{24}$/);
    expect(patchRes.json().comment).toBe('Visitor sandbox edit');

    // Canonical remains completely unchanged for another visitor (no cookie)
    const freshSlots = (
      await app.inject({ method: 'GET', url: '/api/deploy-slots' })
    ).json<Array<{ id: string; comment: string | null }>>();
    const canonicalSlotAfter = freshSlots.find((s) => s.id === targetSlot.id);
    expect(canonicalSlotAfter?.comment).toBe(originalComment);

    // Visitor's own session reads their sandbox and reuses it on next write
    const sessRes = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sandboxCookie! },
    });
    expect(sessRes.json().mode).toBe('sandbox');

    const newTeamRes = await app.inject({
      method: 'POST',
      url: '/api/teams',
      headers: { cookie: sandboxCookie! },
      payload: { name: 'Sandbox Squad', shortCode: 'SBX', color: '#10b981' },
    });
    expect(newTeamRes.statusCode).toBe(201);
    expect(newTeamRes.headers['x-sandbox-forked']).toBeUndefined();

    // Resetting sandbox deletes it and returns to canonical
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/sandbox/reset',
      headers: { cookie: sandboxCookie! },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().mode).toBe('canonical');

    // Old sandbox cookie now falls back to canonical
    const afterResetSess = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: sandboxCookie! },
    });
    expect(afterResetSess.json().mode).toBe('canonical');
  });

  it('enforces maxActive LRU cap and expires stale sandboxes', async () => {
    const cookies: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/teams',
        payload: { name: `Ephemeral ${i}`, shortCode: `EP${i}`, color: '#6366f1' },
      });
      expect(res.statusCode).toBe(201);
      const cookie = extractCookieHeader(res.headers['set-cookie'], 'wp_sandbox');
      expect(cookie).toBeTruthy();
      cookies.push(cookie!);
    }

    // maxActive is 3 in this test app, so at most 3 non-canonical workspaces remain
    const nonCanonical = await dbHandle.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.isCanonical, false));
    expect(nonCanonical).toHaveLength(3);

    // The oldest sandbox (cookies[0]) was evicted -> falls back to canonical
    const oldestSess = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: cookies[0]! },
    });
    expect(oldestSess.json().mode).toBe('canonical');

    // Force-expire the latest sandbox and confirm fallback to canonical
    const newestSlug = cookies[3]!.replace('wp_sandbox=', '');
    await dbHandle.db
      .update(workspaces)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(workspaces.slug, newestSlug));

    const expiredSess = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { cookie: cookies[3]! },
    });
    expect(expiredSess.json().mode).toBe('canonical');
  });

  it('supports CRUD across teams, people, calendars, absences, role rules, deploy slots, and planning items with workspace isolation', async () => {
    // Create a dedicated sandbox via a team creation
    const teamRes = await app.inject({
      method: 'POST',
      url: '/api/teams',
      payload: {
        name: 'Reliability',
        shortCode: 'REL',
        color: '#0ea5e9',
        participatesInDeployRotation: true,
        rotationOrder: 6,
        minDevsOnDeploy: 2,
      },
    });
    expect(teamRes.statusCode).toBe(201);
    const cookie = extractCookieHeader(teamRes.headers['set-cookie'], 'wp_sandbox')!;
    const createdTeam = teamRes.json<{ id: string; name: string }>();

    // Duplicate team name -> 409
    const dupTeam = await app.inject({
      method: 'POST',
      url: '/api/teams',
      headers: { cookie },
      payload: { name: 'Reliability', shortCode: 'REL2', color: '#0ea5e9' },
    });
    expect(dupTeam.statusCode).toBe(409);

    // Patch team
    const patchTeam = await app.inject({
      method: 'PATCH',
      url: `/api/teams/${createdTeam.id}`,
      headers: { cookie },
      payload: { minDevsOnDeploy: 3 },
    });
    expect(patchTeam.statusCode).toBe(200);
    expect(patchTeam.json().minDevsOnDeploy).toBe(3);

    // Calendar + entry CRUD
    const calRes = await app.inject({
      method: 'POST',
      url: '/api/calendars',
      headers: { cookie },
      payload: { code: 'fi', name: 'Finland (FI)' },
    });
    expect(calRes.statusCode).toBe(201);
    const cal = calRes.json<{ id: string; code: string }>();
    expect(cal.code).toBe('FI');

    const emptyCalPatch = await app.inject({
      method: 'PATCH',
      url: `/api/calendars/${cal.id}`,
      headers: { cookie },
      payload: {},
    });
    expect(emptyCalPatch.statusCode).toBe(400);

    const dupCalPatch = await app.inject({
      method: 'PATCH',
      url: `/api/calendars/${cal.id}`,
      headers: { cookie },
      payload: { code: 'se' },
    });
    expect(dupCalPatch.statusCode).toBe(409);

    const calPatch = await app.inject({
      method: 'PATCH',
      url: `/api/calendars/${cal.id}`,
      headers: { cookie },
      payload: { code: 'fin', name: 'Finland (FIN)' },
    });
    expect(calPatch.statusCode).toBe(200);
    expect(calPatch.json().code).toBe('FIN');
    expect(calPatch.json().name).toBe('Finland (FIN)');
    expect(calPatch.json().entries).toEqual([]);

    const entryRes = await app.inject({
      method: 'POST',
      url: `/api/calendars/${cal.id}/entries`,
      headers: { cookie },
      payload: {
        startDate: '2026-12-06',
        endDate: '2026-12-06',
        name: 'Independence Day',
        kind: 'public_holiday',
      },
    });
    expect(entryRes.statusCode).toBe(201);
    const entry = entryRes.json<{ id: string }>();

    // Patch holiday entry with inverted date -> 400
    const badEntryPatch = await app.inject({
      method: 'PATCH',
      url: `/api/holiday-entries/${entry.id}`,
      headers: { cookie },
      payload: { endDate: '2026-12-05' },
    });
    expect(badEntryPatch.statusCode).toBe(400);

    // Person CRUD with split-team membership
    const snap = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
    ).json<WorkspaceSnapshot>();
    const platformTeam = snap.teams.find((t) => t.name === 'Platform')!;

    // Cross-workspace IDOR check: canonical calendar ID must be rejected inside sandbox
    const canonicalSnap = (
      await app.inject({ method: 'GET', url: '/api/workspace' })
    ).json<WorkspaceSnapshot>();
    const idorPerson = await app.inject({
      method: 'POST',
      url: '/api/people',
      headers: { cookie },
      payload: {
        displayName: 'Cross Tenant',
        role: 'Developer',
        calendarId: canonicalSnap.calendars[0]!.id,
        teams: [],
      },
    });
    expect(idorPerson.statusCode).toBe(400);

    // Duplicate teamIds rejected -> 400
    const dupTeamPerson = await app.inject({
      method: 'POST',
      url: '/api/people',
      headers: { cookie },
      payload: {
        displayName: 'Dup Team Person',
        role: 'Developer',
        calendarId: cal.id,
        teams: [
          { teamId: createdTeam.id, weight: 0.5 },
          { teamId: createdTeam.id, weight: 0.5 },
        ],
      },
    });
    expect(dupTeamPerson.statusCode).toBe(400);

    const personRes = await app.inject({
      method: 'POST',
      url: '/api/people',
      headers: { cookie },
      payload: {
        displayName: 'Aino Korhonen',
        role: 'Developer',
        managerName: 'Astrid Lindholm',
        calendarId: cal.id,
        teams: [
          { teamId: createdTeam.id, weight: 0.5 },
          { teamId: platformTeam.id, weight: 0.5 },
        ],
      },
    });
    expect(personRes.statusCode).toBe(201);
    const person = personRes.json<{ id: string; teams: Array<{ teamId: string; weight: number }> }>();
    expect(person.teams).toHaveLength(2);

    // Absence CRUD + range filtering
    const absRes = await app.inject({
      method: 'POST',
      url: '/api/absences',
      headers: { cookie },
      payload: {
        personId: person.id,
        startDate: '2026-12-07',
        endDate: '2026-12-09',
        status: 'preliminary',
        note: 'Tentative leave',
      },
    });
    expect(absRes.statusCode).toBe(201);
    const abs = absRes.json<{ id: string }>();

    const absFilter = await app.inject({
      method: 'GET',
      url: `/api/absences?personId=${person.id}&from=2026-12-01&to=2026-12-31`,
      headers: { cookie },
    });
    expect(absFilter.statusCode).toBe(200);
    expect(absFilter.json()).toHaveLength(1);

    const absPatch = await app.inject({
      method: 'PATCH',
      url: `/api/absences/${abs.id}`,
      headers: { cookie },
      payload: { status: 'confirmed' },
    });
    expect(absPatch.statusCode).toBe(200);
    expect(absPatch.json().status).toBe('confirmed');

    // Role capacity rule upsert
    const ruleRes = await app.inject({
      method: 'PUT',
      url: '/api/role-rules',
      headers: { cookie },
      payload: {
        role: 'UX',
        minAvailableWeekdays: 1,
        minAvailableDeployDays: 1,
      },
    });
    expect(ruleRes.statusCode).toBe(200);
    const rule = ruleRes.json<{ id: string; minAvailableWeekdays: number }>();
    expect(rule.minAvailableWeekdays).toBe(1);

    // Deploy slot create + duplicate conflict
    const slotRes = await app.inject({
      method: 'POST',
      url: '/api/deploy-slots',
      headers: { cookie },
      payload: {
        deployDate: '2027-07-06',
        status: 'deploy',
        leadTeamId: createdTeam.id,
        leadPersonId: person.id,
        comment: 'Extra summer deploy',
      },
    });
    expect(slotRes.statusCode).toBe(201);
    const slot = slotRes.json<{ id: string }>();

    const dupSlot = await app.inject({
      method: 'POST',
      url: '/api/deploy-slots',
      headers: { cookie },
      payload: { deployDate: '2027-07-06', status: 'freeze' },
    });
    expect(dupSlot.statusCode).toBe(409);

    // Planning item CRUD + stream filtering
    const itemRes = await app.inject({
      method: 'POST',
      url: '/api/planning-items',
      headers: { cookie },
      payload: {
        stream: 'hr',
        processArea: 'HR',
        title: 'Annual Pulse Follow-up',
        startDate: '2027-01-11',
        endDate: '2027-01-22',
        reminderDate: '2027-01-04',
        deadlineDate: '2027-01-22',
        ownerRole: 'Manager',
      },
    });
    expect(itemRes.statusCode).toBe(201);
    const item = itemRes.json<{ id: string }>();

    const itemFilter = await app.inject({
      method: 'GET',
      url: '/api/planning-items?stream=hr&from=2027-01-01&to=2027-01-31',
      headers: { cookie },
    });
    expect(itemFilter.statusCode).toBe(200);
    expect(itemFilter.json().some((i: { id: string }) => i.id === item.id)).toBe(true);

    // Cleanup deletions
    expect((await app.inject({ method: 'DELETE', url: `/api/planning-items/${item.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/deploy-slots/${slot.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/role-rules/${rule.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/absences/${abs.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/people/${person.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/holiday-entries/${entry.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/calendars/${cal.id}`, headers: { cookie } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/teams/${createdTeam.id}`, headers: { cookie } })).statusCode).toBe(204);
  });

  it('enforces admin passcode auth, canonical edits, canonical reset, and login rate limiting', async () => {
    // Non-admin cannot reset canonical
    const forbidden = await app.inject({ method: 'POST', url: '/api/admin/reset-canonical' });
    expect(forbidden.statusCode).toBe(403);

    // Bad password -> 401
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: 'wrong-password' },
    });
    expect(badLogin.statusCode).toBe(401);

    // Correct password -> 200 + wp_admin cookie
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: ADMIN_PASS },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().isAdmin).toBe(true);
    const adminCookie = extractCookieHeader(loginRes.headers['set-cookie'], 'wp_admin')!;
    expect(adminCookie).toBeTruthy();

    // Admin edits canonical directly (no sandbox fork)
    const addTeam = await app.inject({
      method: 'POST',
      url: '/api/teams',
      headers: { cookie: adminCookie },
      payload: { name: 'Admin Canonical Team', shortCode: 'ACT', color: '#f59e0b' },
    });
    expect(addTeam.statusCode).toBe(201);
    expect(addTeam.headers['x-sandbox-forked']).toBeUndefined();

    // Anonymous visitor sees the admin edit immediately
    const visitorTeams = (
      await app.inject({ method: 'GET', url: '/api/teams' })
    ).json<Array<{ name: string }>>();
    expect(visitorTeams.some((t) => t.name === 'Admin Canonical Team')).toBe(true);

    // Admin resets canonical back to clean 12 teams / 54 people
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/admin/reset-canonical',
      headers: { cookie: adminCookie },
    });
    expect(resetRes.statusCode).toBe(200);

    const teamsAfterReset = (
      await app.inject({ method: 'GET', url: '/api/teams' })
    ).json<Array<{ name: string }>>();
    expect(teamsAfterReset).toHaveLength(12);
    expect(teamsAfterReset.some((t) => t.name === 'Admin Canonical Team')).toBe(false);

    // Logout clears admin cookie
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/admin/logout',
      headers: { cookie: adminCookie },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(logoutRes.json().isAdmin).toBe(false);

    // Verify resetCanonicalWorkspace helper directly as well
    const newCanonicalId = await resetCanonicalWorkspace(dbHandle.db);
    expect(newCanonicalId).toBeTruthy();

    // Login rate limiting triggers 429 after maxPerWindow (5 total in this test)
    for (let i = 0; i < 4; i++) {
      await app.inject({
        method: 'POST',
        url: '/api/admin/login',
        payload: { password: 'bad' },
      });
    }
    const throttled = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: ADMIN_PASS },
    });
    expect(throttled.statusCode).toBe(429);
  });

  it('lets a short admin password from production config log in', async () => {
    // No minimum length beyond non-empty (operator's decision of 2026-12-18, proof of concept):
    // the configured value must survive loadConfig and unlock the admin session end to end.
    const config = loadConfig({
      NODE_ENV: 'production',
      WORKPLANNER_ADMIN_PASSWORD: 'pw',
      WORKPLANNER_SESSION_SECRET: 'session-secret-at-least-16!',
    });
    const shortApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: config.WORKPLANNER_ADMIN_PASSWORD,
      sessionSecret: config.WORKPLANNER_SESSION_SECRET,
    });
    try {
      const login = await shortApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        payload: { password: 'pw' },
      });
      expect(login.statusCode).toBe(200);
      expect(extractCookieHeader(login.headers['set-cookie'], 'wp_admin')).toBeDefined();
    } finally {
      await shortApp.close();
    }
  });

  it('lets the longest admin password startup accepts log in, counted in bytes', async () => {
    // 128 two-byte letters are 256 UTF-8 bytes: the largest password loadConfig accepts must
    // also pass the login body schema and the hash bound in verifyAdminPassword.
    const longPassword = 'ä'.repeat(128);
    const config = loadConfig({ WORKPLANNER_ADMIN_PASSWORD: longPassword });
    const longApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: config.WORKPLANNER_ADMIN_PASSWORD,
    });
    try {
      const login = await longApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        payload: { password: longPassword },
      });
      expect(login.statusCode).toBe(200);
    } finally {
      await longApp.close();
    }
  });

  it('answers 503 with Retry-After, never 401, when the password check could not run', async () => {
    const busyApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: ADMIN_PASS,
    });
    const saturating = Array.from({ length: MAX_INFLIGHT_SCRYPT }, (_, i) =>
      verifyAdminPassword(`wrong-${i}`, ADMIN_PASS),
    );
    try {
      const busy = await busyApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        payload: { password: ADMIN_PASS },
      });
      expect(busy.statusCode).toBe(503);
      expect(busy.headers['retry-after']).toBe('1');
      expect(busy.headers['set-cookie']).toBeUndefined();
      await Promise.all(saturating);
      const login = await busyApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        payload: { password: ADMIN_PASS },
      });
      expect(login.statusCode).toBe(200);
    } finally {
      await Promise.allSettled(saturating);
      await busyApp.close();
    }
  });

  it('caps team memberships per workspace on person create and on a team-list edit', async () => {
    const seedSnap = (await app.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
    const seedMemberships = seedSnap.people.reduce((sum, p) => sum + p.teams.length, 0);
    const teamA = seedSnap.teams[0]!.id;
    const calId = seedSnap.calendars[0]!.id;
    // Room for exactly one more membership than the seed holds.
    const capApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 5,
      workspaceLimits: { maxMemberships: seedMemberships + 1 },
    });
    try {
      const p1 = await capApp.inject({
        method: 'POST',
        url: '/api/people',
        payload: {
          displayName: 'Member Cap One',
          role: seedSnap.people[0]!.role,
          calendarId: calId,
          active: true,
          teams: [{ teamId: teamA, weight: 1 }],
        },
      });
      expect(p1.statusCode).toBe(201);
      const cookie = extractCookieHeader(p1.headers['set-cookie'], 'wp_sandbox')!;
      const sandbox = (
        await capApp.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
      ).json<WorkspaceSnapshot>();
      const sTeamA = sandbox.teams.find((t) => t.name === seedSnap.teams[0]!.name)!.id;
      const sTeamB = sandbox.teams.find((t) => t.name === seedSnap.teams[1]!.name)!.id;
      const sCal = sandbox.calendars[0]!.id;
      const createdId = sandbox.people.find((p) => p.displayName === 'Member Cap One')!.id;

      const p2 = await capApp.inject({
        method: 'POST',
        url: '/api/people',
        headers: { cookie },
        payload: {
          displayName: 'Member Cap Two',
          role: seedSnap.people[0]!.role,
          calendarId: sCal,
          active: true,
          teams: [{ teamId: sTeamA, weight: 1 }],
        },
      });
      expect(p2.statusCode).toBe(400);
      expect(p2.json<{ error: string }>().error).toMatch(/team memberships/i);

      // Replacing a person's list counts the new list instead of the old one: same size passes,
      // one more fails.
      const swap = await capApp.inject({
        method: 'PATCH',
        url: `/api/people/${createdId}`,
        headers: { cookie },
        payload: { teams: [{ teamId: sTeamB, weight: 1 }] },
      });
      expect(swap.statusCode).toBe(200);
      const grow = await capApp.inject({
        method: 'PATCH',
        url: `/api/people/${createdId}`,
        headers: { cookie },
        payload: {
          teams: [
            { teamId: sTeamA, weight: 0.5 },
            { teamId: sTeamB, weight: 0.5 },
          ],
        },
      });
      expect(grow.statusCode).toBe(400);
      expect(grow.json<{ error: string }>().error).toMatch(/team memberships/i);
    } finally {
      await capApp.close();
    }
  });

  it('guards against empty PATCH, default clobbering, concurrent reset, CSRF Origin, and X-Forwarded-For spoofing', async () => {
    const isolatedApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: ADMIN_PASS,
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 5,
      rateLimits: {
        loginMaxPerWindow: 3,
        writeMaxPerWindow: 200,
      },
    });

    try {
      const snap = (
        await isolatedApp.inject({ method: 'GET', url: '/api/workspace' })
      ).json<WorkspaceSnapshot>();

      // Empty {} PATCH must return 400 and MUST NOT fork a sandbox
      const emptySlotPatch = await isolatedApp.inject({
        method: 'PATCH',
        url: `/api/deploy-slots/${snap.deploySlots[0]!.id}`,
        payload: {},
      });
      expect(emptySlotPatch.statusCode).toBe(400);
      expect(emptySlotPatch.headers['x-sandbox-forked']).toBeUndefined();
      expect(emptySlotPatch.headers['set-cookie']).toBeUndefined();

      const emptyTeamPatch = await isolatedApp.inject({
        method: 'PATCH',
        url: `/api/teams/${snap.teams[0]!.id}`,
        payload: {},
      });
      expect(emptyTeamPatch.statusCode).toBe(400);
      expect(emptyTeamPatch.headers['x-sandbox-forked']).toBeUndefined();

      // Unpatched fields must not be clobbered by schema defaults
      const noDeploySlot = snap.deploySlots.find((s) => s.status === 'no_deploy')!;
      expect(noDeploySlot).toBeTruthy();
      const slotPatch = await isolatedApp.inject({
        method: 'PATCH',
        url: `/api/deploy-slots/${noDeploySlot.id}`,
        payload: { comment: 'Keep no_deploy status' },
      });
      expect(slotPatch.statusCode).toBe(200);
      expect(slotPatch.json().status).toBe('no_deploy');
      const sbxCookie = extractCookieHeader(slotPatch.headers['set-cookie'], 'wp_sandbox')!;

      const sbxSnap = (
        await isolatedApp.inject({
          method: 'GET',
          url: '/api/workspace',
          headers: { cookie: sbxCookie },
        })
      ).json<WorkspaceSnapshot>();

      const rotationTeam = sbxSnap.teams.find((t) => t.participatesInDeployRotation)!;
      const teamPatch = await isolatedApp.inject({
        method: 'PATCH',
        url: `/api/teams/${rotationTeam.id}`,
        headers: { cookie: sbxCookie },
        payload: { minDevsOnDeploy: 4 },
      });
      expect(teamPatch.statusCode).toBe(200);
      expect(teamPatch.json().color).toBe(rotationTeam.color);
      expect(teamPatch.json().participatesInDeployRotation).toBe(true);

      const splitPerson = sbxSnap.people.find((p) => p.teams.length === 2)!;
      const personPatchName = await isolatedApp.inject({
        method: 'PATCH',
        url: `/api/people/${splitPerson.id}`,
        headers: { cookie: sbxCookie },
        payload: { displayName: 'Renamed Split Dev' },
      });
      expect(personPatchName.statusCode).toBe(200);
      expect(personPatchName.json().role).toBe(splitPerson.role);
      expect(personPatchName.json().teams).toHaveLength(2);

      const personPatchTeams = await isolatedApp.inject({
        method: 'PATCH',
        url: `/api/people/${splitPerson.id}`,
        headers: { cookie: sbxCookie },
        payload: { teams: [{ teamId: rotationTeam.id, weight: 1 }] },
      });
      expect(personPatchTeams.statusCode).toBe(200);
      expect(personPatchTeams.json().teams).toEqual([
        { teamId: rotationTeam.id, weight: 1 },
      ]);

      // Admin login + cross-origin CSRF rejection + concurrent reset-canonical safety
      const loginRes = await isolatedApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        payload: { password: ADMIN_PASS },
      });
      expect(loginRes.statusCode).toBe(200);
      const adminCookie = extractCookieHeader(loginRes.headers['set-cookie'], 'wp_admin')!;
      expect(loginRes.headers['set-cookie']).toContain('SameSite=Strict');

      const csrfRes = await isolatedApp.inject({
        method: 'POST',
        url: '/api/admin/reset-canonical',
        headers: {
          cookie: adminCookie,
          origin: 'https://evil.ternstrom.net',
          host: 'plan.ternstrom.net',
        },
      });
      expect(csrfRes.statusCode).toBe(403);

      const [resetA, resetB] = await Promise.all([
        isolatedApp.inject({
          method: 'POST',
          url: '/api/admin/reset-canonical',
          headers: { cookie: adminCookie },
        }),
        isolatedApp.inject({
          method: 'POST',
          url: '/api/admin/reset-canonical',
          headers: { cookie: adminCookie },
        }),
      ]);
      expect(resetA.statusCode).toBe(200);
      expect(resetB.statusCode).toBe(200);

      // Spoofing X-Forwarded-For must NOT bypass login rate limiting (trustProxy=false)
      for (let i = 0; i < 2; i++) {
        await isolatedApp.inject({
          method: 'POST',
          url: '/api/admin/login',
          headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
          payload: { password: 'wrong' },
        });
      }
      const spoofedBlocked = await isolatedApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        headers: { 'x-forwarded-for': '198.51.100.99' },
        payload: { password: ADMIN_PASS },
      });
      expect(spoofedBlocked.statusCode).toBe(429);
    } finally {
      await isolatedApp.close();
    }
  });

  it('never creates sandboxes or evicts existing ones on failed visitor writes, enforces forkLimiter, and blocks spoofed leftmost XFF under production trustProxy', async () => {
    // Wipe non-canonical sandboxes first so we can assert exact counts cleanly
    await dbHandle.db.delete(workspaces).where(eq(workspaces.isCanonical, false));

    const cappedApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: ADMIN_PASS,
      trustProxy: 'loopback, uniquelocal',
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 1,
      rateLimits: {
        loginMaxPerWindow: 2,
        writeMaxPerWindow: 200,
        forkMaxPerWindow: 4,
      },
    });

    try {
      // Victim visitor creates the 1 allowed active sandbox
      const victimRes = await cappedApp.inject({
        method: 'POST',
        url: '/api/teams',
        headers: { 'x-forwarded-for': '198.51.100.1' },
        payload: { name: 'Victim Squad', shortCode: 'VIC', color: '#3b82f6' },
      });
      expect(victimRes.statusCode).toBe(201);
      const victimCookie = extractCookieHeader(victimRes.headers['set-cookie'], 'wp_sandbox')!;
      expect(victimCookie).toBeTruthy();

      // Cookieless visitor sends 3 failed writes (404 missing ID, 400 bad calendarId, 409 duplicate team name)
      const fail404 = await cappedApp.inject({
        method: 'PATCH',
        url: '/api/teams/00000000-0000-4000-8000-000000000099',
        headers: { 'x-forwarded-for': '198.51.100.2' },
        payload: { minDevsOnDeploy: 2 },
      });
      expect(fail404.statusCode).toBe(404);
      expect(fail404.headers['set-cookie']).toBeUndefined();
      expect(fail404.headers['x-sandbox-forked']).toBeUndefined();

      const fail400 = await cappedApp.inject({
        method: 'POST',
        url: '/api/people',
        headers: { 'x-forwarded-for': '198.51.100.2' },
        payload: {
          displayName: 'Bad Ref',
          role: 'Developer',
          calendarId: '00000000-0000-4000-8000-000000000099',
          teams: [],
        },
      });
      expect(fail400.statusCode).toBe(400);
      expect(fail400.headers['set-cookie']).toBeUndefined();

      const fail409 = await cappedApp.inject({
        method: 'POST',
        url: '/api/teams',
        headers: { 'x-forwarded-for': '198.51.100.2' },
        payload: { name: 'Platform', shortCode: 'PLT2', color: '#10b981' },
      });
      expect(fail409.statusCode).toBe(409);
      expect(fail409.headers['set-cookie']).toBeUndefined();

      // Victim sandbox MUST still be alive and untouched (only 1 non-canonical workspace exists)
      const victimSess = await cappedApp.inject({
        method: 'GET',
        url: '/api/session',
        headers: { cookie: victimCookie, 'x-forwarded-for': '198.51.100.1' },
      });
      expect(victimSess.json().mode).toBe('sandbox');

      const activeAfterFails = await dbHandle.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.isCanonical, false));
      expect(activeAfterFails).toHaveLength(1);

      // 4th fork attempt from 198.51.100.2 succeeds (uses its 4th slot), 5th is blocked with 429 by forkLimiter
      const okFork = await cappedApp.inject({
        method: 'POST',
        url: '/api/teams',
        headers: { 'x-forwarded-for': '198.51.100.2' },
        payload: { name: 'Legit New Squad', shortCode: 'LNS', color: '#f59e0b' },
      });
      expect(okFork.statusCode).toBe(201);

      const forkBlocked = await cappedApp.inject({
        method: 'POST',
        url: '/api/teams',
        headers: { 'x-forwarded-for': '198.51.100.2' },
        payload: { name: 'Spam Squad', shortCode: 'SPM', color: '#ef4444' },
      });
      expect(forkBlocked.statusCode).toBe(429);
      expect(forkBlocked.headers['retry-after']).toBeTruthy();

      // Under production default trustProxy="loopback, uniquelocal", spoofing the leftmost XFF hop
      // while Cloudflare appends the real client IP (198.51.100.77) cannot bypass loginLimiter.
      await cappedApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        headers: { 'x-forwarded-for': '203.0.113.1, 198.51.100.77' },
        payload: { password: 'bad1' },
      });
      await cappedApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        headers: { 'x-forwarded-for': '203.0.113.2, 198.51.100.77' },
        payload: { password: 'bad2' },
      });
      const proxyThrottled = await cappedApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        headers: { 'x-forwarded-for': '203.0.113.3, 198.51.100.77' },
        payload: { password: ADMIN_PASS },
      });
      expect(proxyThrottled.statusCode).toBe(429);
    } finally {
      await cappedApp.close();
    }
  });
  it('computes capacity, ranks leads, plans rotation and reports every planted seed collision (work-planner:WORK-PLANNER-U3)', async () => {
    await resetCanonicalWorkspace(dbHandle.db);
    const snap = (await app.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
    const teamId = (name: string) => snap.teams.find((t) => t.name === name)!.id;
    const personName = (id: string | null) => snap.people.find((p) => p.id === id)?.displayName;
    const slotOn = (date: string) => snap.deploySlots.find((s) => s.deployDate === date)!;

    // Daily capacity: Platform on 2026-12-08 (lead on vacation, one preliminary, one half day).
    const capRes = await app.inject({
      method: 'GET',
      url: '/api/capacity?from=2026-12-08&to=2026-12-08',
    });
    expect(capRes.statusCode).toBe(200);
    const cap = capRes.json<{ days: Array<{ teams: Array<{ teamId: string; developers: unknown }> }> }>();
    expect(cap.days[0]!.teams.find((t) => t.teamId === teamId('Platform'))!.developers).toEqual({
      total: 3.5,
      confirmed: 2,
      worstCase: 1,
    });
    const weekRes = await app.inject({
      method: 'GET',
      url: '/api/capacity?from=2026-12-07&to=2026-12-20&granularity=week',
    });
    expect(weekRes.json<{ weeks: Array<{ week: string }> }>().weeks.map((w) => w.week)).toEqual([
      '2026-W50',
      '2026-W51',
    ]);

    // Findings over December, judged from 2026-11-30.
    const findRes = await app.inject({
      method: 'GET',
      url: '/api/findings?from=2026-11-30&to=2026-12-31&today=2026-11-30',
    });
    expect(findRes.statusCode).toBe(200);
    const evaluation = findRes.json<Evaluation>();
    expect(evaluation.unknowns).toEqual([]);
    const summary = evaluation.findings.map((f) => {
      const d = f.details as Record<string, unknown>;
      const tag =
        (d.reason as string | undefined) ??
        (d.role as string | undefined) ??
        (d.problems as string[] | undefined)?.join('+') ??
        (d.phase as string | undefined);
      return `${f.date} ${f.severity} ${f.rule} ${tag}`;
    });
    expect(summary).toEqual(
      expect.arrayContaining([
        '2026-12-01 warning deploy_event_collision impacting_event',
        '2026-12-01 warning upcoming_reminder_or_deadline deadline_approaching',
        '2026-12-08 error deploy_lead_missing_or_absent lead_unavailable',
        '2026-12-08 warning deploy_team_low_capacity below_min_devs',
        '2026-12-08 warning deploy_event_collision impacting_event',
        '2026-12-15 error deploy_lead_missing_or_absent unassigned',
        '2026-12-15 error role_floor_breach Support',
        '2026-12-15 warning role_floor_breach Infra',
        '2026-12-18 info upcoming_reminder_or_deadline reminder_active',
      ]),
    );
    // Freeze-status slots over Christmas ship nothing, so capacity and collision rules skip them.
    // (Their lead is judged since I11; that rule's own tests cover it, not this seed by luck.)
    expect(
      summary.filter(
        (x) =>
          (x.startsWith('2026-12-22') || x.startsWith('2026-12-29')) &&
          !x.includes('deploy_lead_missing_or_absent'),
      ),
    ).toEqual([]);
    // Today defaults to the server's Stockholm date; the range is bounded.
    expect((await app.inject({ method: 'GET', url: '/api/findings' })).statusCode).toBe(200);
    const tooLong = await app.inject({
      method: 'GET',
      url: '/api/capacity?from=2026-01-01&to=2028-12-31',
    });
    expect(tooLong.statusCode).toBe(400);
    const backwards = await app.inject({
      method: 'GET',
      url: '/api/findings?from=2026-12-31&to=2026-12-01&today=2026-11-30',
    });
    expect(backwards.statusCode).toBe(400);

    // Lead candidates for 2026-12-08: the assigned lead ranks last.
    const slot1208 = slotOn('2026-12-08');
    const candRes = await app.inject({
      method: 'GET',
      url: `/api/deploy-slots/${slot1208.id}/lead-candidates?roles=Developer`,
    });
    expect(candRes.statusCode).toBe(200);
    const candidates = candRes.json<{ candidates: LeadCandidate[] }>().candidates;
    expect(candidates.map((c) => [c.displayName, c.coverage.status])).toEqual([
      ['Aarav Kulkarni', 'available'],
      ['Lukas Bergqvist', 'limited'],
      ['Klara Ekberg', 'limited'],
      ['Oskar Nyström', 'unavailable'],
    ]);
    expect(personName(slot1208.leadPersonId)).toBe('Oskar Nyström');

    // Rotation: hand 2026-12-01 to Walter and ripple. Preview writes nothing.
    const slot1201 = slotOn('2026-12-01');
    const rotation = { anchorSlotId: slot1201.id, teamId: teamId('Walter') };
    const preview = await app.inject({
      method: 'POST',
      url: '/api/deploy-slots/rotation/preview',
      payload: rotation,
    });
    expect(preview.statusCode).toBe(200);
    const assignments = preview.json<{ assignments: Array<{ deployDate: string; teamId: string; turnPosition: number }> }>().assignments;
    expect(assignments.slice(0, 5).map((a) => [a.deployDate, a.teamId, a.turnPosition])).toEqual([
      ['2026-12-01', teamId('Walter'), 1],
      ['2026-12-08', teamId('Walter'), 2],
      ['2026-12-15', teamId('Walter'), 3],
      // Freeze weeks use up the turn too: dev/test deploys still need a lead (operator, 2026-11-30).
      ['2026-12-22', teamId('Walter'), 4],
      ['2026-12-29', teamId('Engage'), 1],
    ]);

    const badTeam = await app.inject({
      method: 'POST',
      url: '/api/deploy-slots/rotation/preview',
      payload: { ...rotation, teamId: teamId('OtD') },
    });
    expect(badTeam.statusCode).toBe(400);
    expect(badTeam.json<{ code: string }>().code).toBe('team_not_in_rotation');

    // Apply as a visitor: forks a sandbox, rewrites it, leaves canonical alone.
    const applyRes = await app.inject({
      method: 'POST',
      url: '/api/deploy-slots/rotation/apply',
      payload: rotation,
    });
    expect(applyRes.statusCode).toBe(200);
    expect(applyRes.headers['x-sandbox-forked']).toBe('true');
    const sandboxCookie = extractCookieHeader(applyRes.headers['set-cookie'], 'wp_sandbox')!;
    const applied = applyRes.json<{ updated: number; changes: Array<{ leadPersonId: string | null }> }>();
    expect(applied.updated).toBeGreaterThan(0);

    const sandboxSnap = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie: sandboxCookie } })
    ).json<WorkspaceSnapshot>();
    const sbTeam = (name: string) => sandboxSnap.teams.find((t) => t.name === name)!.id;
    const sb1201 = sandboxSnap.deploySlots.find((s) => s.deployDate === '2026-12-01')!;
    expect(sb1201.leadTeamId).toBe(sbTeam('Walter'));
    // The old lead is not a Walter member, so the lead is cleared for a new pick.
    expect(sb1201.leadPersonId).toBeNull();

    const canonicalAfter = (await app.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
    expect(canonicalAfter.deploySlots.find((s) => s.id === slot1201.id)!.leadTeamId).toBe(
      slot1201.leadTeamId,
    );

    // The sandbox's findings now see the unassigned lead on 2026-12-01.
    const sbFindings = (
      await app.inject({
        method: 'GET',
        url: '/api/findings?from=2026-12-01&to=2026-12-01&today=2026-11-30',
        headers: { cookie: sandboxCookie },
      })
    ).json<Evaluation>();
    expect(
      sbFindings.findings.some(
        (f) => f.rule === 'deploy_lead_missing_or_absent' && f.date === '2026-12-01',
      ),
    ).toBe(true);
  });
  it('rotation apply reads slots under lock, so a concurrent slot edit is not judged from stale data', async () => {
    await resetCanonicalWorkspace(dbHandle.db);
    const snap = (await app.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
    const anchor = snap.deploySlots.find((s) => s.deployDate === '2026-12-01')!;
    const rotation = { anchorSlotId: anchor.id, teamId: anchor.leadTeamId! };

    // First apply re-states the current rotation; it forks a sandbox to edit.
    const first = await app.inject({
      method: 'POST',
      url: '/api/deploy-slots/rotation/apply',
      payload: rotation,
    });
    expect(first.statusCode).toBe(200);
    const cookie = extractCookieHeader(first.headers['set-cookie'], 'wp_sandbox')!;
    const sandbox = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
    ).json<WorkspaceSnapshot>();
    const target = sandbox.deploySlots.find((s) => s.deployDate === '2027-01-12')!;
    const plannedTeamId = target.leadTeamId!;
    const otherTeamId = sandbox.teams.find(
      (t) => t.participatesInDeployRotation && t.id !== plannedTeamId,
    )!.id;

    // A concurrent edit moves the target slot to another team and holds its row lock.
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => {
      locked = r;
    });
    const concurrentEdit = dbHandle.sql.begin(async (tx) => {
      await tx`UPDATE deploy_slots SET lead_team_id = ${otherTeamId} WHERE id = ${target.id}`;
      locked();
      await gate;
    });
    await lockTaken;

    const sandboxAnchor = sandbox.deploySlots.find((s) => s.deployDate === '2026-12-01')!;
    const applying = app.inject({
      method: 'POST',
      url: '/api/deploy-slots/rotation/apply',
      headers: { cookie },
      payload: { anchorSlotId: sandboxAnchor.id, teamId: sandboxAnchor.leadTeamId! },
    });
    // Give apply time to read; then let the concurrent edit commit.
    await new Promise((r) => setTimeout(r, 300));
    release();
    await concurrentEdit;
    const second = await applying;
    expect(second.statusCode).toBe(200);

    const after = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
    ).json<WorkspaceSnapshot>();
    // Apply must have seen the edit and put the slot back on the rotation's team.
    expect(after.deploySlots.find((s) => s.id === target.id)!.leadTeamId).toBe(plannedTeamId);

    // Apply takes the workspace lock before the slots, the order every path that locks both
    // follows (AGENTS.md): while another transaction holds the workspace row, apply waits.
    const workspaceId = target.workspaceId;
    let releaseWorkspace!: () => void;
    const workspaceGate = new Promise<void>((r) => {
      releaseWorkspace = r;
    });
    let workspaceLocked!: () => void;
    const workspaceLockTaken = new Promise<void>((r) => {
      workspaceLocked = r;
    });
    const workspaceHolder = dbHandle.sql.begin(async (tx) => {
      await tx`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR NO KEY UPDATE`;
      workspaceLocked();
      await workspaceGate;
    });
    await workspaceLockTaken;
    let thirdDone = false;
    const third = app
      .inject({
        method: 'POST',
        url: '/api/deploy-slots/rotation/apply',
        headers: { cookie },
        payload: { anchorSlotId: target.id, teamId: plannedTeamId },
      })
      .then((res) => {
        thirdDone = true;
        return res;
      });
    await new Promise((r) => setTimeout(r, 300));
    expect(thirdDone).toBe(false);
    releaseWorkspace();
    await workspaceHolder;
    expect((await third).statusCode).toBe(200);
  });

  it('imports Team Planning workbooks with forced anonymization into a sandbox and exports them back (work-planner:WORK-PLANNER-U4)', async () => {
    await resetCanonicalWorkspace(dbHandle.db);
    // A fresh app: the earlier tests spend the shared login limiter.
    const xApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: ADMIN_PASS,
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 10,
      rateLimits: { loginMaxPerWindow: 5, writeMaxPerWindow: 200, forkMaxPerWindow: 20, importMaxPerWindow: 30 },
    });
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const fixture = Buffer.from(buildFixtureWorkbook());
    const upload = (url: string, payload: Buffer, cookie?: string) =>
      xApp.inject({
        method: 'POST',
        url,
        headers: { 'content-type': XLSX, ...(cookie ? { cookie } : {}) },
        payload,
      });
    // Hyphen pieces and glued possessives count: a whole-word check cannot see those leaks.
    const leaks = (text: string) =>
      FIXTURE_NAMES.flatMap((n) => [n, ...n.split(/[\s-]+/)]).filter((p) =>
        new RegExp(`(?<![\\p{L}\\p{N}])${p}(?:s|:s|')?(?![\\p{L}\\p{N}])`, 'iu').test(text),
      );

    try {
      // Preview: parses and reports, writes nothing, forks nothing, names already scrubbed.
      const preview = await upload('/api/import/xlsx', fixture);
      expect(preview.statusCode).toBe(200);
      expect(preview.headers['set-cookie']).toBeUndefined();
      const report = preview.json<{ mode: string; report: { anonymized: boolean; counts: { people: number; absences: number } } }>();
      expect(report.mode).toBe('preview');
      expect(report.report.anonymized).toBe(true);
      expect(report.report.counts).toMatchObject({ people: 7, absences: 7 });
      // Dry-run diff (plan, unit 4): what the commit would replace, beside what it brings.
      expect(preview.json<{ replaces: Record<string, number> }>().replaces).toMatchObject({
        people: 54,
        teams: 12,
      });
      expect(leaks(preview.body)).toEqual([]);

      // A visitor may not switch the anonymizer off; refused, not silently overridden.
      const plainVisitor = await upload('/api/import/xlsx?anonymize=false', fixture);
      expect(plainVisitor.statusCode).toBe(403);
      expect(plainVisitor.json<{ code: string }>().code).toBe('anonymizer_required');

      // Hostile and wrong uploads.
      const doctype = await upload('/api/import/xlsx', Buffer.from(buildFixtureWorkbook({ doctype: true })));
      expect(doctype.statusCode).toBe(400);
      expect(doctype.json<{ code: string }>().code).toBe('xml_doctype');
      const tooBig = await upload('/api/import/xlsx', Buffer.alloc(5 * 1024 * 1024 + 1));
      expect(tooBig.statusCode).toBe(413);
      const notXlsx = await xApp.inject({
        method: 'POST',
        url: '/api/import/xlsx',
        headers: { 'content-type': 'application/json' },
        payload: { file: 'nope' },
      });
      expect(notXlsx.statusCode).toBe(415);
      // The workbook body parser belongs to the import route only (fifth PR #7 review): other
      // routes keep refusing binary bodies instead of buffering up to 5 MiB of them.
      const binaryElsewhere = await xApp.inject({
        method: 'POST',
        url: '/api/deploy-slots/rotation/preview',
        headers: { 'content-type': 'application/octet-stream' },
        payload: Buffer.alloc(1024),
      });
      expect(binaryElsewhere.statusCode).toBe(415);
      const crossOrigin = await xApp.inject({
        method: 'POST',
        url: '/api/import/xlsx',
        headers: { 'content-type': XLSX, origin: 'https://evil.example' },
        payload: fixture,
      });
      expect(crossOrigin.statusCode).toBe(403);

      // Two commits into one sandbox at once (twelfth PR #7 review): the workspace is locked for
      // the replace, so both succeed in turn and the result is one whole import, not a mix.
      const first = await upload('/api/import/xlsx?mode=commit', fixture);
      const raceCookie = extractCookieHeader(first.headers['set-cookie'], 'wp_sandbox')!;
      const [ra, rb] = await Promise.all([
        upload('/api/import/xlsx?mode=commit', fixture, raceCookie),
        upload('/api/import/xlsx?mode=commit', fixture, raceCookie),
      ]);
      expect([ra.statusCode, rb.statusCode]).toEqual([200, 200]);
      const raced = (
        await xApp.inject({ method: 'GET', url: '/api/workspace', headers: { cookie: raceCookie } })
      ).json<WorkspaceSnapshot>();
      expect(raced.people).toHaveLength(7);
      expect(raced.absences).toHaveLength(7);

      // Commit as a visitor: a sandbox is forked and replaced; canonical keeps its 54 people.
      const commit = await upload('/api/import/xlsx?mode=commit', fixture);
      expect(commit.statusCode).toBe(200);
      expect(commit.headers['x-sandbox-forked']).toBe('true');
      const cookie = extractCookieHeader(commit.headers['set-cookie'], 'wp_sandbox')!;
      const sandboxRes = await xApp.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } });
      const sandbox = sandboxRes.json<WorkspaceSnapshot>();
      expect(sandbox.people).toHaveLength(7);
      expect(sandbox.teams.map((t) => t.name).sort()).toEqual(['Alpha', 'Beta', 'Gamma']);
      expect(sandbox.calendars.map((c) => c.code)).toEqual(['SE']);
      expect(leaks(sandboxRes.body)).toEqual([]);
      const canonical = (await xApp.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
      expect(canonical.people).toHaveLength(54);

      // The engine runs on imported data.
      const findings = await xApp.inject({
        method: 'GET',
        url: '/api/findings?from=2025-10-27&to=2025-12-12&today=2025-11-01',
        headers: { cookie },
      });
      expect(findings.statusCode).toBe(200);
      expect(findings.json<Evaluation>().unknowns).toEqual([]);

      // Export the sandbox and import the export: the same records come back.
      const xlsx = await xApp.inject({ method: 'GET', url: '/api/export.xlsx', headers: { cookie } });
      expect(xlsx.statusCode).toBe(200);
      expect(xlsx.headers['content-type']).toBe(XLSX);
      const reimport = await upload('/api/import/xlsx', xlsx.rawPayload, cookie);
      expect(reimport.json<{ report: { counts: unknown } }>().report.counts).toEqual(
        report.report.counts,
      );
      const json = await xApp.inject({ method: 'GET', url: '/api/export.json', headers: { cookie } });
      expect(json.json<{ format: string; people: unknown[] }>()).toMatchObject({ format: 'work-planner/v1' });
      expect(json.json<{ people: unknown[] }>().people).toHaveLength(7);

      // Admin: may switch the anonymizer off (D2).
      const login = await xApp.inject({ method: 'POST', url: '/api/admin/login', payload: { password: ADMIN_PASS } });
      const adminCookie = extractCookieHeader(login.headers['set-cookie'], 'wp_admin')!;
      const adminPreview = await upload('/api/import/xlsx?anonymize=false', fixture, adminCookie);
      expect(adminPreview.statusCode).toBe(200);
      expect(adminPreview.json<{ report: { anonymized: boolean } }>().report.anonymized).toBe(false);
      // Into the admin's own sandbox, real names are allowed (D2: the admin may switch it off).
      const adminSandbox = await upload(
        '/api/import/xlsx?mode=commit&anonymize=false',
        fixture,
        `${cookie}; ${adminCookie}`,
      );
      expect(adminSandbox.statusCode).toBe(200);
      const adminSandboxBody = (
        await xApp.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
      ).body;
      expect(leaks(adminSandboxBody)).toEqual(expect.arrayContaining(['Bo Exempel']));
      // ...and, by the operator's decision of 2026-11-30 (J8), into canonical as well.
      const adminCanonical = await upload('/api/import/xlsx?mode=commit&anonymize=false', fixture, adminCookie);
      expect(adminCanonical.statusCode).toBe(200);
      const canonicalAfter = (await xApp.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
      expect(canonicalAfter.people).toHaveLength(7);
      await resetCanonicalWorkspace(dbHandle.db);
    } finally {
      await xApp.close();
    }

    // Seventh PR #7 review: a commit must not exceed Postgres's ~65,534 values per statement.
    // 6,000 demo items (13 values each) and 2,000 people in 12 teams (24,000 memberships, 3
    // values each) are each over that limit in a single INSERT.
    const big: ExportRecords = {
      teams: Array.from({ length: 12 }, (_, i) => ({
        id: `t${i}`, workspaceId: 'w', name: `Team ${i}`, shortCode: `T${i}`, color: '#000000',
        participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0,
      })),
      people: Array.from({ length: 2000 }, (_, i) => ({
        id: `p${i}`, workspaceId: 'w', displayName: `Person ${i}`, role: 'Developer', managerName: null,
        calendarId: 'c', active: true, teams: Array.from({ length: 12 }, (_, t) => ({ teamId: `t${t}`, weight: 1 / 12 })),
      })),
      calendars: [{ id: 'c', workspaceId: 'w', code: 'SE', name: 'SE', entries: [] }],
      absences: [],
      roleCapacityRules: [],
      deploySlots: [{ id: 's', workspaceId: 'w', deployDate: '2026-01-06', status: 'deploy', leadTeamId: null, leadPersonId: null, comment: null }],
      planningItems: Array.from({ length: 6000 }, (_, i) => ({
        id: `i${i}`, workspaceId: 'w', stream: 'demo' as const, processArea: null, title: `Demo ${i}`,
        startDate: `2026-${String(1 + (i % 12)).padStart(2, '0')}-10`, endDate: `2026-${String(1 + (i % 12)).padStart(2, '0')}-10`,
        reminderDate: null, deadlineDate: null, isTentative: false, ownerRole: null, recurrenceRule: null, notes: null,
      })),
    };
    const bigApp = buildApp({
      logger: false, db: dbHandle.db, checkDb: dbHandle.checkHealth, nodeEnv: 'test',
      sandboxTtlMs: 24 * 60 * 60 * 1000, sandboxMaxActive: 10,
    });
    try {
      const bigCommit = await bigApp.inject({
        method: 'POST',
        url: '/api/import/xlsx?mode=commit',
        headers: { 'content-type': XLSX },
        payload: Buffer.from(buildWorkbookXlsx(big)),
      });
      expect(bigCommit.statusCode).toBe(200);
      const bigCookie = extractCookieHeader(bigCommit.headers['set-cookie'], 'wp_sandbox')!;
      const bigSnap = (
        await bigApp.inject({ method: 'GET', url: '/api/workspace', headers: { cookie: bigCookie } })
      ).json<WorkspaceSnapshot>();
      expect(bigSnap.planningItems).toHaveLength(6000);
      expect(bigSnap.people).toHaveLength(2000);
      expect(bigSnap.people.reduce((n, p) => n + p.teams.length, 0)).toBe(24000);
      expect(bigSnap.people.every((p) => p.teams.length === 12)).toBe(true);
    } finally {
      await bigApp.close();
    }

    // R8: per-IP import budget.
    const limited = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 10,
      rateLimits: { importMaxPerWindow: 1, exportMaxPerWindow: 1 },
    });
    try {
      const send = () =>
        limited.inject({ method: 'POST', url: '/api/import/xlsx', headers: { 'content-type': XLSX }, payload: fixture });
      expect((await send()).statusCode).toBe(200);
      const second = await send();
      expect(second.statusCode).toBe(429);
      expect(second.headers['retry-after']).toBeTruthy();
      // Exports build whole workbooks on the request thread, so they have a budget too.
      expect((await limited.inject({ method: 'GET', url: '/api/export.xlsx' })).statusCode).toBe(200);
      const thirdExport = await limited.inject({ method: 'GET', url: '/api/export.json' });
      expect(thirdExport.statusCode).toBe(429);
    } finally {
      await limited.close();
    }
    // Several imports and a 6,000-item commit: ~2 s locally, over vitest's 5 s default on the CI
    // runner (measured 2026-11-30, timed out at 5,010 ms).
  }, 60_000);
  it('paints and erases absence ranges in one transaction, forking a visitor sandbox first (work-planner:WORK-PLANNER-U5)', async () => {
    const canonical = (await app.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
    const target = canonical.people.find(
      (p) => p.active && !canonical.absences.some((a) => a.personId === p.id && a.endDate >= '2027-02-01' && a.startDate <= '2027-02-28'),
    )!;
    expect(target).toBeDefined();

    type PaintResult = {
      personId: string;
      changes: { deleted: number; updated: number; created: number };
      absences: Array<{ id: string; startDate: string; endDate: string; status: string; note: string | null }>;
    };
    const inFeb = (r: PaintResult) =>
      r.absences
        .filter((a) => a.endDate >= '2027-02-01' && a.startDate <= '2027-02-28')
        .map((a) => [a.startDate, a.endDate, a.status]);

    // A visitor stroke on a canonical id forks a sandbox and lands on the remapped person.
    const first = await app.inject({
      method: 'POST',
      url: '/api/absences/paint',
      payload: { personId: target.id, startDate: '2027-02-01', endDate: '2027-02-12', status: 'confirmed', note: 'Ski trip' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.headers['x-sandbox-forked']).toBe('true');
    const cookie = extractCookieHeader(first.headers['set-cookie'], 'wp_sandbox')!;
    const painted = first.json<PaintResult>();
    expect(painted.personId).not.toBe(target.id);
    expect(inFeb(painted)).toEqual([['2027-02-01', '2027-02-12', 'confirmed']]);

    // A stroke inside the record splits it; the new status replaces, it does not stack.
    const split = (
      await app.inject({
        method: 'POST',
        url: '/api/absences/paint',
        headers: { cookie },
        payload: { personId: painted.personId, startDate: '2027-02-05', endDate: '2027-02-06', status: 'half_day' },
      })
    ).json<PaintResult>();
    expect(split.changes).toEqual({ deleted: 0, updated: 1, created: 2 });
    expect(inFeb(split)).toEqual([
      ['2027-02-01', '2027-02-04', 'confirmed'],
      ['2027-02-05', '2027-02-06', 'half_day'],
      ['2027-02-07', '2027-02-12', 'confirmed'],
    ]);
    expect(split.absences.find((a) => a.startDate === '2027-02-07')?.note).toBe('Ski trip');

    // Erasing across all three removes the middle and trims the outer two.
    const erased = (
      await app.inject({
        method: 'POST',
        url: '/api/absences/paint',
        headers: { cookie },
        payload: { personId: painted.personId, startDate: '2027-02-04', endDate: '2027-02-09', status: null },
      })
    ).json<PaintResult>();
    expect(erased.changes).toEqual({ deleted: 1, updated: 2, created: 0 });
    expect(inFeb(erased)).toEqual([
      ['2027-02-01', '2027-02-03', 'confirmed'],
      ['2027-02-10', '2027-02-12', 'confirmed'],
    ]);

    // Concurrent strokes on one person are serialized: no day ends up under two records.
    await Promise.all(
      (['preliminary', 'other_leave', 'confirmed', 'half_day'] as const).map((status, i) =>
        app.inject({
          method: 'POST',
          url: '/api/absences/paint',
          headers: { cookie },
          payload: { personId: painted.personId, startDate: `2027-02-1${i}`, endDate: '2027-02-20', status },
        }),
      ),
    );
    const after = (await app.inject({ method: 'GET', url: `/api/absences?personId=${painted.personId}`, headers: { cookie } })).json<
      Array<{ startDate: string; endDate: string }>
    >();
    const sorted = [...after].sort((a, b) => a.startDate.localeCompare(b.startDate));
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i]!.startDate > sorted[i - 1]!.endDate).toBe(true);
    }

    // Refusals: a person of another workspace, a reversed range.
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/absences/paint',
      headers: { cookie },
      payload: { personId: '00000000-0000-4000-8000-000000000000', startDate: '2027-02-01', endDate: '2027-02-01', status: 'confirmed' },
    });
    expect(foreign.statusCode).toBe(400);
    const reversed = await app.inject({
      method: 'POST',
      url: '/api/absences/paint',
      headers: { cookie },
      payload: { personId: painted.personId, startDate: '2027-02-02', endDate: '2027-02-01', status: 'confirmed' },
    });
    expect(reversed.statusCode).toBe(400);

    // The canonical workspace never saw any of it.
    const canonicalAfter = (await app.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
    expect(canonicalAfter.absences.filter((a) => a.personId === target.id)).toEqual(
      canonical.absences.filter((a) => a.personId === target.id),
    );
  });

  it('previews and applies annual recurrence year bootstrap atomically and idempotently (work-planner:WORK-PLANNER-U6)', async () => {
    const canonicalBefore = (
      await app.inject({ method: 'GET', url: '/api/workspace' })
    ).json<WorkspaceSnapshot>();

    // Preview is read-only: never forks a sandbox.
    const previewRes = await app.inject({
      method: 'POST',
      url: '/api/planning-items/bootstrap/preview',
      payload: { year: 2028, includePlanningItems: true, includeDeploySlots: true, deploysPerTeam: 4 },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.headers['x-sandbox-forked']).toBeUndefined();
    expect(previewRes.headers['set-cookie']).toBeUndefined();
    const preview = previewRes.json<{
      year: number;
      planningItemsToCreate: unknown[];
      deploySlotsToCreate: unknown[];
      unrecognizedRules: unknown[];
    }>();
    expect(preview.year).toBe(2028);
    expect(preview.planningItemsToCreate.length).toBeGreaterThan(20);
    expect(preview.deploySlotsToCreate).toHaveLength(52);
    expect(preview.unrecognizedRules).toEqual([]);

    // Apply as visitor forks a sandbox and persists both planning items and deploy slots.
    const applyRes = await app.inject({
      method: 'POST',
      url: '/api/planning-items/bootstrap/apply',
      payload: { year: 2028, includePlanningItems: true, includeDeploySlots: true, deploysPerTeam: 4 },
    });
    expect(applyRes.statusCode).toBe(200);
    expect(applyRes.headers['x-sandbox-forked']).toBe('true');
    const cookie = extractCookieHeader(applyRes.headers['set-cookie'], 'wp_sandbox')!;
    expect(cookie).toBeTruthy();
    const applied = applyRes.json<{
      year: number;
      createdPlanningItems: number;
      createdDeploySlots: number;
    }>();
    expect(applied.createdPlanningItems).toBe(preview.planningItemsToCreate.length);
    expect(applied.createdDeploySlots).toBe(52);

    // Repeating apply for 2028 in the same sandbox is a no-op (idempotent).
    const repeatRes = await app.inject({
      method: 'POST',
      url: '/api/planning-items/bootstrap/apply',
      headers: { cookie },
      payload: { year: 2028, includePlanningItems: true, includeDeploySlots: true, deploysPerTeam: 4 },
    });
    expect(repeatRes.statusCode).toBe(200);
    expect(repeatRes.json()).toMatchObject({
      year: 2028,
      createdPlanningItems: 0,
      createdDeploySlots: 0,
    });

    // Concurrent bootstrap requests for 2029 serialize cleanly on the workspace lock.
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/planning-items/bootstrap/apply',
        headers: { cookie },
        payload: { year: 2029, includePlanningItems: true, includeDeploySlots: true, deploysPerTeam: 4 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/planning-items/bootstrap/apply',
        headers: { cookie },
        payload: { year: 2029, includePlanningItems: true, includeDeploySlots: true, deploysPerTeam: 4 },
      }),
    ]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    const b1 = r1.json<{ createdPlanningItems: number; createdDeploySlots: number }>();
    const b2 = r2.json<{ createdPlanningItems: number; createdDeploySlots: number }>();
    expect(b1.createdDeploySlots + b2.createdDeploySlots).toBe(52);
    expect(Math.min(b1.createdDeploySlots, b2.createdDeploySlots)).toBe(0);
    expect(Math.min(b1.createdPlanningItems, b2.createdPlanningItems)).toBe(0);
    expect(Math.max(b1.createdPlanningItems, b2.createdPlanningItems)).toBeGreaterThan(20);

    // bootstrap/apply locks deploy_slots FOR UPDATE so an in-flight slot update finishes first
    // and bootstrap sees the updated lead team rather than stale data.
    const sandbox2029 = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
    ).json<WorkspaceSnapshot>();
    const last2029 = [...sandbox2029.deploySlots]
      .filter((s) => s.deployDate.startsWith('2029-'))
      .sort((a, b) => a.deployDate.localeCompare(b.deployDate))
      .pop()!;
    const rotatingTeams = sandbox2029.teams
      .filter((t) => t.participatesInDeployRotation)
      .sort((a, b) => (a.rotationOrder ?? 999) - (b.rotationOrder ?? 999));
    const switchedTeam = rotatingTeams.find((t) => t.id !== last2029.leadTeamId)!;

    let releaseLock!: () => void;
    const gate = new Promise<void>((r) => {
      releaseLock = r;
    });
    let lockHeld!: () => void;
    const lockReady = new Promise<void>((r) => {
      lockHeld = r;
    });
    const concurrentSlotEdit = dbHandle.sql.begin(async (tx) => {
      await tx`UPDATE deploy_slots SET lead_team_id = ${switchedTeam.id} WHERE id = ${last2029.id}`;
      lockHeld();
      await gate;
    });
    await lockReady;

    let bootstrapDone = false;
    const boot2030Promise = app
      .inject({
        method: 'POST',
        url: '/api/planning-items/bootstrap/apply',
        headers: { cookie },
        payload: { year: 2030, includePlanningItems: false, includeDeploySlots: true, deploysPerTeam: 4 },
      })
      .then((res) => {
        bootstrapDone = true;
        return res;
      });
    await new Promise((r) => setTimeout(r, 80));
    expect(bootstrapDone).toBe(false);
    releaseLock();
    await concurrentSlotEdit;
    const boot2030Res = await boot2030Promise;
    expect(boot2030Res.statusCode).toBe(200);
    const sandbox2030 = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
    ).json<WorkspaceSnapshot>();
    const first2030 = sandbox2030.deploySlots
      .filter((s) => s.deployDate.startsWith('2030-'))
      .sort((a, b) => a.deployDate.localeCompare(b.deployDate))[0]!;
    // Because last2029 was updated to switchedTeam (run of 1), first2030 must continue with switchedTeam.
    expect(first2030.leadTeamId).toBe(switchedTeam.id);

    // Row cap: >500 generated planning items in one apply is rejected with HTTP 400 and inserts nothing.
    for (let i = 0; i < 10; i++) {
      const addRes = await app.inject({
        method: 'POST',
        url: '/api/planning-items',
        headers: { cookie },
        payload: {
          stream: 'ceremony',
          processArea: 'WEB',
          title: `Weekly Flood Series #${i}`,
          startDate: '2026-01-05',
          endDate: '2026-01-05',
          recurrenceRule: 'WEEKLY:MON',
        },
      });
      expect(addRes.statusCode).toBe(201);
    }
    const beforeCapped = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
    ).json<WorkspaceSnapshot>();
    const cappedRes = await app.inject({
      method: 'POST',
      url: '/api/planning-items/bootstrap/apply',
      headers: { cookie },
      payload: { year: 2031, includePlanningItems: true, includeDeploySlots: false, deploysPerTeam: 4 },
    });
    expect(cappedRes.statusCode).toBe(400);
    const afterCapped = (
      await app.inject({ method: 'GET', url: '/api/workspace', headers: { cookie } })
    ).json<WorkspaceSnapshot>();
    expect(afterCapped.planningItems).toHaveLength(beforeCapped.planningItems.length);

    // Canonical workspace was never mutated.
    const canonicalAfter = (
      await app.inject({ method: 'GET', url: '/api/workspace' })
    ).json<WorkspaceSnapshot>();
    expect(canonicalAfter.planningItems).toHaveLength(canonicalBefore.planningItems.length);
    expect(canonicalAfter.deploySlots).toHaveLength(canonicalBefore.deploySlots.length);
  });

  it('hardens cache headers on exports, rate-limits expensive read/preview endpoints, and honors CF-Connecting-IP only behind trusted proxies', async () => {
    const hardenedApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      adminPassword: ADMIN_PASS,
      sessionSecret: 'integration-session-secret-at-least-16!',
      trustProxy: 'loopback, uniquelocal',
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 5,
      rateLimits: {
        loginMaxPerWindow: 2,
        readMaxPerWindow: 3,
        writeMaxPerWindow: 50,
        exportMaxPerWindow: 10,
      },
    });

    try {
      // #1: GET /api/export.xlsx and /api/export.json and /api/workspace prevent Cloudflare/browser caching
      const xlsxRes = await hardenedApp.inject({
        method: 'GET',
        url: '/api/export.xlsx',
        remoteAddress: '10.42.0.10',
        headers: { 'cf-connecting-ip': '198.51.100.10' },
      });
      expect(xlsxRes.statusCode).toBe(200);
      expect(xlsxRes.headers['cache-control']).toBe('private, no-store');
      expect(String(xlsxRes.headers.vary)).toContain('Cookie');

      const jsonRes = await hardenedApp.inject({
        method: 'GET',
        url: '/api/export.json',
        remoteAddress: '10.42.0.10',
        headers: { 'cf-connecting-ip': '198.51.100.10' },
      });
      expect(jsonRes.statusCode).toBe(200);
      expect(jsonRes.headers['cache-control']).toBe('private, no-store');
      expect(String(jsonRes.headers.vary)).toContain('Cookie');

      // #2: Expensive read/compute endpoints enforce readMaxPerWindow per client IP
      for (const url of [
        '/api/workspace',
        '/api/capacity?from=2026-12-01&to=2026-12-14',
        '/api/findings?from=2026-12-01&to=2026-12-14',
      ]) {
        const ok = await hardenedApp.inject({
          method: 'GET',
          url,
          remoteAddress: '10.42.0.10',
          headers: { 'cf-connecting-ip': '198.51.100.20' },
        });
        expect(ok.statusCode).toBe(200);
      }
      const readThrottled = await hardenedApp.inject({
        method: 'GET',
        url: '/api/capacity?from=2026-12-01&to=2026-12-14',
        remoteAddress: '10.42.0.10',
        headers: { 'cf-connecting-ip': '198.51.100.20' },
      });
      expect(readThrottled.statusCode).toBe(429);
      expect(readThrottled.headers['retry-after']).toBeTruthy();

      // #4: Another visitor behind the same internal gateway IP (10.42.0.10) with a different CF-Connecting-IP is NOT throttled!
      const otherVisitor = await hardenedApp.inject({
        method: 'GET',
        url: '/api/capacity?from=2026-12-01&to=2026-12-14',
        remoteAddress: '10.42.0.10',
        headers: { 'cf-connecting-ip': '198.51.100.21' },
      });
      expect(otherVisitor.statusCode).toBe(200);

      // #4: Direct untrusted public peer spoofing CF-Connecting-IP cannot bypass loginLimiter
      for (let i = 0; i < 2; i++) {
        const bad = await hardenedApp.inject({
          method: 'POST',
          url: '/api/admin/login',
          remoteAddress: '203.0.113.88',
          headers: { 'cf-connecting-ip': `198.51.100.${50 + i}` },
          payload: { password: 'wrong-password-attempt' },
        });
        expect(bad.statusCode).toBe(401);
      }
      const spoofBlocked = await hardenedApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        remoteAddress: '203.0.113.88',
        headers: { 'cf-connecting-ip': '198.51.100.99' },
        payload: { password: ADMIN_PASS },
      });
      expect(spoofBlocked.statusCode).toBe(429);

      // #4: Rotating host addresses inside the same IPv6 /64 shares a single rate-limit bucket
      for (const addr of ['2001:db8:cafe:7::1', '2001:db8:cafe:7:dead:beef:1234:5678']) {
        const res = await hardenedApp.inject({
          method: 'POST',
          url: '/api/admin/login',
          remoteAddress: '10.42.0.10',
          headers: { 'cf-connecting-ip': addr },
          payload: { password: 'wrong-password-attempt' },
        });
        expect(res.statusCode).toBe(401);
      }
      const ipv6SubnetBlocked = await hardenedApp.inject({
        method: 'POST',
        url: '/api/admin/login',
        remoteAddress: '10.42.0.10',
        headers: { 'cf-connecting-ip': '2001:db8:cafe:7::ffff' },
        payload: { password: ADMIN_PASS },
      });
      expect(ipv6SubnetBlocked.statusCode).toBe(429);
    } finally {
      await hardenedApp.close();
    }

    // #2: Per-workspace CRUD row caps reject unbounded entity growth in sandboxes
    const seedSnap = (await app.inject({ method: 'GET', url: '/api/workspace' })).json<WorkspaceSnapshot>();
    const seedRoleCount = new Set([
      ...seedSnap.people.map((person) => person.role),
      ...seedSnap.roleCapacityRules.map((rule) => rule.role),
    ]).size;
    const maxTeamsCap = seedSnap.teams.length + 1;
    const maxRolesCap = seedRoleCount + 1;

    const rowCappedApp = buildApp({
      logger: false,
      db: dbHandle.db,
      checkDb: dbHandle.checkHealth,
      nodeEnv: 'test',
      sandboxTtlMs: 24 * 60 * 60 * 1000,
      sandboxMaxActive: 5,
      workspaceLimits: {
        maxTeams: maxTeamsCap,
        maxRoles: maxRolesCap,
      },
    });
    try {
      const t1 = await rowCappedApp.inject({
        method: 'POST',
        url: '/api/teams',
        payload: { name: 'Cap Team One', shortCode: 'CT1', color: '#2563eb' },
      });
      expect(t1.statusCode).toBe(201);
      const capCookie = extractCookieHeader(t1.headers['set-cookie'], 'wp_sandbox')!;

      const t2 = await rowCappedApp.inject({
        method: 'POST',
        url: '/api/teams',
        headers: { cookie: capCookie },
        payload: { name: 'Cap Team Two', shortCode: 'CT2', color: '#16a34a' },
      });
      expect(t2.statusCode).toBe(400);
      expect(t2.json<{ error: string }>().error).toMatch(new RegExp(`limit of ${maxTeamsCap} teams`, 'i'));

      const sandboxSnap = (await rowCappedApp.inject({ method: 'GET', url: '/api/workspace', headers: { cookie: capCookie } })).json<WorkspaceSnapshot>();
      const calId = sandboxSnap.calendars[0]!.id;
      const p1 = await rowCappedApp.inject({
        method: 'POST',
        url: '/api/people',
        headers: { cookie: capCookie },
        payload: {
          displayName: 'Sole Role Holder',
          role: 'BrandNewRoleA',
          calendarId: calId,
          active: true,
          teams: [],
        },
      });
      expect(p1.statusCode).toBe(201);
      const solePersonId = p1.json<{ id: string }>().id;

      const r2 = await rowCappedApp.inject({
        method: 'PUT',
        url: '/api/role-rules',
        headers: { cookie: capCookie },
        payload: { role: 'BrandNewRoleB', minAvailableWeekdays: 1, minAvailableDeployDays: 1 },
      });
      expect(r2.statusCode).toBe(400);
      expect(r2.json<{ error: string }>().error).toMatch(/distinct roles/i);

      // Renaming the sole holder of a role while at maxRoles must succeed (net distinct roles unchanged)
      const renameRes = await rowCappedApp.inject({
        method: 'PATCH',
        url: `/api/people/${solePersonId}`,
        headers: { cookie: capCookie },
        payload: { role: 'RenamedRoleA' },
      });
      expect(renameRes.statusCode).toBe(200);

      // Changing a person whose current role is still held elsewhere to a brand-new role at the cap still fails
      const sharedHolder = sandboxSnap.people[0]!;
      const sharedRenameRes = await rowCappedApp.inject({
        method: 'PATCH',
        url: `/api/people/${sharedHolder.id}`,
        headers: { cookie: capCookie },
        payload: { role: 'BrandNewRoleC' },
      });
      expect(sharedRenameRes.statusCode).toBe(400);
    } finally {
      await rowCappedApp.close();
    }
  });
});
