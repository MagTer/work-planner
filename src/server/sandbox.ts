import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import type {
  AbsenceStatus,
  DeployStatus,
  HolidayKind,
  PlanningStream,
  ProcessArea,
  SessionInfo,
  WorkspaceSnapshot,
} from '../shared/index.js';
import type { AppDatabase } from './db/client.js';
import { WORKSPACE_SYNC_LOCK_ID } from './db/migrate.js';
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
} from './db/schema.js';
import { ensureCanonicalWorkspace } from './db/seed.js';

export interface WorkspaceRecord {
  id: string;
  slug: string;
  name: string;
  isCanonical: boolean;
  expiresAt: Date | null;
}

export interface ForkResult {
  workspace: WorkspaceRecord;
  idMap: Map<string, string>;
}

const SANDBOX_SLUG_PATTERN = /^sbx_[0-9a-f]{24}$/;
const LAST_ACCESSED_TOUCH_INTERVAL_MS = 60 * 1000;

export function isValidSandboxSlug(slug: string | undefined): slug is string {
  return typeof slug === 'string' && SANDBOX_SLUG_PATTERN.test(slug);
}

function mustMapId(idMap: Map<string, string>, oldId: string, label: string): string {
  const mapped = idMap.get(oldId);
  if (!mapped) {
    throw new Error(`Missing mapped ID for ${label} (${oldId}) during sandbox fork`);
  }
  return mapped;
}

export async function getCanonicalWorkspace(db: AppDatabase): Promise<WorkspaceRecord> {
  const existing = await db
    .select({
      id: workspaces.id,
      slug: workspaces.slug,
      name: workspaces.name,
      isCanonical: workspaces.isCanonical,
      expiresAt: workspaces.expiresAt,
    })
    .from(workspaces)
    .where(eq(workspaces.isCanonical, true))
    .limit(1);

  if (existing[0]) return existing[0];

  await ensureCanonicalWorkspace(db);
  const seeded = await db
    .select({
      id: workspaces.id,
      slug: workspaces.slug,
      name: workspaces.name,
      isCanonical: workspaces.isCanonical,
      expiresAt: workspaces.expiresAt,
    })
    .from(workspaces)
    .where(eq(workspaces.isCanonical, true))
    .limit(1);

  if (!seeded[0]) throw new Error('Canonical workspace missing after seed');
  return seeded[0];
}

export async function findActiveSandbox(
  db: AppDatabase,
  slug: string | undefined,
  now: Date = new Date(),
): Promise<WorkspaceRecord | null> {
  if (!isValidSandboxSlug(slug)) return null;

  const rows = await db
    .select({
      id: workspaces.id,
      slug: workspaces.slug,
      name: workspaces.name,
      isCanonical: workspaces.isCanonical,
      expiresAt: workspaces.expiresAt,
      lastAccessedAt: workspaces.lastAccessedAt,
    })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.slug, slug),
        eq(workspaces.isCanonical, false),
        gt(workspaces.expiresAt, now),
      ),
    )
    .limit(1);

  const found = rows[0];
  if (!found) return null;

  if (now.getTime() - found.lastAccessedAt.getTime() >= LAST_ACCESSED_TOUCH_INTERVAL_MS) {
    await db
      .update(workspaces)
      .set({ lastAccessedAt: now })
      .where(eq(workspaces.id, found.id));
  }

  return {
    id: found.id,
    slug: found.slug,
    name: found.name,
    isCanonical: found.isCanonical,
    expiresAt: found.expiresAt,
  };
}

export async function resolveReadWorkspace(
  db: AppDatabase,
  sandboxSlug: string | undefined,
  now: Date = new Date(),
): Promise<WorkspaceRecord> {
  const sandbox = await findActiveSandbox(db, sandboxSlug, now);
  if (sandbox) return sandbox;
  return getCanonicalWorkspace(db);
}

export async function deleteSandboxBySlug(
  db: AppDatabase,
  slug: string | undefined,
): Promise<boolean> {
  if (!isValidSandboxSlug(slug)) return false;
  const deleted = await db
    .delete(workspaces)
    .where(and(eq(workspaces.slug, slug), eq(workspaces.isCanonical, false)))
    .returning({ id: workspaces.id });
  return deleted.length > 0;
}

export async function deleteSandboxById(
  db: AppDatabase,
  id: string,
): Promise<void> {
  await db
    .delete(workspaces)
    .where(and(eq(workspaces.id, id), eq(workspaces.isCanonical, false)));
}

