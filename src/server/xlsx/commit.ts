// Writes an ImportPlan into a workspace, replacing everything the workspace held. Runs inside
// the caller's transaction so a failed import leaves the workspace as it was.
//
// Every insert is batched. Postgres and postgres.js accept at most 65,534 bound values per
// statement, and nothing upstream caps items, holiday entries, slots or memberships at that
// scale: 6,000 demo rows or 2,000 people in 12 teams each failed as a 500 in one INSERT
// (seventh PR #7 review, reproduced by the integration test before this change).

import { eq } from 'drizzle-orm';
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
import type { ImportPlan } from './import.js';

/** Rows per INSERT: 1,000 rows × at most 14 columns stays far below 65,534 values. */
const BATCH_ROWS = 1000;

const cap = (s: string | null, n: number) => (s === null ? null : s.slice(0, n));

function* batches<T>(rows: T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += BATCH_ROWS) yield rows.slice(i, i + BATCH_ROWS);
}

export async function replaceWorkspaceContents(
  tx: AppDatabase,
  workspaceId: string,
  plan: ImportPlan,
): Promise<void> {
  // Two commits into one workspace at once interleaved their deletes and inserts, and the
  // second failed on a unique key (409 in 3 of 3 runs, twelfth PR #7 review). The workspace row
  // is locked for the whole replace, so they run one after the other.
  await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for('update');

  // Deletion order respects people.calendar_id ON DELETE RESTRICT; the rest cascades.
  await tx.delete(deploySlots).where(eq(deploySlots.workspaceId, workspaceId));
  await tx.delete(planningItems).where(eq(planningItems.workspaceId, workspaceId));
  await tx.delete(roleCapacityRules).where(eq(roleCapacityRules.workspaceId, workspaceId));
  await tx.delete(people).where(eq(people.workspaceId, workspaceId));
  await tx.delete(teams).where(eq(teams.workspaceId, workspaceId));
  await tx.delete(holidayCalendars).where(eq(holidayCalendars.workspaceId, workspaceId));

  const calendarIdByCode = new Map<string, string>();
  for (const cal of plan.calendars) {
    const [row] = await tx
      .insert(holidayCalendars)
      .values({ workspaceId, code: cal.code, name: cal.name })
      .returning({ id: holidayCalendars.id });
    calendarIdByCode.set(cal.code, row!.id);
    const entries = cal.entries.map((e) => ({ calendarId: row!.id, ...e, name: e.name.slice(0, 140) }));
    for (const batch of batches(entries)) await tx.insert(holidayEntries).values(batch);
  }

  // Ids are matched back by the returned name, never by RETURNING row order. Names are unique
  // per import: the importer dedupes people and teams after cutting them to these widths.
  const teamIdByName = new Map<string, string>();
  for (const batch of batches(plan.teams.map((t) => ({ workspaceId, ...t, name: t.name.slice(0, 100) })))) {
    const rows = await tx.insert(teams).values(batch).returning({ id: teams.id, name: teams.name });
    for (const r of rows) teamIdByName.set(r.name, r.id);
  }
  const teamId = (name: string | null) => (name ? (teamIdByName.get(name.slice(0, 100)) ?? null) : null);

  const personIdByName = new Map<string, string>();
  const peopleRows = plan.people.map((p) => ({
    workspaceId,
    displayName: p.displayName.slice(0, 120),
    role: p.role.slice(0, 80),
    managerName: cap(p.managerName, 120),
    calendarId: calendarIdByCode.get(p.calendarCode)!,
    active: true,
  }));
  for (const batch of batches(peopleRows)) {
    const rows = await tx
      .insert(people)
      .values(batch)
      .returning({ id: people.id, displayName: people.displayName });
    for (const r of rows) personIdByName.set(r.displayName, r.id);
  }
  const personId = (name: string | null) =>
    name ? (personIdByName.get(name.slice(0, 120)) ?? null) : null;

  const memberships = plan.people.flatMap((p) =>
    p.teams.flatMap((t) => {
      const tid = teamId(t.name);
      const pid = personId(p.displayName);
      return tid && pid ? [{ personId: pid, teamId: tid, weight: t.weight }] : [];
    }),
  );
  for (const batch of batches(memberships)) await tx.insert(personTeams).values(batch);

  const absenceRows = plan.absences.flatMap((a) => {
    const pid = personId(a.personName);
    return pid
      ? [{ personId: pid, startDate: a.startDate, endDate: a.endDate, status: a.status, note: cap(a.note, 300) }]
      : [];
  });
  for (const batch of batches(absenceRows)) await tx.insert(absences).values(batch);

  const slotRows = plan.deploySlots.map((s) => ({
    workspaceId,
    deployDate: s.deployDate,
    status: s.status,
    leadTeamId: teamId(s.leadTeamName),
    leadPersonId: personId(s.leadPersonName),
    comment: cap(s.comment, 400),
  }));
  for (const batch of batches(slotRows)) await tx.insert(deploySlots).values(batch);

  const itemRows = plan.planningItems.map((it) => ({ workspaceId, ...it }));
  for (const batch of batches(itemRows)) await tx.insert(planningItems).values(batch);
}
