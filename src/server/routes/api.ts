import { and, asc, count, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import {
  type AbsenceStatus,
  addDays,
  aggregateWeekly,
  CapacityIndex,
  bootstrapYearRequestSchema,
  capacityQuerySchema,
  computeDailyCapacity,
  createAbsenceSchema,
  daysBetween,
  DEFAULT_ENGINE_OPTIONS,
  ENGINE_MAX_RANGE_DAYS,
  OPERATIONS_TIME_ZONE,
  evaluateFindings,
  findingsQuerySchema,
  importQuerySchema,
  leadCandidatesQuerySchema,
  planRotation,
  planYearBootstrap,
  rankLeadCandidates,
  RotationError,
  rotationRequestSchema,
  todayInTimeZone,
  createDeploySlotSchema,
  createHolidayCalendarSchema,
  createHolidayEntrySchema,
  createPersonSchema,
  createPlanningItemSchema,
  createTeamSchema,
  isoDateSchema,
  paintAbsenceSchema,
  planAbsencePaint,
  planningStreamSchema,
  processAreaSchema,
  updateAbsenceSchema,
  updateDeploySlotSchema,
  updateHolidayCalendarSchema,
  updateHolidayEntrySchema,
  updatePersonSchema,
  updatePlanningItemSchema,
  updateTeamSchema,
  upsertRoleCapacityRuleSchema,
  uuidSchema,
  XLSX_CONTENT_TYPE,
} from '../../shared/index.js';
import {
  ADMIN_COOKIE_NAME,
  AdminPasswordCheckBusyError,
  compileTrustProxy,
  createAdminSessionToken,
  isSameOriginRequest,
  MAX_PASSWORD_BYTES,
  rateLimitKeyFromIp,
  resolveClientIp,
  SANDBOX_COOKIE_NAME,
  shouldUseSecureCookie,
  SlidingWindowRateLimiter,
  type TrustProxyConfig,
  verifyAdminPassword,
  verifyAdminSessionToken,
} from '../auth.js';
import type { AppDatabase } from '../db/client.js';
import {
  absences,
  deploySlots,
  holidayCalendars,
  holidayEntries,
  people,
  personTeams,
  planningItems,
  roleCapacityRules,
  teams,
  workspaces,
} from '../db/schema.js';
import { resetCanonicalWorkspace } from '../db/seed.js';
import { replaceWorkspaceContents } from '../xlsx/commit.js';
import { buildJsonExport, buildWorkbookXlsx, ExportTooLargeError } from '../xlsx/export.js';
import { IMPORT_LIMITS, ImportError, importTeamPlanning } from '../xlsx/import.js';
import { readWorkbook, XLSX_LIMITS, XlsxError } from '../xlsx/workbook.js';
import {
  buildSessionInfo,
  deleteSandboxById,
  deleteSandboxBySlug,
  evictExcessSandboxes,
  findActiveSandbox,
  forkCanonicalWorkspace,
  getCanonicalWorkspace,
  loadWorkspaceSnapshot,
  resolveReadWorkspace,
  type WorkspaceRecord,
} from '../sandbox.js';

export interface WorkspaceLimits {
  maxTeams: number;
  maxPeople: number;
  maxRoles: number;
  maxMemberships: number;
  maxCalendars: number;
  maxHolidayEntries: number;
  maxAbsences: number;
  maxDeploySlots: number;
  maxPlanningItems: number;
}

export const DEFAULT_WORKSPACE_LIMITS: WorkspaceLimits = {
  maxTeams: IMPORT_LIMITS.maxTeams,
  maxPeople: IMPORT_LIMITS.maxPeople,
  maxRoles: IMPORT_LIMITS.maxRoles,
  maxMemberships: IMPORT_LIMITS.maxMemberships,
  maxCalendars: 50,
  maxHolidayEntries: IMPORT_LIMITS.maxHolidayEntries,
  maxAbsences: IMPORT_LIMITS.maxAbsences,
  maxDeploySlots: IMPORT_LIMITS.maxDeploySlots,
  maxPlanningItems: IMPORT_LIMITS.maxPlanningItems,
};

export interface ApiPluginOptions {
  db: AppDatabase;
  nodeEnv: string;
  adminPassword?: string;
  sessionSecret?: string;
  trustProxy?: TrustProxyConfig;
  sandboxTtlMs: number;
  sandboxMaxActive: number;
  rateLimits?: {
    loginMaxPerWindow?: number;
    readMaxPerWindow?: number;
    writeMaxPerWindow?: number;
    forkMaxPerWindow?: number;
    importMaxPerWindow?: number;
    exportMaxPerWindow?: number;
  };
  workspaceLimits?: Partial<WorkspaceLimits>;
}

interface WriteContext {
  workspace: WorkspaceRecord;
  idMap: Map<string, string> | null;
  forked: boolean;
  isAdmin: boolean;
}

const idParamSchema = z.object({ id: uuidSchema });

// Counted in UTF-8 bytes, the unit of the startup bound and of the hash bound (auth.ts).
const loginBodySchema = z.object({
  password: z
    .string()
    .min(1)
    .refine((value) => Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES),
});

const dateRangeQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  personId: uuidSchema.optional(),
});

const planningQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  stream: planningStreamSchema.optional(),
  processArea: processAreaSchema.optional(),
});

function remapId(ctx: WriteContext, id: string): string {
  return ctx.idMap?.get(id) ?? id;
}

function remapNullableId(
  ctx: WriteContext,
  id: string | null | undefined,
): string | null | undefined {
  if (id === null || id === undefined) return id;
  return remapId(ctx, id);
}

function hasDuplicateTeamIds(items: Array<{ teamId: string }>): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.teamId)) return true;
    seen.add(item.teamId);
  }
  return false;
}

function hasDefinedKeys(obj: Record<string, unknown>): boolean {
  return Object.values(obj).some((v) => v !== undefined);
}

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') return causeCode;
  }
  return undefined;
}

class ApiHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function handleApiError(err: unknown, reply: FastifyReply) {
  if (err instanceof ApiHttpError) {
    return reply.code(err.statusCode).send({ error: err.message });
  }
  if (err instanceof ExportTooLargeError) {
    return reply.code(422).send({ error: err.message, code: err.code });
  }
  if (err instanceof XlsxError || err instanceof ImportError) {
    return reply.code(400).send({ error: err.message, code: err.code });
  }
  if (err instanceof RotationError) {
    return reply
      .code(err.code === 'anchor_slot_not_found' ? 404 : 400)
      .send({ error: err.message, code: err.code });
  }
  if (err instanceof ZodError) {
    return reply.code(400).send({
      error: 'Validation failed',
      issues: err.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })),
    });
  }
  const pgCode = getPgErrorCode(err);
  if (pgCode === '23505') {
    return reply.code(409).send({ error: 'Resource already exists' });
  }
  if (pgCode === '23503') {
    return reply
      .code(409)
      .send({ error: 'Referenced resource cannot be removed or does not exist' });
  }
  // Invalid date/time values (22007, 22008) are input errors; the importer refuses them first,
  // this keeps any that slip past from surfacing as a 500.
  if (pgCode === '22007' || pgCode === '22008') {
    return reply.code(400).send({ error: 'Invalid date value' });
  }
  if (pgCode === '23514') {
    return reply.code(400).send({ error: 'Constraint check failed' });
  }
  throw err;
}