export async function evictExcessSandboxes(
  db: AppDatabase,
  maxActive: number,
  options: { now?: Date; protectId?: string } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${WORKSPACE_SYNC_LOCK_ID})`);

    await tx
      .delete(workspaces)
      .where(
        and(eq(workspaces.isCanonical, false), lte(workspaces.expiresAt, now)),
      );

    const activeSandboxes = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.isCanonical, false))
      .orderBy(
        asc(workspaces.lastAccessedAt),
        asc(workspaces.createdAt),
        asc(workspaces.id),
      );

    const excess = activeSandboxes.length - maxActive;
    if (excess > 0) {
      const candidates = options.protectId
        ? activeSandboxes.filter((r) => r.id !== options.protectId)
        : activeSandboxes;
      const evictIds = candidates.slice(0, excess).map((r) => r.id);
      if (evictIds.length > 0) {
        await tx.delete(workspaces).where(inArray(workspaces.id, evictIds));
      }
    }
  });
}

export async function forkCanonicalWorkspace(
  db: AppDatabase,
  options: { ttlMs: number; maxActive: number; now?: Date; deferEviction?: boolean },
): Promise<ForkResult> {
  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + options.ttlMs);

  await ensureCanonicalWorkspace(db);

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${WORKSPACE_SYNC_LOCK_ID})`);

    // 1. Prune expired sandboxes.
    await tx
      .delete(workspaces)
      .where(
        and(eq(workspaces.isCanonical, false), lte(workspaces.expiresAt, now)),
      );

    // 2. Enforce maxActive cap via deterministic LRU eviction unless deferred
    // until after the caller's first write succeeds.
    if (!options.deferEviction) {
      const activeSandboxes = await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.isCanonical, false))
        .orderBy(
          asc(workspaces.lastAccessedAt),
          asc(workspaces.createdAt),
          asc(workspaces.id),
        );

      const excess = activeSandboxes.length - options.maxActive + 1;
      if (excess > 0) {
        const evictIds = activeSandboxes.slice(0, excess).map((r) => r.id);
        if (evictIds.length > 0) {
          await tx.delete(workspaces).where(inArray(workspaces.id, evictIds));
        }
      }
    }

    // 3. Read canonical workspace & create new sandbox workspace.
    const [canonical] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.isCanonical, true))
      .limit(1);
    if (!canonical) throw new Error('Canonical workspace not found during fork');

    const newWorkspaceId = randomUUID();
    const slug = `sbx_${randomBytes(12).toString('hex')}`;
    const [created] = await tx
      .insert(workspaces)
      .values({
        id: newWorkspaceId,
        slug,
        name: `${canonical.name} (Sandbox)`,
        isCanonical: false,
        expiresAt,
        lastAccessedAt: now,
        createdAt: now,
      })
      .returning({
        id: workspaces.id,
        slug: workspaces.slug,
        name: workspaces.name,
        isCanonical: workspaces.isCanonical,
        expiresAt: workspaces.expiresAt,
      });

    if (!created) throw new Error('Failed to create sandbox workspace');

    const idMap = new Map<string, string>();
    idMap.set(canonical.id, created.id);

    // 4. Clone holiday_calendars + holiday_entries using pre-generated UUIDs.
    const srcCalendars = await tx
      .select()
      .from(holidayCalendars)
      .where(eq(holidayCalendars.workspaceId, canonical.id));

    const srcCalendarIds = srcCalendars.map((c) => c.id);
    if (srcCalendars.length > 0) {
      const calendarValues = srcCalendars.map((c) => {
        const newId = randomUUID();
        idMap.set(c.id, newId);
        return {
          id: newId,
          workspaceId: created.id,
          code: c.code,
          name: c.name,
        };
      });
      await tx.insert(holidayCalendars).values(calendarValues);

      const srcEntries = await tx
        .select()
        .from(holidayEntries)
        .where(inArray(holidayEntries.calendarId, srcCalendarIds));

      if (srcEntries.length > 0) {
        const entryValues = srcEntries.map((e) => {
          const newId = randomUUID();
          idMap.set(e.id, newId);
          return {
            id: newId,
            calendarId: mustMapId(idMap, e.calendarId, 'calendar'),
            startDate: e.startDate,
            endDate: e.endDate,
            name: e.name,
            kind: e.kind,
          };
        });
        await tx.insert(holidayEntries).values(entryValues);
      }
    }

    // 5. Clone teams
    const srcTeams = await tx
      .select()
      .from(teams)
      .where(eq(teams.workspaceId, canonical.id));

    if (srcTeams.length > 0) {
      const teamValues = srcTeams.map((t) => {
        const newId = randomUUID();
        idMap.set(t.id, newId);
        return {
          id: newId,
          workspaceId: created.id,
          name: t.name,
          shortCode: t.shortCode,
          color: t.color,
          participatesInDeployRotation: t.participatesInDeployRotation,
          rotationOrder: t.rotationOrder,
          minDevsOnDeploy: t.minDevsOnDeploy,
        };
      });
      await tx.insert(teams).values(teamValues);
    }

    // 6. Clone people, person_teams, absences
    const srcPeople = await tx
      .select()
      .from(people)
      .where(eq(people.workspaceId, canonical.id));

    const srcPersonIds = srcPeople.map((p) => p.id);
    if (srcPeople.length > 0) {
      const peopleValues = srcPeople.map((p) => {
        const newId = randomUUID();
        idMap.set(p.id, newId);
        return {
          id: newId,
          workspaceId: created.id,
          displayName: p.displayName,
          role: p.role,
          managerName: p.managerName,
          calendarId: mustMapId(idMap, p.calendarId, 'person calendar'),
          active: p.active,
        };
      });
      await tx.insert(people).values(peopleValues);

      const srcMemberships = await tx
        .select()
        .from(personTeams)
        .where(inArray(personTeams.personId, srcPersonIds));

      if (srcMemberships.length > 0) {
        await tx.insert(personTeams).values(
          srcMemberships.map((m) => ({
            personId: mustMapId(idMap, m.personId, 'membership person'),
            teamId: mustMapId(idMap, m.teamId, 'membership team'),
            weight: m.weight,
          })),
        );
      }

      const srcAbsences = await tx
        .select()
        .from(absences)
        .where(inArray(absences.personId, srcPersonIds));

      if (srcAbsences.length > 0) {
        const absenceValues = srcAbsences.map((a) => {
          const newId = randomUUID();
          idMap.set(a.id, newId);
          return {
            id: newId,
            personId: mustMapId(idMap, a.personId, 'absence person'),
            startDate: a.startDate,
            endDate: a.endDate,
            status: a.status,
            note: a.note,
          };
        });
        await tx.insert(absences).values(absenceValues);
      }
    }

    // 7. Clone role_capacity_rules
    const srcRules = await tx
      .select()
      .from(roleCapacityRules)
      .where(eq(roleCapacityRules.workspaceId, canonical.id));

    if (srcRules.length > 0) {
      const ruleValues = srcRules.map((r) => {
        const newId = randomUUID();
        idMap.set(r.id, newId);
        return {
          id: newId,
          workspaceId: created.id,
          role: r.role,
          minAvailableWeekdays: r.minAvailableWeekdays,
          minAvailableDeployDays: r.minAvailableDeployDays,
        };
      });
      await tx.insert(roleCapacityRules).values(ruleValues);
    }

    // 8. Clone deploy_slots
    const srcSlots = await tx
      .select()
      .from(deploySlots)
      .where(eq(deploySlots.workspaceId, canonical.id));

    if (srcSlots.length > 0) {
      const slotValues = srcSlots.map((s) => {
        const newId = randomUUID();
        idMap.set(s.id, newId);
        return {
          id: newId,
          workspaceId: created.id,
          deployDate: s.deployDate,
          status: s.status,
          leadTeamId: s.leadTeamId
            ? mustMapId(idMap, s.leadTeamId, 'deploy lead team')
            : null,
          leadPersonId: s.leadPersonId
            ? mustMapId(idMap, s.leadPersonId, 'deploy lead person')
            : null,
          comment: s.comment,
        };
      });
      await tx.insert(deploySlots).values(slotValues);
    }

    // 9. Clone planning_items
    const srcItems = await tx
      .select()
      .from(planningItems)
      .where(eq(planningItems.workspaceId, canonical.id));

    if (srcItems.length > 0) {
      const itemValues = srcItems.map((item) => {
        const newId = randomUUID();
        idMap.set(item.id, newId);
        return {
          id: newId,
          workspaceId: created.id,
          stream: item.stream,
          processArea: item.processArea,
          title: item.title,
          startDate: item.startDate,
          endDate: item.endDate,
          reminderDate: item.reminderDate,
          deadlineDate: item.deadlineDate,
          isTentative: item.isTentative,
          ownerRole: item.ownerRole,
          recurrenceRule: item.recurrenceRule,
          notes: item.notes,
        };
      });
      await tx.insert(planningItems).values(itemValues);
    }

    return { workspace: created, idMap };
  });
}

