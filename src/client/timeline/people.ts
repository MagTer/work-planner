import type { CapacityIndex, Finding, HolidayCalendar, Person, Team } from '../../shared/index.js';
import type { PeopleFilter } from './view.js';

// Which people rows the timeline shows, and in what order. Nothing here judges whether a plan is
// wrong: "collisions only" selects the people the engine's own findings point at.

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
