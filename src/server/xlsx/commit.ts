// Writes an ImportPlan into a workspace, replacing everything the workspace held. Runs inside
// the caller's transaction so a failed import leaves the workspace as it was.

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
} from '../db/schema.js';
import type { ImportPlan } from './import.js';

const cap = (s: string | null, n: number) => (s === null ? null : s.slice(0, n));

export async function replaceWorkspaceContents(
  tx: AppDatabase,
  workspaceId: string,
  plan: ImportPlan,
): Promise<void> {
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
    if (cal.entries.length) {
      await tx.insert(holidayEntries).values(
        cal.entries.map((e) => ({ calendarId: row!.id, ...e, name: e.name.slice(0, 140) })),
      );
    }
  }

  const teamIdByName = new Map<string, string>();
  if (plan.teams.length) {
    const rows = await tx
      .insert(teams)
      .values(plan.teams.map((t) => ({ workspaceId, ...t, name: t.name.slice(0, 100) })))
      .returning({ id: teams.id, name: teams.name });
    for (const r of rows) teamIdByName.set(r.name, r.id);
  }
  const teamId = (name: string | null) => (name ? (teamIdByName.get(name.slice(0, 100)) ?? null) : null);

  const personIdByName = new Map<string, string>();
  if (plan.people.length) {
    const rows = await tx
      .insert(people)
      .values(
        plan.people.map((p) => ({
          workspaceId,
          displayName: p.displayName.slice(0, 120),
          role: p.role.slice(0, 80),
          managerName: cap(p.managerName, 120),
          calendarId: calendarIdByCode.get(p.calendarCode)!,
          active: true,
        })),
      )
      .returning({ id: people.id, displayName: people.displayName });
    rows.forEach((r, i) => personIdByName.set(plan.people[i]!.displayName.slice(0, 120), r.id));

    const memberships = plan.people.flatMap((p) =>
      p.teams.flatMap((t) => {
        const tid = teamId(t.name);
        const pid = personIdByName.get(p.displayName.slice(0, 120));
        return tid && pid ? [{ personId: pid, teamId: tid, weight: t.weight }] : [];
      }),
    );
    if (memberships.length) await tx.insert(personTeams).values(memberships);
  }
  const personId = (name: string | null) =>
    name ? (personIdByName.get(name.slice(0, 120)) ?? null) : null;

  const absenceRows = plan.absences.flatMap((a) => {
    const pid = personId(a.personName);
    return pid
      ? [{ personId: pid, startDate: a.startDate, endDate: a.endDate, status: a.status, note: cap(a.note, 300) }]
      : [];
  });
  // Batched: the real workbook yields ~1,000 absences.
  for (let i = 0; i < absenceRows.length; i += 1000) {
    await tx.insert(absences).values(absenceRows.slice(i, i + 1000));
  }

  if (plan.deploySlots.length) {
    await tx.insert(deploySlots).values(
      plan.deploySlots.map((s) => ({
        workspaceId,
        deployDate: s.deployDate,
        status: s.status,
        leadTeamId: teamId(s.leadTeamName),
        leadPersonId: personId(s.leadPersonName),
        comment: cap(s.comment, 400),
      })),
    );
  }

  if (plan.planningItems.length) {
    await tx.insert(planningItems).values(plan.planningItems.map((it) => ({ workspaceId, ...it })));
  }
}