export function buildSessionInfo(
  workspace: WorkspaceRecord,
  isAdmin: boolean,
): SessionInfo {
  return {
    mode: workspace.isCanonical ? 'canonical' : 'sandbox',
    workspaceId: workspace.id,
    workspaceSlug: workspace.slug,
    workspaceName: workspace.name,
    isAdmin,
    sandboxExpiresAt: workspace.expiresAt ? workspace.expiresAt.toISOString() : null,
  };
}

export async function loadWorkspaceSnapshot(
  db: AppDatabase,
  workspace: WorkspaceRecord,
  isAdmin: boolean,
): Promise<WorkspaceSnapshot> {
  const [teamRows, peopleRows, calRows, ruleRows, slotRows, itemRows] =
    await Promise.all([
      db
        .select()
        .from(teams)
        .where(eq(teams.workspaceId, workspace.id))
        .orderBy(asc(teams.rotationOrder), asc(teams.name)),
      db
        .select()
        .from(people)
        .where(eq(people.workspaceId, workspace.id))
        .orderBy(asc(people.displayName)),
      db
        .select()
        .from(holidayCalendars)
        .where(eq(holidayCalendars.workspaceId, workspace.id))
        .orderBy(asc(holidayCalendars.code)),
      db
        .select()
        .from(roleCapacityRules)
        .where(eq(roleCapacityRules.workspaceId, workspace.id))
        .orderBy(asc(roleCapacityRules.role)),
      db
        .select()
        .from(deploySlots)
        .where(eq(deploySlots.workspaceId, workspace.id))
        .orderBy(asc(deploySlots.deployDate)),
      db
        .select()
        .from(planningItems)
        .where(eq(planningItems.workspaceId, workspace.id))
        .orderBy(asc(planningItems.startDate), asc(planningItems.title)),
    ]);

  const personIds = peopleRows.map((p) => p.id);
  const calendarIds = calRows.map((c) => c.id);

  const [membershipRows, absenceRows, entryRows] = await Promise.all([
    personIds.length > 0
      ? db.select().from(personTeams).where(inArray(personTeams.personId, personIds))
      : Promise.resolve([]),
    personIds.length > 0
      ? db
          .select()
          .from(absences)
          .where(inArray(absences.personId, personIds))
          .orderBy(asc(absences.startDate))
      : Promise.resolve([]),
    calendarIds.length > 0
      ? db
          .select()
          .from(holidayEntries)
          .where(inArray(holidayEntries.calendarId, calendarIds))
          .orderBy(asc(holidayEntries.startDate))
      : Promise.resolve([]),
  ]);

  const teamsByPerson = new Map<string, Array<{ teamId: string; weight: number }>>();
  for (const m of membershipRows) {
    const list = teamsByPerson.get(m.personId) ?? [];
    list.push({ teamId: m.teamId, weight: m.weight });
    teamsByPerson.set(m.personId, list);
  }

  const entriesByCalendar = new Map<string, typeof entryRows>();
  for (const e of entryRows) {
    const list = entriesByCalendar.get(e.calendarId) ?? [];
    list.push(e);
    entriesByCalendar.set(e.calendarId, list);
  }

  return {
    session: buildSessionInfo(workspace, isAdmin),
    teams: teamRows,
    people: peopleRows.map((p) => ({
      ...p,
      teams: teamsByPerson.get(p.id) ?? [],
    })),
    calendars: calRows.map((c) => ({
      ...c,
      entries: (entriesByCalendar.get(c.id) ?? []).map((e) => ({
        ...e,
        kind: e.kind as HolidayKind,
      })),
    })),
    absences: absenceRows.map((a) => ({
      ...a,
      status: a.status as AbsenceStatus,
    })),
    roleCapacityRules: ruleRows,
    deploySlots: slotRows.map((s) => ({
      ...s,
      status: s.status as DeployStatus,
    })),
    planningItems: itemRows.map((item) => ({
      ...item,
      stream: item.stream as PlanningStream,
      processArea: item.processArea as ProcessArea | null,
    })),
  };
}