export function registerApiRoutes(
  app: FastifyInstance,
  options: ApiPluginOptions,
): void {
  const { db } = options;
  const limits: WorkspaceLimits = { ...DEFAULT_WORKSPACE_LIMITS, ...options.workspaceLimits };
  const isTrustedPeer = compileTrustProxy(options.trustProxy);

  const loginLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimits?.loginMaxPerWindow ?? 10,
    windowMs: 5 * 60 * 1000,
  });
  const readLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimits?.readMaxPerWindow ?? 300,
    windowMs: 60 * 1000,
  });
  const writeLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimits?.writeMaxPerWindow ?? 120,
    windowMs: 60 * 1000,
  });

  // R8: imports parse up to 5 MiB of untrusted ZIP/XML each, so they get their own, tighter
  // budget on top of the write limiter.
  const importLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimits?.importMaxPerWindow ?? 10,
    windowMs: 10 * 60 * 1000,
  });

  // Exports build a whole workbook on the request thread and need no login (fourth PR #7
  // review), so they get a per-IP budget too, shared by the .xlsx and .json forms.
  const exportLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimits?.exportMaxPerWindow ?? 30,
    windowMs: 10 * 60 * 1000,
  });

  const forkLimiter = new SlidingWindowRateLimiter({
    maxRequests: options.rateLimits?.forkMaxPerWindow ?? 5,
    windowMs: 10 * 60 * 1000,
  });

  function isAdminRequest(request: FastifyRequest): boolean {
    const token = request.cookies[ADMIN_COOKIE_NAME];
    return verifyAdminSessionToken(
      token,
      options.adminPassword,
      options.sessionSecret,
    );
  }

  function clientIpKey(request: FastifyRequest): string {
    return rateLimitKeyFromIp(resolveClientIp(request, isTrustedPeer));
  }

  function adminCookieOptions(request: FastifyRequest) {
    return {
      httpOnly: true,
      sameSite: 'strict' as const,
      secure: shouldUseSecureCookie(request, options.nodeEnv),
      path: '/',
    };
  }

  function sandboxCookieOptions(request: FastifyRequest) {
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: shouldUseSecureCookie(request, options.nodeEnv),
      path: '/',
    };
  }

  function enforceSameOrigin(
    request: FastifyRequest,
    reply: FastifyReply,
  ): boolean {
    if (!isSameOriginRequest(request)) {
      reply.code(403).send({ error: 'Cross-origin request rejected' });
      return false;
    }
    return true;
  }

  function enforceReadRateLimit(
    request: FastifyRequest,
    reply: FastifyReply,
  ): boolean {
    const res = readLimiter.check(clientIpKey(request));
    if (!res.allowed) {
      reply.header('Retry-After', String(res.retryAfterSec));
      reply.code(429).send({ error: 'Too many requests' });
      return false;
    }
    return true;
  }

  function enforceWriteRateLimit(
    request: FastifyRequest,
    reply: FastifyReply,
  ): boolean {
    const res = writeLimiter.check(clientIpKey(request));
    if (!res.allowed) {
      reply.header('Retry-After', String(res.retryAfterSec));
      reply.code(429).send({ error: 'Too many write requests' });
      return false;
    }
    return true;
  }

  async function lockWorkspaceForCount(tx: AppDatabase, workspaceId: string): Promise<void> {
    await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for('no key update');
  }

  // Caller holds the workspace lock (lockWorkspaceForCount). Counts every person_teams row in
  // the workspace except the person whose list is being replaced, plus the incoming list.
  async function assertMembershipsWithinWorkspaceLimit(
    tx: AppDatabase,
    workspaceId: string,
    incoming: number,
    replacingPersonId?: string,
  ): Promise<void> {
    if (incoming === 0) return;
    const [row] = await tx
      .select({ total: count() })
      .from(personTeams)
      .innerJoin(people, eq(personTeams.personId, people.id))
      .where(
        replacingPersonId === undefined
          ? eq(people.workspaceId, workspaceId)
          : and(eq(people.workspaceId, workspaceId), ne(personTeams.personId, replacingPersonId)),
      );
    if ((row?.total ?? 0) + incoming > limits.maxMemberships) {
      throw new ApiHttpError(
        400,
        `Workspace limit of ${limits.maxMemberships} team memberships reached`,
      );
    }
  }

  async function assertRoleWithinWorkspaceLimit(
    tx: AppDatabase,
    workspaceId: string,
    candidateRole: string,
    excludePersonId?: string,
  ): Promise<void> {
    const peopleFilter = excludePersonId
      ? and(eq(people.workspaceId, workspaceId), ne(people.id, excludePersonId))
      : eq(people.workspaceId, workspaceId);
    const [personRoleRows, ruleRoleRows] = await Promise.all([
      tx
        .selectDistinct({ role: people.role })
        .from(people)
        .where(peopleFilter),
      tx
        .selectDistinct({ role: roleCapacityRules.role })
        .from(roleCapacityRules)
        .where(eq(roleCapacityRules.workspaceId, workspaceId)),
    ]);
    const existingRoles = new Set<string>();
    for (const r of personRoleRows) existingRoles.add(r.role);
    for (const r of ruleRoleRows) existingRoles.add(r.role);
    if (!existingRoles.has(candidateRole) && existingRoles.size >= limits.maxRoles) {
      throw new ApiHttpError(
        400,
        `Workspace limit of ${limits.maxRoles} distinct roles reached`,
      );
    }
  }

  async function withWriteContext<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    fn: (ctx: WriteContext) => Promise<{ status: number; body?: T }>,
  ) {
    if (!enforceSameOrigin(request, reply)) return;
    if (!enforceWriteRateLimit(request, reply)) return;

    const isAdmin = isAdminRequest(request);
    const sandboxSlug = request.cookies[SANDBOX_COOKIE_NAME];
    const existingSandbox = await findActiveSandbox(db, sandboxSlug);

    let ctx: WriteContext;
    if (existingSandbox) {
      ctx = {
        workspace: existingSandbox,
        idMap: null,
        forked: false,
        isAdmin,
      };
    } else if (isAdmin) {
      const canonical = await getCanonicalWorkspace(db);
      ctx = {
        workspace: canonical,
        idMap: null,
        forked: false,
        isAdmin: true,
      };
    } else {
      const forkCheck = forkLimiter.check(clientIpKey(request));
      if (!forkCheck.allowed) {
        reply.header('Retry-After', String(forkCheck.retryAfterSec));
        return reply.code(429).send({ error: 'Too many sandbox sessions created' });
      }
      const forked = await forkCanonicalWorkspace(db, {
        ttlMs: options.sandboxTtlMs,
        maxActive: options.sandboxMaxActive,
        deferEviction: true,
      });
      ctx = {
        workspace: forked.workspace,
        idMap: forked.idMap,
        forked: true,
        isAdmin: false,
      };
    }

    try {
      const result = await fn(ctx);
      if (ctx.forked) {
        await evictExcessSandboxes(db, options.sandboxMaxActive, {
          protectId: ctx.workspace.id,
        });
        reply.setCookie(SANDBOX_COOKIE_NAME, ctx.workspace.slug, {
          ...sandboxCookieOptions(request),
          maxAge: Math.floor(options.sandboxTtlMs / 1000),
        });
        reply.header('X-Sandbox-Forked', 'true');
      }
      if (result.status === 204) {
        return reply.code(204).send();
      }
      return reply.code(result.status).send(result.body);
    } catch (err) {
      if (ctx.forked) {
        await deleteSandboxById(db, ctx.workspace.id).catch(() => {});
      }
      return handleApiError(err, reply);
    }
  }

  // --- Session, Admin & Sandbox lifecycle ---

  app.get('/api/session', async (request) => {
    const isAdmin = isAdminRequest(request);
    const workspace = await resolveReadWorkspace(
      db,
      request.cookies[SANDBOX_COOKIE_NAME],
    );
    return buildSessionInfo(workspace, isAdmin);
  });

  app.post('/api/admin/login', async (request, reply) => {
    if (!enforceSameOrigin(request, reply)) return;
    const limit = loginLimiter.check(clientIpKey(request));
    if (!limit.allowed) {
      reply.header('Retry-After', String(limit.retryAfterSec));
      return reply.code(429).send({ error: 'Too many login attempts' });
    }

    if (!options.adminPassword) {
      return reply.code(503).send({ error: 'Admin authentication not configured' });
    }

    try {
      const { password } = loginBodySchema.parse(request.body);
      let valid: boolean;
      try {
        valid = await verifyAdminPassword(password, options.adminPassword, options.sessionSecret);
      } catch (err) {
        if (!(err instanceof AdminPasswordCheckBusyError)) throw err;
        // The password was never compared: say so, so the right password is not read as wrong.
        reply.header('Retry-After', '1');
        return reply.code(503).send({ error: 'Login temporarily unavailable, try again' });
      }
      if (!valid) {
        return reply.code(401).send({ error: 'Invalid credentials' });
      }

      const token = createAdminSessionToken(
        options.adminPassword,
        options.sessionSecret,
      );
      if (!token) {
        return reply.code(503).send({ error: 'Admin authentication not configured' });
      }

      reply.setCookie(ADMIN_COOKIE_NAME, token, {
        ...adminCookieOptions(request),
        maxAge: 12 * 60 * 60,
      });

      const workspace = await resolveReadWorkspace(
        db,
        request.cookies[SANDBOX_COOKIE_NAME],
      );
      return reply.code(200).send(buildSessionInfo(workspace, true));
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/admin/logout', async (request, reply) => {
    if (!enforceSameOrigin(request, reply)) return;
    reply.clearCookie(ADMIN_COOKIE_NAME, adminCookieOptions(request));
    const workspace = await resolveReadWorkspace(
      db,
      request.cookies[SANDBOX_COOKIE_NAME],
    );
    return reply.code(200).send(buildSessionInfo(workspace, false));
  });

  app.post('/api/admin/reset-canonical', async (request, reply) => {
    if (!enforceSameOrigin(request, reply)) return;
    if (!isAdminRequest(request)) {
      return reply.code(403).send({ error: 'Admin session required' });
    }
    if (!enforceWriteRateLimit(request, reply)) return;

    try {
      await deleteSandboxBySlug(db, request.cookies[SANDBOX_COOKIE_NAME]);
      await resetCanonicalWorkspace(db);
      reply.clearCookie(SANDBOX_COOKIE_NAME, sandboxCookieOptions(request));
      const canonical = await getCanonicalWorkspace(db);
      return reply.code(200).send(buildSessionInfo(canonical, true));
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/sandbox/reset', async (request, reply) => {
    if (!enforceSameOrigin(request, reply)) return;
    if (!enforceWriteRateLimit(request, reply)) return;
    await deleteSandboxBySlug(db, request.cookies[SANDBOX_COOKIE_NAME]);
    reply.clearCookie(SANDBOX_COOKIE_NAME, sandboxCookieOptions(request));
    const canonical = await getCanonicalWorkspace(db);
    return reply.code(200).send(buildSessionInfo(canonical, isAdminRequest(request)));
  });

  // --- Full workspace snapshot ---

  app.get('/api/workspace', async (request, reply) => {
    if (!enforceReadRateLimit(request, reply)) return;
    const isAdmin = isAdminRequest(request);
    const workspace = await resolveReadWorkspace(
      db,
      request.cookies[SANDBOX_COOKIE_NAME],
    );
    return loadWorkspaceSnapshot(db, workspace, isAdmin);
  });

  // --- Teams CRUD ---

  app.get('/api/teams', async (request) => {
    const workspace = await resolveReadWorkspace(
      db,
      request.cookies[SANDBOX_COOKIE_NAME],
    );
    return db
      .select()
      .from(teams)
      .where(eq(teams.workspaceId, workspace.id))
      .orderBy(asc(teams.rotationOrder), asc(teams.name));
  });

  app.post('/api/teams', async (request, reply) => {
    try {
      const body = createTeamSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {
        const created = await db.transaction(async (tx) => {
          await lockWorkspaceForCount(tx, ctx.workspace.id);
          const [rowCount] = await tx
            .select({ total: count() })
            .from(teams)
            .where(eq(teams.workspaceId, ctx.workspace.id));
          if ((rowCount?.total ?? 0) >= limits.maxTeams) {
            throw new ApiHttpError(400, `Workspace limit of ${limits.maxTeams} teams reached`);
          }
          const [row] = await tx
            .insert(teams)
            .values({
              workspaceId: ctx.workspace.id,
              name: body.name,
              shortCode: body.shortCode,
              color: body.color,
              participatesInDeployRotation: body.participatesInDeployRotation,
              rotationOrder: body.rotationOrder ?? null,
              minDevsOnDeploy: body.minDevsOnDeploy,
            })
            .returning();
          return row;
        });

        return { status: 201, body: created };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.patch('/api/teams/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = updateTeamSchema.parse(request.body);
      if (!hasDefinedKeys(body)) {
        return reply.code(400).send({ error: 'No fields provided to update' });
      }
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [updated] = await db
        .update(teams)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.shortCode !== undefined ? { shortCode: body.shortCode } : {}),
          ...(body.color !== undefined ? { color: body.color } : {}),
          ...(body.participatesInDeployRotation !== undefined
            ? { participatesInDeployRotation: body.participatesInDeployRotation }
            : {}),
          ...(body.rotationOrder !== undefined
            ? { rotationOrder: body.rotationOrder }
            : {}),
          ...(body.minDevsOnDeploy !== undefined
            ? { minDevsOnDeploy: body.minDevsOnDeploy }
            : {}),
        })
        .where(and(eq(teams.id, targetId), eq(teams.workspaceId, ctx.workspace.id)))
        .returning();

      if (!updated) throw new ApiHttpError(404, 'Team not found');
      return { status: 200, body: updated };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/teams/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [deleted] = await db
        .delete(teams)
        .where(and(eq(teams.id, targetId), eq(teams.workspaceId, ctx.workspace.id)))
        .returning({ id: teams.id });

      if (!deleted) throw new ApiHttpError(404, 'Team not found');
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- People & split memberships CRUD ---

  app.get('/api/people', async (request) => {
    const workspace = await resolveReadWorkspace(
      db,
      request.cookies[SANDBOX_COOKIE_NAME],
    );
    const peopleRows = await db
      .select()
      .from(people)
      .where(eq(people.workspaceId, workspace.id))
      .orderBy(asc(people.displayName));

    if (peopleRows.length === 0) return [];
    const memberships = await db
      .select()
      .from(personTeams)
      .where(inArray(personTeams.personId, peopleRows.map((p) => p.id)));

    const map = new Map<string, Array<{ teamId: string; weight: number }>>();
    for (const m of memberships) {
      const list = map.get(m.personId) ?? [];
      list.push({ teamId: m.teamId, weight: m.weight });
      map.set(m.personId, list);
    }
    return peopleRows.map((p) => ({ ...p, teams: map.get(p.id) ?? [] }));
  });

  app.post('/api/people', async (request, reply) => {
    try {
      const body = createPersonSchema.parse(request.body);
      if (hasDuplicateTeamIds(body.teams)) {
        return reply.code(400).send({ error: 'Duplicate teamId in teams list' });
      }

      return await withWriteContext(request, reply, async (ctx) => {

      const calendarId = remapId(ctx, body.calendarId);
      const remappedTeams = body.teams.map((t) => ({
        teamId: remapId(ctx, t.teamId),
        weight: t.weight,
      }));

      const [cal] = await db
        .select({ id: holidayCalendars.id })
        .from(holidayCalendars)
        .where(
          and(
            eq(holidayCalendars.id, calendarId),
            eq(holidayCalendars.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!cal) {
        throw new ApiHttpError(400, 'Invalid calendarId for workspace');
      }

      if (remappedTeams.length > 0) {
        const teamIds = remappedTeams.map((t) => t.teamId);
        const foundTeams = await db
          .select({ id: teams.id })
          .from(teams)
          .where(
            and(eq(teams.workspaceId, ctx.workspace.id), inArray(teams.id, teamIds)),
          );
        if (foundTeams.length !== teamIds.length) {
          throw new ApiHttpError(400, 'Invalid teamId for workspace');
        }
      }

      const created = await db.transaction(async (tx) => {
        await lockWorkspaceForCount(tx, ctx.workspace.id);
        const [peopleCount] = await tx
          .select({ total: count() })
          .from(people)
          .where(eq(people.workspaceId, ctx.workspace.id));
        if ((peopleCount?.total ?? 0) >= limits.maxPeople) {
          throw new ApiHttpError(400, `Workspace limit of ${limits.maxPeople} people reached`);
        }
        await assertRoleWithinWorkspaceLimit(tx, ctx.workspace.id, body.role);
        await assertMembershipsWithinWorkspaceLimit(tx, ctx.workspace.id, remappedTeams.length);

        const [person] = await tx
          .insert(people)
          .values({
            workspaceId: ctx.workspace.id,
            displayName: body.displayName,
            role: body.role,
            managerName: body.managerName ?? null,
            calendarId,
            active: body.active,
          })
          .returning();

        if (!person) throw new Error('Failed to create person');

        if (remappedTeams.length > 0) {
          await tx.insert(personTeams).values(
            remappedTeams.map((t) => ({
              personId: person.id,
              teamId: t.teamId,
              weight: t.weight,
            })),
          );
        }

        return { ...person, teams: remappedTeams };
      });

      return { status: 201, body: created };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.patch('/api/people/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = updatePersonSchema.parse(request.body);
      if (!hasDefinedKeys(body)) {
        return reply.code(400).send({ error: 'No fields provided to update' });
      }
      if (body.teams && hasDuplicateTeamIds(body.teams)) {
        return reply.code(400).send({ error: 'Duplicate teamId in teams list' });
      }

      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const calendarId =
        body.calendarId !== undefined ? remapId(ctx, body.calendarId) : undefined;
      const remappedTeams = body.teams?.map((t) => ({
        teamId: remapId(ctx, t.teamId),
        weight: t.weight,
      }));

      if (calendarId !== undefined) {
        const [cal] = await db
          .select({ id: holidayCalendars.id })
          .from(holidayCalendars)
          .where(
            and(
              eq(holidayCalendars.id, calendarId),
              eq(holidayCalendars.workspaceId, ctx.workspace.id),
            ),
          )
          .limit(1);
        if (!cal) {
          throw new ApiHttpError(400, 'Invalid calendarId for workspace');
        }
      }

      if (remappedTeams && remappedTeams.length > 0) {
        const teamIds = remappedTeams.map((t) => t.teamId);
        const foundTeams = await db
          .select({ id: teams.id })
          .from(teams)
          .where(
            and(eq(teams.workspaceId, ctx.workspace.id), inArray(teams.id, teamIds)),
          );
        if (foundTeams.length !== teamIds.length) {
          throw new ApiHttpError(400, 'Invalid teamId for workspace');
        }
      }

      const updated = await db.transaction(async (tx) => {
        if (body.role !== undefined || remappedTeams !== undefined) {
          await lockWorkspaceForCount(tx, ctx.workspace.id);
        }
        const [existing] = await tx
          .select()
          .from(people)
          .where(
            and(eq(people.id, targetId), eq(people.workspaceId, ctx.workspace.id)),
          )
          .limit(1);
        if (!existing) return null;
        if (body.role !== undefined && body.role !== existing.role) {
          await assertRoleWithinWorkspaceLimit(tx, ctx.workspace.id, body.role, existing.id);
        }

        const patch: Partial<typeof people.$inferInsert> = {};
        if (body.displayName !== undefined) patch.displayName = body.displayName;
        if (body.role !== undefined) patch.role = body.role;
        if (body.managerName !== undefined) patch.managerName = body.managerName;
        if (calendarId !== undefined) patch.calendarId = calendarId;
        if (body.active !== undefined) patch.active = body.active;

        let personRow = existing;
        if (Object.keys(patch).length > 0) {
          const [row] = await tx
            .update(people)
            .set(patch)
            .where(
              and(eq(people.id, targetId), eq(people.workspaceId, ctx.workspace.id)),
            )
            .returning();
          if (row) personRow = row;
        }

        let teamList: Array<{ teamId: string; weight: number }>;
        if (remappedTeams !== undefined) {
          await assertMembershipsWithinWorkspaceLimit(
            tx,
            ctx.workspace.id,
            remappedTeams.length,
            targetId,
          );
          await tx.delete(personTeams).where(eq(personTeams.personId, targetId));
          if (remappedTeams.length > 0) {
            await tx.insert(personTeams).values(
              remappedTeams.map((t) => ({
                personId: targetId,
                teamId: t.teamId,
                weight: t.weight,
              })),
            );
          }
          teamList = remappedTeams;
        } else {
          teamList = await tx
            .select({ teamId: personTeams.teamId, weight: personTeams.weight })
            .from(personTeams)
            .where(eq(personTeams.personId, targetId));
        }

        return { ...personRow, teams: teamList };
      });

      if (!updated) throw new ApiHttpError(404, 'Person not found');
      return { status: 200, body: updated };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/people/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [deleted] = await db
        .delete(people)
        .where(
          and(eq(people.id, targetId), eq(people.workspaceId, ctx.workspace.id)),
        )
        .returning({ id: people.id });

      if (!deleted) throw new ApiHttpError(404, 'Person not found');
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- Holiday Calendars & Entries CRUD ---

  app.get('/api/calendars', async (request) => {
    const workspace = await resolveReadWorkspace(
      db,
      request.cookies[SANDBOX_COOKIE_NAME],
    );
    const calRows = await db
      .select()
      .from(holidayCalendars)
      .where(eq(holidayCalendars.workspaceId, workspace.id))
      .orderBy(asc(holidayCalendars.code));

    if (calRows.length === 0) return [];
    const entryRows = await db
      .select()
      .from(holidayEntries)
      .where(inArray(holidayEntries.calendarId, calRows.map((c) => c.id)))
      .orderBy(asc(holidayEntries.startDate));

    const map = new Map<string, typeof entryRows>();
    for (const e of entryRows) {
      const list = map.get(e.calendarId) ?? [];
      list.push(e);
      map.set(e.calendarId, list);
    }
    return calRows.map((c) => ({ ...c, entries: map.get(c.id) ?? [] }));
  });

  app.post('/api/calendars', async (request, reply) => {
    try {
      const body = createHolidayCalendarSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {
        const created = await db.transaction(async (tx) => {
          await lockWorkspaceForCount(tx, ctx.workspace.id);
          const [calCount] = await tx
            .select({ total: count() })
            .from(holidayCalendars)
            .where(eq(holidayCalendars.workspaceId, ctx.workspace.id));
          if ((calCount?.total ?? 0) >= limits.maxCalendars) {
            throw new ApiHttpError(
              400,
              `Workspace limit of ${limits.maxCalendars} calendars reached`,
            );
          }
          const [row] = await tx
            .insert(holidayCalendars)
            .values({
              workspaceId: ctx.workspace.id,
              code: body.code,
              name: body.name,
            })
            .returning();
          return row;
        });

        return { status: 201, body: { ...created, entries: [] } };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.patch('/api/calendars/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = updateHolidayCalendarSchema.parse(request.body);
      if (!hasDefinedKeys(body)) {
        return reply.code(400).send({ error: 'No fields provided to update' });
      }
      return await withWriteContext(request, reply, async (ctx) => {
        const targetId = remapId(ctx, id);
        const [updated] = await db
          .update(holidayCalendars)
          .set({
            ...(body.code !== undefined ? { code: body.code } : {}),
            ...(body.name !== undefined ? { name: body.name } : {}),
          })
          .where(
            and(
              eq(holidayCalendars.id, targetId),
              eq(holidayCalendars.workspaceId, ctx.workspace.id),
            ),
          )
          .returning();

        if (!updated) throw new ApiHttpError(404, 'Calendar not found');
        const entries = await db
          .select()
          .from(holidayEntries)
          .where(eq(holidayEntries.calendarId, updated.id))
          .orderBy(asc(holidayEntries.startDate));
        return { status: 200, body: { ...updated, entries } };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/calendars/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [deleted] = await db
        .delete(holidayCalendars)
        .where(
          and(
            eq(holidayCalendars.id, targetId),
            eq(holidayCalendars.workspaceId, ctx.workspace.id),
          ),
        )
        .returning({ id: holidayCalendars.id });

      if (!deleted) throw new ApiHttpError(404, 'Calendar not found');
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/calendars/:id/entries', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = createHolidayEntrySchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {

      const calendarId = remapId(ctx, id);
      const [cal] = await db
        .select({ id: holidayCalendars.id })
        .from(holidayCalendars)
        .where(
          and(
            eq(holidayCalendars.id, calendarId),
            eq(holidayCalendars.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);
      if (!cal) throw new ApiHttpError(404, 'Calendar not found');

      const created = await db.transaction(async (tx) => {
        await lockWorkspaceForCount(tx, ctx.workspace.id);
        const [entryCount] = await tx
          .select({ total: count() })
          .from(holidayEntries)
          .innerJoin(holidayCalendars, eq(holidayEntries.calendarId, holidayCalendars.id))
          .where(eq(holidayCalendars.workspaceId, ctx.workspace.id));
        if ((entryCount?.total ?? 0) >= limits.maxHolidayEntries) {
          throw new ApiHttpError(
            400,
            `Workspace limit of ${limits.maxHolidayEntries} holiday entries reached`,
          );
        }
        const [row] = await tx
          .insert(holidayEntries)
          .values({
            calendarId,
            startDate: body.startDate,
            endDate: body.endDate,
            name: body.name,
            kind: body.kind,
          })
          .returning();
        return row;
      });

      return { status: 201, body: created };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.patch('/api/holiday-entries/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = updateHolidayEntrySchema.parse(request.body);
      if (!hasDefinedKeys(body)) {
        return reply.code(400).send({ error: 'No fields provided to update' });
      }
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [existing] = await db
        .select({
          entry: holidayEntries,
          workspaceId: holidayCalendars.workspaceId,
        })
        .from(holidayEntries)
        .innerJoin(
          holidayCalendars,
          eq(holidayEntries.calendarId, holidayCalendars.id),
        )
        .where(
          and(
            eq(holidayEntries.id, targetId),
            eq(holidayCalendars.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new ApiHttpError(404, 'Holiday entry not found');
      }

      const nextStart = body.startDate ?? existing.entry.startDate;
      const nextEnd = body.endDate ?? existing.entry.endDate;
      if (nextEnd < nextStart) {
        throw new ApiHttpError(400, 'endDate must be on or after startDate');
      }

      const [updated] = await db
        .update(holidayEntries)
        .set({
          startDate: nextStart,
          endDate: nextEnd,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.kind !== undefined ? { kind: body.kind } : {}),
        })
        .where(eq(holidayEntries.id, targetId))
        .returning();

      return { status: 200, body: updated };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/holiday-entries/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [existing] = await db
        .select({ id: holidayEntries.id })
        .from(holidayEntries)
        .innerJoin(
          holidayCalendars,
          eq(holidayEntries.calendarId, holidayCalendars.id),
        )
        .where(
          and(
            eq(holidayEntries.id, targetId),
            eq(holidayCalendars.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new ApiHttpError(404, 'Holiday entry not found');
      }

      await db.delete(holidayEntries).where(eq(holidayEntries.id, targetId));
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- Absences CRUD ---

  app.get('/api/absences', async (request, reply) => {
    try {
      const query = dateRangeQuerySchema.parse(request.query);
      const workspace = await resolveReadWorkspace(
        db,
        request.cookies[SANDBOX_COOKIE_NAME],
      );

      const conditions = [eq(people.workspaceId, workspace.id)];
      if (query.personId) conditions.push(eq(absences.personId, query.personId));
      if (query.from) conditions.push(gte(absences.endDate, query.from));
      if (query.to) conditions.push(lte(absences.startDate, query.to));

      const rows = await db
        .select({ absence: absences })
        .from(absences)
        .innerJoin(people, eq(absences.personId, people.id))
        .where(and(...conditions))
        .orderBy(asc(absences.startDate));

      return rows.map((r) => r.absence);
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/absences', async (request, reply) => {
    try {
      const body = createAbsenceSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {

      const personId = remapId(ctx, body.personId);
      const [person] = await db
        .select({ id: people.id })
        .from(people)
        .where(
          and(eq(people.id, personId), eq(people.workspaceId, ctx.workspace.id)),
        )
        .limit(1);
      if (!person) {
        throw new ApiHttpError(400, 'Invalid personId for workspace');
      }

      const created = await db.transaction(async (tx) => {
        await lockWorkspaceForCount(tx, ctx.workspace.id);
        const [absCount] = await tx
          .select({ total: count() })
          .from(absences)
          .innerJoin(people, eq(absences.personId, people.id))
          .where(eq(people.workspaceId, ctx.workspace.id));
        if ((absCount?.total ?? 0) >= limits.maxAbsences) {
          throw new ApiHttpError(
            400,
            `Workspace limit of ${limits.maxAbsences} absences reached`,
          );
        }
        const [row] = await tx
          .insert(absences)
          .values({
            personId,
            startDate: body.startDate,
            endDate: body.endDate,
            status: body.status,
            note: body.note ?? null,
          })
          .returning();
        return row;
      });

      return { status: 201, body: created };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.patch('/api/absences/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = updateAbsenceSchema.parse(request.body);
      if (!hasDefinedKeys(body)) {
        return reply.code(400).send({ error: 'No fields provided to update' });
      }
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [existing] = await db
        .select({ absence: absences })
        .from(absences)
        .innerJoin(people, eq(absences.personId, people.id))
        .where(
          and(eq(absences.id, targetId), eq(people.workspaceId, ctx.workspace.id)),
        )
        .limit(1);

      if (!existing) {
        throw new ApiHttpError(404, 'Absence not found');
      }

      const nextStart = body.startDate ?? existing.absence.startDate;
      const nextEnd = body.endDate ?? existing.absence.endDate;
      if (nextEnd < nextStart) {
        throw new ApiHttpError(400, 'endDate must be on or after startDate');
      }

      const [updated] = await db
        .update(absences)
        .set({
          startDate: nextStart,
          endDate: nextEnd,
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.note !== undefined ? { note: body.note } : {}),
        })
        .where(eq(absences.id, targetId))
        .returning();

      return { status: 200, body: updated };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/absences/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [existing] = await db
        .select({ id: absences.id })
        .from(absences)
        .innerJoin(people, eq(absences.personId, people.id))
        .where(
          and(eq(absences.id, targetId), eq(people.workspaceId, ctx.workspace.id)),
        )
        .limit(1);

      if (!existing) {
        throw new ApiHttpError(404, 'Absence not found');
      }

      await db.delete(absences).where(eq(absences.id, targetId));
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // Drag-to-paint (work-planner:WORK-PLANNER-U5): one stroke sets or erases a range of one
  // person's days. src/shared/absencePaint.ts decides the record changes; this applies them in
  // one transaction with the person row locked, so two strokes on the same person cannot
  // interleave and leave overlapping records the engine would read as the larger share.
  app.post('/api/absences/paint', async (request, reply) => {
    try {
      const body = paintAbsenceSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {
        const personId = remapId(ctx, body.personId);
        const result = await db.transaction(async (tx) => {
          await lockWorkspaceForCount(tx, ctx.workspace.id);
          const [person] = await tx
            .select({ id: people.id })
            .from(people)
            .where(and(eq(people.id, personId), eq(people.workspaceId, ctx.workspace.id)))
            .for('update');
          if (!person) throw new ApiHttpError(400, 'Invalid personId for workspace');

          const existing = await tx
            .select()
            .from(absences)
            .where(eq(absences.personId, personId));
          // absences_status_chk holds the column to the AbsenceStatus values, as sandbox.ts relies on.
          const plan = planAbsencePaint(
            existing.map((a) => ({ ...a, status: a.status as AbsenceStatus })),
            { ...body, personId },
          );
          if (plan.creates.length > plan.deletes.length) {
            const [absCount] = await tx
              .select({ total: count() })
              .from(absences)
              .innerJoin(people, eq(absences.personId, people.id))
              .where(eq(people.workspaceId, ctx.workspace.id));
            const nextTotal =
              (absCount?.total ?? 0) - plan.deletes.length + plan.creates.length;
            if (nextTotal > limits.maxAbsences) {
              throw new ApiHttpError(
                400,
                `Workspace limit of ${limits.maxAbsences} absences reached`,
              );
            }
          }

          if (plan.deletes.length > 0) {
            await tx.delete(absences).where(inArray(absences.id, plan.deletes));
          }
          for (const u of plan.updates) {
            await tx
              .update(absences)
              .set({ startDate: u.startDate, endDate: u.endDate })
              .where(eq(absences.id, u.id));
          }
          if (plan.creates.length > 0) {
            await tx.insert(absences).values(plan.creates.map((c) => ({ personId, ...c })));
          }

          const after = await tx
            .select()
            .from(absences)
            .where(eq(absences.personId, personId))
            .orderBy(asc(absences.startDate));
          return {
            personId,
            changes: {
              deleted: plan.deletes.length,
              updated: plan.updates.length,
              created: plan.creates.length,
            },
            absences: after,
          };
        });
        return { status: 200, body: result };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- Role Capacity Rules ---

  app.get('/api/role-rules', async (request) => {
    const workspace = await resolveReadWorkspace(
      db,
      request.cookies[SANDBOX_COOKIE_NAME],
    );
    return db
      .select()
      .from(roleCapacityRules)
      .where(eq(roleCapacityRules.workspaceId, workspace.id))
      .orderBy(asc(roleCapacityRules.role));
  });

  app.put('/api/role-rules', async (request, reply) => {
    try {
      const body = upsertRoleCapacityRuleSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {

      const upserted = await db.transaction(async (tx) => {
        await lockWorkspaceForCount(tx, ctx.workspace.id);
        await assertRoleWithinWorkspaceLimit(tx, ctx.workspace.id, body.role);
        const [row] = await tx
          .insert(roleCapacityRules)
          .values({
            workspaceId: ctx.workspace.id,
            role: body.role,
            minAvailableWeekdays: body.minAvailableWeekdays,
            minAvailableDeployDays: body.minAvailableDeployDays,
          })
          .onConflictDoUpdate({
            target: [roleCapacityRules.workspaceId, roleCapacityRules.role],
            set: {
              minAvailableWeekdays: body.minAvailableWeekdays,
              minAvailableDeployDays: body.minAvailableDeployDays,
            },
          })
          .returning();
        return row;
      });

      return { status: 200, body: upserted };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/role-rules/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [deleted] = await db
        .delete(roleCapacityRules)
        .where(
          and(
            eq(roleCapacityRules.id, targetId),
            eq(roleCapacityRules.workspaceId, ctx.workspace.id),
          ),
        )
        .returning({ id: roleCapacityRules.id });

      if (!deleted) throw new ApiHttpError(404, 'Role rule not found');
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- Deploy Slots CRUD ---

  app.get('/api/deploy-slots', async (request, reply) => {
    try {
      const query = dateRangeQuerySchema.parse(request.query);
      const workspace = await resolveReadWorkspace(
        db,
        request.cookies[SANDBOX_COOKIE_NAME],
      );

      const conditions = [eq(deploySlots.workspaceId, workspace.id)];
      if (query.from) conditions.push(gte(deploySlots.deployDate, query.from));
      if (query.to) conditions.push(lte(deploySlots.deployDate, query.to));

      return db
        .select()
        .from(deploySlots)
        .where(and(...conditions))
        .orderBy(asc(deploySlots.deployDate));
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/deploy-slots', async (request, reply) => {
    try {
      const body = createDeploySlotSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {

      const leadTeamId = remapNullableId(ctx, body.leadTeamId) ?? null;
      const leadPersonId = remapNullableId(ctx, body.leadPersonId) ?? null;

      if (leadTeamId) {
        const [team] = await db
          .select({ id: teams.id })
          .from(teams)
          .where(
            and(eq(teams.id, leadTeamId), eq(teams.workspaceId, ctx.workspace.id)),
          )
          .limit(1);
        if (!team) {
          throw new ApiHttpError(400, 'Invalid leadTeamId for workspace');
        }
      }

      if (leadPersonId) {
        const [person] = await db
          .select({ id: people.id })
          .from(people)
          .where(
            and(eq(people.id, leadPersonId), eq(people.workspaceId, ctx.workspace.id)),
          )
          .limit(1);
        if (!person) {
          throw new ApiHttpError(400, 'Invalid leadPersonId for workspace');
        }
      }

      const created = await db.transaction(async (tx) => {
        await lockWorkspaceForCount(tx, ctx.workspace.id);
        const [slotCount] = await tx
          .select({ total: count() })
          .from(deploySlots)
          .where(eq(deploySlots.workspaceId, ctx.workspace.id));
        if ((slotCount?.total ?? 0) >= limits.maxDeploySlots) {
          throw new ApiHttpError(
            400,
            `Workspace limit of ${limits.maxDeploySlots} deploy slots reached`,
          );
        }
        const [row] = await tx
          .insert(deploySlots)
          .values({
            workspaceId: ctx.workspace.id,
            deployDate: body.deployDate,
            status: body.status,
            leadTeamId,
            leadPersonId,
            comment: body.comment ?? null,
          })
          .returning();
        return row;
      });

      return { status: 201, body: created };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.patch('/api/deploy-slots/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = updateDeploySlotSchema.parse(request.body);
      if (!hasDefinedKeys(body)) {
        return reply.code(400).send({ error: 'No fields provided to update' });
      }
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const leadTeamId = remapNullableId(ctx, body.leadTeamId);
      const leadPersonId = remapNullableId(ctx, body.leadPersonId);

      if (leadTeamId) {
        const [team] = await db
          .select({ id: teams.id })
          .from(teams)
          .where(
            and(eq(teams.id, leadTeamId), eq(teams.workspaceId, ctx.workspace.id)),
          )
          .limit(1);
        if (!team) {
          throw new ApiHttpError(400, 'Invalid leadTeamId for workspace');
        }
      }

      if (leadPersonId) {
        const [person] = await db
          .select({ id: people.id })
          .from(people)
          .where(
            and(eq(people.id, leadPersonId), eq(people.workspaceId, ctx.workspace.id)),
          )
          .limit(1);
        if (!person) {
          throw new ApiHttpError(400, 'Invalid leadPersonId for workspace');
        }
      }

      const [updated] = await db
        .update(deploySlots)
        .set({
          ...(body.deployDate !== undefined ? { deployDate: body.deployDate } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(leadTeamId !== undefined ? { leadTeamId } : {}),
          ...(leadPersonId !== undefined ? { leadPersonId } : {}),
          ...(body.comment !== undefined ? { comment: body.comment } : {}),
        })
        .where(
          and(
            eq(deploySlots.id, targetId),
            eq(deploySlots.workspaceId, ctx.workspace.id),
          ),
        )
        .returning();

      if (!updated) {
        throw new ApiHttpError(404, 'Deploy slot not found');
      }
      return { status: 200, body: updated };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/deploy-slots/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [deleted] = await db
        .delete(deploySlots)
        .where(
          and(
            eq(deploySlots.id, targetId),
            eq(deploySlots.workspaceId, ctx.workspace.id),
          ),
        )
        .returning({ id: deploySlots.id });

      if (!deleted) {
        throw new ApiHttpError(404, 'Deploy slot not found');
      }
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- Capacity, rotation & collision engine (work-planner:WORK-PLANNER-U3) ---
  // Every judgement below is made by src/shared/engine; these handlers only load records,
  // bound the request and hand the result back.

  async function loadEngineIndex(
    workspace: WorkspaceRecord,
    conn: AppDatabase = db,
  ): Promise<CapacityIndex> {
    const { session: _session, ...records } = await loadWorkspaceSnapshot(conn, workspace, false);
    return new CapacityIndex(records, DEFAULT_ENGINE_OPTIONS);
  }

  function assertRangeWithinLimit(from: string, to: string): void {
    if (to < from) throw new ApiHttpError(400, 'to must be on or after from');
    if (daysBetween(from, to) + 1 > ENGINE_MAX_RANGE_DAYS) {
      throw new ApiHttpError(400, `Range exceeds ${ENGINE_MAX_RANGE_DAYS} days`);
    }
  }

  app.get('/api/capacity', async (request, reply) => {
    try {
      if (!enforceReadRateLimit(request, reply)) return;
      const query = capacityQuerySchema.parse(request.query);
      assertRangeWithinLimit(query.from, query.to);
      const workspace = await resolveReadWorkspace(db, request.cookies[SANDBOX_COOKIE_NAME]);
      const index = await loadEngineIndex(workspace);
      const days = computeDailyCapacity(index, query.from, query.to);
      return {
        from: query.from,
        to: query.to,
        granularity: query.granularity,
        operationsCalendarCode: index.options.operationsCalendarCode,
        operationsCalendarFound: index.hasOperationsCalendar(),
        ...(query.granularity === 'week' ? { weeks: aggregateWeekly(days) } : { days }),
      };
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.get('/api/findings', async (request, reply) => {
    try {
      if (!enforceReadRateLimit(request, reply)) return;
      const query = findingsQuerySchema.parse(request.query);
      const today = query.today ?? todayInTimeZone(new Date(), OPERATIONS_TIME_ZONE);
      const from = query.from ?? today;
      const to = query.to ?? addDays(from, query.horizonDays);
      assertRangeWithinLimit(from, to);
      const workspace = await resolveReadWorkspace(db, request.cookies[SANDBOX_COOKIE_NAME]);
      const index = await loadEngineIndex(workspace);
      return evaluateFindings(index, { from, to, today, horizonDays: query.horizonDays });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.get('/api/deploy-slots/:id/lead-candidates', async (request, reply) => {
    try {
      if (!enforceReadRateLimit(request, reply)) return;
      const { id } = idParamSchema.parse(request.params);
      const { roles } = leadCandidatesQuerySchema.parse(request.query);
      const workspace = await resolveReadWorkspace(db, request.cookies[SANDBOX_COOKIE_NAME]);
      const index = await loadEngineIndex(workspace);
      const slot = index.workspace.deploySlots.find((s) => s.id === id);
      if (!slot) throw new ApiHttpError(404, 'Deploy slot not found');
      return { slot, candidates: rankLeadCandidates(index, slot, { roles }) };
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/deploy-slots/rotation/preview', async (request, reply) => {
    try {
      if (!enforceSameOrigin(request, reply)) return;
      if (!enforceReadRateLimit(request, reply)) return;
      const body = rotationRequestSchema.parse(request.body);
      const workspace = await resolveReadWorkspace(db, request.cookies[SANDBOX_COOKIE_NAME]);
      const index = await loadEngineIndex(workspace);
      const assignments = planRotation({
        slots: index.workspace.deploySlots,
        teams: index.workspace.teams,
        ...body,
      });
      return { assignments };
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/deploy-slots/rotation/apply', async (request, reply) => {
    try {
      const body = rotationRequestSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {
        // Read, plan and write in one transaction, with the workspace's slots locked first:
        // planned from an earlier read, a slot edited concurrently would be judged "unchanged"
        // from stale data and skipped, or its lead kept or cleared on the wrong basis.
        // Measured: the integration test with a held row lock failed before this (2026-11-30).
        // The workspace row is locked before the slots, the order every other path that locks
        // both takes (bootstrap apply, capped creates, import commit, workspace deletion).
        const changes = await db.transaction(async (tx) => {
          await lockWorkspaceForCount(tx, ctx.workspace.id);
          await tx
            .select({ id: deploySlots.id })
            .from(deploySlots)
            .where(eq(deploySlots.workspaceId, ctx.workspace.id))
            .orderBy(asc(deploySlots.id))
            .for('update');
          const index = await loadEngineIndex(ctx.workspace, tx);
          const assignments = planRotation({
            slots: index.workspace.deploySlots,
            teams: index.workspace.teams,
            ...body,
            anchorSlotId: remapId(ctx, body.anchorSlotId),
            teamId: remapId(ctx, body.teamId),
          });
          const slotsById = new Map(index.workspace.deploySlots.map((s) => [s.id, s]));

          // A lead who is not a member of the slot's new team is cleared rather than kept: the
          // lead-team change is the point of the request, and the ranker proposes a new lead
          // (inferred, not decided: I9 in §6 of docs/planning/archive/2026-12-01-work-planner-design.md).
          const planned = assignments
            .filter((a) => a.changed)
            .map((a) => {
              const leadPersonId = slotsById.get(a.slotId)?.leadPersonId ?? null;
              const lead = leadPersonId ? index.peopleById.get(leadPersonId) : undefined;
              const keepLead = lead?.teams.some((t) => t.teamId === a.teamId) ?? false;
              return { ...a, leadPersonId: keepLead ? leadPersonId : null };
            });

          for (const c of planned) {
            await tx
              .update(deploySlots)
              .set({ leadTeamId: c.teamId, leadPersonId: c.leadPersonId })
              .where(
                and(eq(deploySlots.id, c.slotId), eq(deploySlots.workspaceId, ctx.workspace.id)),
              );
          }
          return planned;
        });

        return { status: 200, body: { updated: changes.length, changes } };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- .xlsx import & export (work-planner:WORK-PLANNER-U4) ---

  function uploadBytes(request: FastifyRequest): Uint8Array {
    const body = request.body;
    if (!(body instanceof Buffer) || body.byteLength === 0) {
      throw new ApiHttpError(415, `Send the workbook as ${XLSX_CONTENT_TYPE}`);
    }
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }

  // Raw workbook bytes, not multipart: one file per request, nothing else in the body. The
  // parser lives in this encapsulated scope so only the import route accepts binary bodies of
  // up to 5 MiB; every other route keeps answering 415 to them (fifth PR #7 review).
  void app.register(async (scope) => {
    scope.addContentTypeParser(
      [XLSX_CONTENT_TYPE, 'application/octet-stream'],
      { parseAs: 'buffer', bodyLimit: XLSX_LIMITS.maxUploadBytes },
      (_request, body, done) => done(null, body),
    );

    scope.post('/api/import/xlsx', async (request, reply) => {
      try {
        if (!enforceSameOrigin(request, reply)) return;
        const limit = importLimiter.check(clientIpKey(request));
        if (!limit.allowed) {
          reply.header('Retry-After', String(limit.retryAfterSec));
          return reply.code(429).send({ error: 'Too many imports' });
        }
        const query = importQuerySchema.parse(request.query);
        // D2: a visitor's import is always anonymized. Asking otherwise is refused, not ignored.
        if (!query.anonymize && !isAdminRequest(request)) {
          return reply
            .code(403)
            .send({ error: 'Only an admin may import without anonymization', code: 'anonymizer_required' });
        }
        const plan = importTeamPlanning(readWorkbook(uploadBytes(request)), {
          anonymize: query.anonymize,
          targetYear: query.targetYear,
        });
        if (query.mode === 'preview') {
          // The dry-run diff: a commit replaces the whole workspace, so beside what the workbook
          // brings, show what would go. It is the workspace a commit would write to now (the
          // caller's sandbox, else canonical, which a visitor's commit forks first).
          const target = await resolveReadWorkspace(db, request.cookies[SANDBOX_COOKIE_NAME]);
          const current = await loadWorkspaceSnapshot(db, target, false);
          const replaces = {
            people: current.people.length,
            teams: current.teams.length,
            holidayEntries: current.calendars.reduce((n, c) => n + c.entries.length, 0),
            absences: current.absences.length,
            deploySlots: current.deploySlots.length,
            planningItems: current.planningItems.length,
          };
          return reply.code(200).send({ mode: 'preview', report: plan.report, replaces });
        }
        return await withWriteContext(request, reply, async (ctx) => {
          // An admin may import real names anywhere, the canonical workspace included: in this
          // demo real names do not matter (operator, 2026-11-30, answering J8 in §7 of the plan).
          await db.transaction(async (tx) => {
            await replaceWorkspaceContents(tx, ctx.workspace.id, plan);
          });
          return { status: 200, body: { mode: 'commit', report: plan.report } };
        });
      } catch (err) {
        return handleApiError(err, reply);
      }
    });
  });

  function enforceExportRateLimit(request: FastifyRequest, reply: FastifyReply): boolean {
    const res = exportLimiter.check(clientIpKey(request));
    if (!res.allowed) {
      reply.header('Retry-After', String(res.retryAfterSec));
      reply.code(429).send({ error: 'Too many exports' });
      return false;
    }
    return true;
  }

  app.get('/api/export.json', async (request, reply) => {
    try {
      if (!enforceExportRateLimit(request, reply)) return;
      const workspace = await resolveReadWorkspace(db, request.cookies[SANDBOX_COOKIE_NAME]);
      const { session: _session, ...records } = await loadWorkspaceSnapshot(db, workspace, false);
      reply.header('Content-Disposition', 'attachment; filename="work-planner.json"');
      return buildJsonExport(records, workspace.name);
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.get('/api/export.xlsx', async (request, reply) => {
    try {
      if (!enforceExportRateLimit(request, reply)) return;
      const workspace = await resolveReadWorkspace(db, request.cookies[SANDBOX_COOKIE_NAME]);
      const { session: _session, ...records } = await loadWorkspaceSnapshot(db, workspace, false);
      const bytes = buildWorkbookXlsx(records);
      return reply
        .header('Content-Type', XLSX_CONTENT_TYPE)
        .header('Content-Disposition', 'attachment; filename="work-planner.xlsx"')
        .send(Buffer.from(bytes));
    } catch (err) {
      return handleApiError(err, reply);
    }
  });


  // --- Annual recurrence & year bootstrap (work-planner:WORK-PLANNER-U6) ---

  app.post('/api/planning-items/bootstrap/preview', async (request, reply) => {
    try {
      if (!enforceSameOrigin(request, reply)) return;
      if (!enforceReadRateLimit(request, reply)) return;
      const body = bootstrapYearRequestSchema.parse(request.body);
      const workspace = await resolveReadWorkspace(
        db,
        request.cookies[SANDBOX_COOKIE_NAME],
      );
      const index = await loadEngineIndex(workspace);
      return planYearBootstrap(index.workspace, body);
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  const MAX_BOOTSTRAP_PLANNING_ITEMS = 500;
  const MAX_BOOTSTRAP_DEPLOY_SLOTS = 60;
  const BOOTSTRAP_INSERT_CHUNK = 100;

  app.post('/api/planning-items/bootstrap/apply', async (request, reply) => {
    try {
      const body = bootstrapYearRequestSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {
        const result = await db.transaction(async (tx) => {
          // Lock the workspace row FOR NO KEY UPDATE so concurrent bootstrap requests serialize
          // cleanly without conflicting with child-table FOR KEY SHARE FK locks, then lock the
          // workspace's deploy_slots rows FOR UPDATE (matching rotation/apply) so in-flight
          // rotation or slot edits finish before bootstrap plans deploy slots.
          await tx
            .select({ id: workspaces.id })
            .from(workspaces)
            .where(eq(workspaces.id, ctx.workspace.id))
            .for('no key update');
          await tx
            .select({ id: deploySlots.id })
            .from(deploySlots)
            .where(eq(deploySlots.workspaceId, ctx.workspace.id))
            .orderBy(asc(deploySlots.id))
            .for('update');

          const index = await loadEngineIndex(ctx.workspace, tx);
          const plan = planYearBootstrap(index.workspace, body);

          if (plan.planningItemsToCreate.length > MAX_BOOTSTRAP_PLANNING_ITEMS) {
            throw new ApiHttpError(
              400,
              `Bootstrap would create ${plan.planningItemsToCreate.length} planning items, exceeding the limit of ${MAX_BOOTSTRAP_PLANNING_ITEMS} per request`,
            );
          }
          if (plan.deploySlotsToCreate.length > MAX_BOOTSTRAP_DEPLOY_SLOTS) {
            throw new ApiHttpError(
              400,
              `Bootstrap would create ${plan.deploySlotsToCreate.length} deploy slots, exceeding the limit of ${MAX_BOOTSTRAP_DEPLOY_SLOTS} per request`,
            );
          }
          if (
            index.workspace.planningItems.length + plan.planningItemsToCreate.length >
            limits.maxPlanningItems
          ) {
            throw new ApiHttpError(
              400,
              `Workspace limit of ${limits.maxPlanningItems} planning items reached`,
            );
          }
          if (
            index.workspace.deploySlots.length + plan.deploySlotsToCreate.length >
            limits.maxDeploySlots
          ) {
            throw new ApiHttpError(
              400,
              `Workspace limit of ${limits.maxDeploySlots} deploy slots reached`,
            );
          }

          const validatedItems = plan.planningItemsToCreate.map((it) =>
            createPlanningItemSchema.parse(it),
          );
          const validatedSlots = plan.deploySlotsToCreate.map((sl) =>
            createDeploySlotSchema.parse(sl),
          );

          for (let i = 0; i < validatedItems.length; i += BOOTSTRAP_INSERT_CHUNK) {
            const chunk = validatedItems.slice(i, i + BOOTSTRAP_INSERT_CHUNK);
            await tx.insert(planningItems).values(
              chunk.map((it) => ({
                workspaceId: ctx.workspace.id,
                stream: it.stream,
                processArea: it.processArea ?? null,
                title: it.title,
                startDate: it.startDate,
                endDate: it.endDate,
                reminderDate: it.reminderDate ?? null,
                deadlineDate: it.deadlineDate ?? null,
                isTentative: it.isTentative ?? false,
                ownerRole: it.ownerRole ?? null,
                recurrenceRule: it.recurrenceRule ?? null,
                notes: it.notes ?? null,
              })),
            );
          }

          for (let i = 0; i < validatedSlots.length; i += BOOTSTRAP_INSERT_CHUNK) {
            const chunk = validatedSlots.slice(i, i + BOOTSTRAP_INSERT_CHUNK);
            await tx.insert(deploySlots).values(
              chunk.map((sl) => ({
                workspaceId: ctx.workspace.id,
                deployDate: sl.deployDate,
                status: sl.status ?? 'deploy',
                leadTeamId: sl.leadTeamId ?? null,
                leadPersonId: sl.leadPersonId ?? null,
                comment: sl.comment ?? null,
              })),
            );
          }

          return {
            year: plan.year,
            createdPlanningItems: plan.planningItemsToCreate.length,
            createdDeploySlots: plan.deploySlotsToCreate.length,
            skippedExisting: plan.skippedExisting,
            unrecognizedRules: plan.unrecognizedRules,
          };
        });

        return { status: 200, body: result };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  // --- Planning Items CRUD ---

  app.get('/api/planning-items', async (request, reply) => {
    try {
      const query = planningQuerySchema.parse(request.query);
      const workspace = await resolveReadWorkspace(
        db,
        request.cookies[SANDBOX_COOKIE_NAME],
      );

      const conditions = [eq(planningItems.workspaceId, workspace.id)];
      if (query.stream) conditions.push(eq(planningItems.stream, query.stream));
      if (query.processArea) {
        conditions.push(eq(planningItems.processArea, query.processArea));
      }
      if (query.from) conditions.push(gte(planningItems.endDate, query.from));
      if (query.to) conditions.push(lte(planningItems.startDate, query.to));

      return db
        .select()
        .from(planningItems)
        .where(and(...conditions))
        .orderBy(asc(planningItems.startDate), asc(planningItems.title));
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.post('/api/planning-items', async (request, reply) => {
    try {
      const body = createPlanningItemSchema.parse(request.body);
      return await withWriteContext(request, reply, async (ctx) => {
        const created = await db.transaction(async (tx) => {
          await lockWorkspaceForCount(tx, ctx.workspace.id);
          const [itemCount] = await tx
            .select({ total: count() })
            .from(planningItems)
            .where(eq(planningItems.workspaceId, ctx.workspace.id));
          if ((itemCount?.total ?? 0) >= limits.maxPlanningItems) {
            throw new ApiHttpError(
              400,
              `Workspace limit of ${limits.maxPlanningItems} planning items reached`,
            );
          }
          const [row] = await tx
            .insert(planningItems)
            .values({
              workspaceId: ctx.workspace.id,
              stream: body.stream,
              processArea: body.processArea ?? null,
              title: body.title,
              startDate: body.startDate,
              endDate: body.endDate,
              reminderDate: body.reminderDate ?? null,
              deadlineDate: body.deadlineDate ?? null,
              isTentative: body.isTentative,
              ownerRole: body.ownerRole ?? null,
              recurrenceRule: body.recurrenceRule ?? null,
              notes: body.notes ?? null,
            })
            .returning();
          return row;
        });

        return { status: 201, body: created };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.patch('/api/planning-items/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      const body = updatePlanningItemSchema.parse(request.body);
      if (!hasDefinedKeys(body)) {
        return reply.code(400).send({ error: 'No fields provided to update' });
      }
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [existing] = await db
        .select()
        .from(planningItems)
        .where(
          and(
            eq(planningItems.id, targetId),
            eq(planningItems.workspaceId, ctx.workspace.id),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new ApiHttpError(404, 'Planning item not found');
      }

      const nextStart = body.startDate ?? existing.startDate;
      const nextEnd = body.endDate ?? existing.endDate;
      if (nextEnd < nextStart) {
        throw new ApiHttpError(400, 'endDate must be on or after startDate');
      }

      const [updated] = await db
        .update(planningItems)
        .set({
          startDate: nextStart,
          endDate: nextEnd,
          ...(body.stream !== undefined ? { stream: body.stream } : {}),
          ...(body.processArea !== undefined
            ? { processArea: body.processArea }
            : {}),
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.reminderDate !== undefined
            ? { reminderDate: body.reminderDate }
            : {}),
          ...(body.deadlineDate !== undefined
            ? { deadlineDate: body.deadlineDate }
            : {}),
          ...(body.isTentative !== undefined
            ? { isTentative: body.isTentative }
            : {}),
          ...(body.ownerRole !== undefined ? { ownerRole: body.ownerRole } : {}),
          ...(body.recurrenceRule !== undefined
            ? { recurrenceRule: body.recurrenceRule }
            : {}),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
        })
        .where(
          and(
            eq(planningItems.id, targetId),
            eq(planningItems.workspaceId, ctx.workspace.id),
          ),
        )
        .returning();

      return { status: 200, body: updated };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });

  app.delete('/api/planning-items/:id', async (request, reply) => {
    try {
      const { id } = idParamSchema.parse(request.params);
      return await withWriteContext(request, reply, async (ctx) => {

      const targetId = remapId(ctx, id);
      const [deleted] = await db
        .delete(planningItems)
        .where(
          and(
            eq(planningItems.id, targetId),
            eq(planningItems.workspaceId, ctx.workspace.id),
          ),
        )
        .returning({ id: planningItems.id });

      if (!deleted) {
        throw new ApiHttpError(404, 'Planning item not found');
      }
      return { status: 204 };
      });
    } catch (err) {
      return handleApiError(err, reply);
    }
  });
}
