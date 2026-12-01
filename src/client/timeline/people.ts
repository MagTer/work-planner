import type {
  AbsenceStatus,
  CapacityIndex,
  Finding,
  HolidayCalendar,
  Person,
  Team,
} from '../../shared/index.js';
import type { PeopleFilter } from './view.js';

// Which people and role rows the timeline shows, in what order, and how consecutive daily
// absences coalesce into bars. Nothing here judges whether capacity is enough (work-planner:ADR-003):
// "collisions only" and breached-role visibility read the engine's own findings.

/** The team a person is listed under: the heaviest membership, ties to the earlier one. */
export function primaryTeamId(person: Pick<Person, 'teams'>): string | null {
  let best: { teamId: string; weight: number } | null = null;
  for (const m of person.teams) if (!best || m.weight > best.weight) best = m;
  return best?.teamId ?? null;
}

/**
 * Active people ordered by primary team (rotation order first, then name; no team last), then
 * by name. Inactive people are not on the timeline: the engine does not count them.
 */
export function orderPeople(people: readonly Person[], teams: readonly Team[]): Person[] {
  const teamRank = new Map(
    [...teams]
      .sort(
        (a, b) =>
          (a.rotationOrder ?? Number.MAX_SAFE_INTEGER) - (b.rotationOrder ?? Number.MAX_SAFE_INTEGER) ||
          a.name.localeCompare(b.name),
      )
      .map((t, i) => [t.id, i]),
  );
  const rank = (p: Person) => {
    const id = primaryTeamId(p);
    return id === null ? Number.MAX_SAFE_INTEGER : (teamRank.get(id) ?? Number.MAX_SAFE_INTEGER - 1);
  };
  return people
    .filter((p) => p.active)
    .sort((a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
}

/**
 * People named by a finding in the view: the lead a lead finding is about, the developers of a
 * short-handed lead team who are not fully there that day, and the people of a breached role who
 * are not fully there that day. "Not fully there" is the engine's own person-day reading.
 */
export function implicatedPeople(findings: readonly Finding[], index: CapacityIndex): Set<string> {
  const ids = new Set<string>();
  const away = (personId: string, date: string) => index.personAvailability(personId, date).worstCase < 1;
  for (const f of findings) {
    switch (f.rule) {
      case 'deploy_lead_missing_or_absent':
        if (f.details.leadPersonId) ids.add(f.details.leadPersonId);
        break;
      case 'deploy_team_low_capacity': {
        const d = f.details;
        if (d.reason !== 'below_min_devs') break;
        for (const p of index.activePeople) {
          if (p.role !== index.options.developerRole) continue;
          if (!p.teams.some((m) => m.teamId === d.teamId)) continue;
          if (away(p.id, f.date)) ids.add(p.id);
        }
        break;
      }
      case 'role_floor_breach':
        for (const p of index.activePeople) {
          if (p.role === f.details.role && away(p.id, f.date)) ids.add(p.id);
        }
        break;
      default:
        break;
    }
  }
  return ids;
}

export function filterPeople(
  ordered: readonly Person[],
  teams: readonly Team[],
  calendars: readonly HolidayCalendar[],
  filter: PeopleFilter,
  implicated: ReadonlySet<string> | null,
): Person[] {
  const codeById = new Map(calendars.map((c) => [c.id, c.code]));
  const teamId = filter.team ? (teams.find((t) => t.name === filter.team)?.id ?? null) : null;
  return ordered.filter(
    (p) =>
      (!filter.team || (teamId !== null && p.teams.some((m) => m.teamId === teamId))) &&
      (!filter.role || p.role === filter.role) &&
      (!filter.manager || p.managerName === filter.manager) &&
      (!filter.country || codeById.get(p.calendarId) === filter.country) &&
      (!filter.collisionsOnly || (implicated?.has(p.id) ?? false)),
  );
}

/** Distinct, sorted option values for the filter bar. */
export function filterOptions(people: readonly Person[], calendars: readonly HolidayCalendar[]) {
  const active = people.filter((p) => p.active);
  const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort((a, b) => a.localeCompare(b));
  const usedCalendars = new Set(active.map((p) => p.calendarId));
  return {
    roles: sorted(active.map((p) => p.role)),
    managers: sorted(active.flatMap((p) => (p.managerName ? [p.managerName] : []))),
    countries: sorted(calendars.filter((c) => usedCalendars.has(c.id)).map((c) => c.code)),
  };
}

/**
 * Splits workspace roles into primary (always shown) and secondary (collapsed behind
 * "+ Show N other roles" unless expanded). Primary roles are those with a configured
 * roleCapacityRule floor, those implicated by an engine role_floor_breach finding in range,
 * or the role currently selected in the toolbar filter (work-planner:VISUAL-REFRESH-D2).
 */
export function partitionRoles(
  roles: readonly string[],
  floorRoles: ReadonlySet<string>,
  findings: readonly Finding[],
  selectedRole: string | null,
): { primary: string[]; secondary: string[] } {
  const breached = new Set<string>();
  for (const f of findings) {
    if (f.rule === 'role_floor_breach') breached.add(f.details.role);
  }
  const sortRole = (a: string, b: string) =>
    Number(floorRoles.has(b)) - Number(floorRoles.has(a)) || a.localeCompare(b);

  const unique = [...new Set(roles)].sort(sortRole);
  const primary: string[] = [];
  const secondary: string[] = [];
  for (const role of unique) {
    if (floorRoles.has(role) || breached.has(role) || role === selectedRole) {
      primary.push(role);
    } else {
      secondary.push(role);
    }
  }
  return { primary, secondary };
}

export interface TeamPeopleGroup {
  /** Stable non-UUID key (team name or '__cross_team__') so collapse state survives sandbox forks (ADR-002). */
  key: string;
  team: Team | null;
  people: Person[];
}

export const CROSS_TEAM_KEY = '__cross_team__';

/**
 * Groups already-ordered people under their primary team in display order, placing people
 * without a known team at the end under Cross-team.
 */
export function groupPeopleByTeam(
  people: readonly Person[],
  teams: readonly Team[],
): TeamPeopleGroup[] {
  const teamsById = new Map(teams.map((tm) => [tm.id, tm]));
  const byKey = new Map<string, TeamPeopleGroup>();
  const crossTeam: Person[] = [];

  for (const person of people) {
    const primaryId = primaryTeamId(person);
    const team = primaryId ? (teamsById.get(primaryId) ?? null) : null;
    if (!team) {
      crossTeam.push(person);
      continue;
    }
    const existing = byKey.get(team.name);
    if (existing) {
      existing.people.push(person);
    } else {
      byKey.set(team.name, { key: team.name, team, people: [person] });
    }
  }

  const groups = [...byKey.values()];
  if (crossTeam.length > 0) {
    groups.push({ key: CROSS_TEAM_KEY, team: null, people: crossTeam });
  }
  return groups;
}

export interface AbsenceRun {
  startCol: number;
  span: number;
  status: AbsenceStatus;
  clippedStart: boolean;
  clippedEnd: boolean;
}

/**
 * Coalesces consecutive days sharing the same dominant AbsenceStatus into continuous horizontal
 * bar spans, marking clippedStart/clippedEnd when the same status continues just outside the view.
 */
export function coalesceAbsenceRuns(
  days: readonly string[],
  statusAt: (date: string) => AbsenceStatus | null,
  edges?: { beforeFirst?: AbsenceStatus | null; afterLast?: AbsenceStatus | null },
): AbsenceRun[] {
  const runs: AbsenceRun[] = [];
  let i = 0;
  while (i < days.length) {
    const status = statusAt(days[i]!);
    if (!status) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < days.length && statusAt(days[j]!) === status) {
      j += 1;
    }
    runs.push({
      startCol: i,
      span: j - i,
      status,
      clippedStart: i === 0 && edges?.beforeFirst === status,
      clippedEnd: j === days.length && edges?.afterLast === status,
    });
    i = j;
  }
  return runs;
}
