// Person, team and role availability per day — the computation that replaces the `Overview`
// COUNTIFS rows of `Team Planning.xlsx` (work-planner:WORK-PLANNER-R3, work-planner:WORK-PLANNER-R4,
// formulas in §4.3 of docs/planning/archive/2026-12-01-work-planner-design.md).
//
// Each Excel defect this module exists to remove (§1 of the plan), and how:
// - F2: there is no column ceiling; any date is computed from the records, never looked up.
// - F4.1: absence statuses are weighted separately — confirmed / parental / other = 1.0,
//   half_day = 0.5 confirmed, preliminary = 1.0 *preliminary*. Two numbers come out, the
//   confirmed availability and the worst case "if every preliminary absence happens".
// - F4.2: a team's availability is computed on its own (the active Deploy Lead Team), not only
//   as a global role total.
// - F4.3: people count into a team by membership weight (0.5 / 0.5 for a split person), and
//   people with no team still count in their role's global total.
// - F5: a person's own country calendar marks them unavailable on its public holidays and
//   company bridge days, with no vacation entry typed in.

import type {
  Absence,
  AbsenceStatus,
  HolidayEntry,
  HolidayKind,
  Person,
  Team,
  WorkspaceSnapshot,
} from '../types.js';
import { eachDay, inRange, isWeekend, isoWeekLabel, isoWeekStart } from './dates.js';

export type EngineWorkspace = Omit<WorkspaceSnapshot, 'session'>;

export interface EngineOptions {
  /**
   * Calendar whose public holidays and bridge days close the shared operation (the global
   * Operations band, work-planner:WORK-PLANNER-R3: "Swedish red days render in the global
   * Operations band"). Role floors are not judged on those days, and a deploy on one collides.
   */
  operationsCalendarCode: string;
  /** Role whose members count as developers for a team's deploy capacity (`minDevsOnDeploy`). */
  developerRole: string;
}

/**
 * Timezone that decides what "today" is, for a findings request that does not say and for the
 * client's *Jump to today*: the operation the workbook planned runs on Swedish time (its
 * Operations band is the Swedish calendar).
 */
export const OPERATIONS_TIME_ZONE = 'Europe/Stockholm';

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  operationsCalendarCode: 'SE',
  developerRole: 'Developer',
};

/** Holiday kinds that make a person unavailable. `school_break` is informational only (R3.3). */
const UNAVAILABLE_HOLIDAY_KINDS: ReadonlySet<HolidayKind> = new Set([
  'public_holiday',
  'company_bridge',
]);

const CONFIRMED_WEIGHT: Record<AbsenceStatus, number> = {
  confirmed: 1,
  parental_leave: 1,
  other_leave: 1,
  half_day: 0.5,
  preliminary: 0,
};

const PRELIMINARY_WEIGHT: Record<AbsenceStatus, number> = {
  confirmed: 0,
  parental_leave: 0,
  other_leave: 0,
  half_day: 0,
  preliminary: 1,
};

export type UnavailabilityReason =
  | {
      kind: 'holiday';
      holidayKind: HolidayKind;
      name: string;
      calendarCode: string;
    }
  | { kind: 'absence'; absenceId: string; status: AbsenceStatus };

export interface PersonDay {
  personId: string;
  date: string;
  /** Share of the day the person is certainly away, 0..1. */
  confirmed: number;
  /** Share of the day the person may be away (preliminary absences), 0..1. */
  preliminary: number;
  reasons: UnavailabilityReason[];
}

export interface Availability {
  /** Headcount (role) or summed membership weight (team). */
  total: number;
  /** Available with only confirmed absences applied. */
  confirmed: number;
  /** Available if every preliminary absence also happens. Never above `confirmed`. */
  worstCase: number;
}

export interface TeamDayCapacity {
  teamId: string;
  all: Availability;
  developers: Availability;
}

export interface RoleDayCapacity extends Availability {
  role: string;
}

export interface OperationsDay {
  date: string;
  isWeekend: boolean;
  /** Entries of the operations calendar on this date, every kind (school breaks included). */
  holidays: Array<Pick<HolidayEntry, 'id' | 'name' | 'kind'>>;
  /** Weekday that is not a public holiday or bridge day in the operations calendar. */
  isOperationalWorkday: boolean;
}

/**
 * The absence reason that decides a person-day, by the same weights `personDay` applies: the
 * largest confirmed share, then the largest preliminary share, then the earlier record in
 * `reasons`. For display — an absence grid that drew the first overlapping record would show a
 * status the capacity numbers do not count (PR #8 review).
 */
export function dominantAbsence(
  reasons: readonly UnavailabilityReason[],
): Extract<UnavailabilityReason, { kind: 'absence' }> | undefined {
  let best: Extract<UnavailabilityReason, { kind: 'absence' }> | undefined;
  for (const r of reasons) {
    if (r.kind !== 'absence') continue;
    if (
      !best ||
      CONFIRMED_WEIGHT[r.status] > CONFIRMED_WEIGHT[best.status] ||
      (CONFIRMED_WEIGHT[r.status] === CONFIRMED_WEIGHT[best.status] &&
        PRELIMINARY_WEIGHT[r.status] > PRELIMINARY_WEIGHT[best.status])
    ) {
      best = r;
    }
  }
  return best;
}

/** Rounds away float noise from summed weights (0.1 + 0.2) without hiding real fractions. */
export function roundCapacity(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** `a < b` with tolerance for summed-weight float noise. */
export function lessThan(a: number, b: number): boolean {
  return a < b - 1e-9;
}

/**
 * Pre-indexed workspace for repeated day lookups. Built once per request; every method is a
 * pure function of the workspace it was built from.
 */
export class CapacityIndex {
  readonly options: EngineOptions;
  readonly activePeople: Person[];
  readonly peopleById: Map<string, Person>;
  readonly teamsById: Map<string, Team>;
  private readonly calendarCodeById = new Map<string, string>();
  private readonly entriesByCalendar = new Map<string, HolidayEntry[]>();
  private readonly absencesByPerson = new Map<string, Absence[]>();
  private readonly operationsCalendarId: string | null;
  private readonly personDayCache = new Map<string, PersonDay>();

  constructor(
    readonly workspace: EngineWorkspace,
    options: Partial<EngineOptions> = {},
  ) {
    this.options = { ...DEFAULT_ENGINE_OPTIONS, ...options };
    this.activePeople = workspace.people.filter((p) => p.active);
    this.peopleById = new Map(workspace.people.map((p) => [p.id, p]));
    this.teamsById = new Map(workspace.teams.map((t) => [t.id, t]));

    let opsId: string | null = null;
    for (const cal of workspace.calendars) {
      this.calendarCodeById.set(cal.id, cal.code);
      this.entriesByCalendar.set(cal.id, cal.entries);
      if (cal.code === this.options.operationsCalendarCode) opsId = cal.id;
    }
    this.operationsCalendarId = opsId;

    for (const a of workspace.absences) {
      const list = this.absencesByPerson.get(a.personId) ?? [];
      list.push(a);
      this.absencesByPerson.set(a.personId, list);
    }
  }

  /** Whether the configured operations calendar exists in this workspace. */
  hasOperationsCalendar(): boolean {
    return this.operationsCalendarId !== null;
  }

  personDay(personId: string, date: string): PersonDay {
    const key = `${personId}|${date}`;
    const cached = this.personDayCache.get(key);
    if (cached) return cached;

    const person = this.peopleById.get(personId);
    const reasons: UnavailabilityReason[] = [];
    let confirmed = 0;
    let preliminary = 0;

    if (person) {
      const calendarCode = this.calendarCodeById.get(person.calendarId) ?? '';
      for (const e of this.entriesByCalendar.get(person.calendarId) ?? []) {
        if (!UNAVAILABLE_HOLIDAY_KINDS.has(e.kind)) continue;
        if (!inRange(date, e.startDate, e.endDate)) continue;
        confirmed = 1;
        reasons.push({ kind: 'holiday', holidayKind: e.kind, name: e.name, calendarCode });
      }
      for (const a of this.absencesByPerson.get(personId) ?? []) {
        if (!inRange(date, a.startDate, a.endDate)) continue;
        // Overlapping records do not add up past a whole day: the largest share wins.
        confirmed = Math.max(confirmed, CONFIRMED_WEIGHT[a.status]);
        preliminary = Math.max(preliminary, PRELIMINARY_WEIGHT[a.status]);
        reasons.push({ kind: 'absence', absenceId: a.id, status: a.status });
      }
    }

    const result: PersonDay = { personId, date, confirmed, preliminary, reasons };
    this.personDayCache.set(key, result);
    return result;
  }

  /** Confirmed and worst-case availability of one person on one day, each 0..1. */
  personAvailability(personId: string, date: string): { confirmed: number; worstCase: number } {
    const d = this.personDay(personId, date);
    return {
      confirmed: 1 - d.confirmed,
      worstCase: 1 - Math.max(d.confirmed, d.preliminary),
    };
  }

  operationsDay(date: string): OperationsDay {
    const weekend = isWeekend(date);
    const entries = this.operationsCalendarId
      ? (this.entriesByCalendar.get(this.operationsCalendarId) ?? [])
      : [];
    const holidays = entries
      .filter((e) => inRange(date, e.startDate, e.endDate))
      .map((e) => ({ id: e.id, name: e.name, kind: e.kind }));
    const closed = holidays.some((h) => UNAVAILABLE_HOLIDAY_KINDS.has(h.kind));
    return { date, isWeekend: weekend, holidays, isOperationalWorkday: !weekend && !closed };
  }

  teamDay(teamId: string, date: string): TeamDayCapacity {
    const all = { total: 0, confirmed: 0, worstCase: 0 };
    const developers = { total: 0, confirmed: 0, worstCase: 0 };
    for (const p of this.activePeople) {
      const membership = p.teams.find((t) => t.teamId === teamId);
      if (!membership) continue;
      const w = membership.weight;
      const av = this.personAvailability(p.id, date);
      const targets = p.role === this.options.developerRole ? [all, developers] : [all];
      for (const t of targets) {
        t.total += w;
        t.confirmed += w * av.confirmed;
        t.worstCase += w * av.worstCase;
      }
    }
    return { teamId, all: roundAvailability(all), developers: roundAvailability(developers) };
  }

  roleDay(role: string, date: string): RoleDayCapacity {
    const acc = { total: 0, confirmed: 0, worstCase: 0 };
    for (const p of this.activePeople) {
      if (p.role !== role) continue;
      const av = this.personAvailability(p.id, date);
      acc.total += 1;
      acc.confirmed += av.confirmed;
      acc.worstCase += av.worstCase;
    }
    return { role, ...roundAvailability(acc) };
  }

  /** Every role held by an active person, plus every role a capacity rule names. Sorted. */
  roles(): string[] {
    const set = new Set<string>(this.activePeople.map((p) => p.role));
    for (const r of this.workspace.roleCapacityRules) set.add(r.role);
    return [...set].sort();
  }
}

function roundAvailability(a: Availability): Availability {
  return {
    total: roundCapacity(a.total),
    confirmed: roundCapacity(a.confirmed),
    worstCase: roundCapacity(a.worstCase),
  };
}

export interface DailyCapacity {
  date: string;
  operations: OperationsDay;
  roles: RoleDayCapacity[];
  teams: TeamDayCapacity[];
}

export function computeDailyCapacity(
  index: CapacityIndex,
  from: string,
  to: string,
): DailyCapacity[] {
  const roles = index.roles();
  const teams = [...index.workspace.teams].sort(
    (a, b) =>
      (a.rotationOrder ?? Number.MAX_SAFE_INTEGER) - (b.rotationOrder ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name),
  );
  return eachDay(from, to).map((date) => ({
    date,
    operations: index.operationsDay(date),
    roles: roles.map((r) => index.roleDay(r, date)),
    teams: teams.map((t) => index.teamDay(t.id, date)),
  }));
}

export interface WeeklyAvailability extends Availability {
  /** Lowest confirmed availability on any operational workday of the week — the bottleneck. */
  minConfirmed: number;
  /** Lowest worst-case availability on any operational workday of the week. */
  minWorstCase: number;
}

export interface WeeklyCapacity {
  week: string;
  weekStart: string;
  /** Operational workdays of this week inside the requested range. */
  workdays: string[];
  roles: Array<WeeklyAvailability & { role: string }>;
  teams: Array<{ teamId: string; all: WeeklyAvailability; developers: WeeklyAvailability }>;
}

/**
 * Weekly roll-up over operational workdays only: a weekend or a red day is not a capacity
 * dip. `confirmed`/`worstCase` are means over those days; `min*` is the worst single day.
 * A week with no operational workday in range carries empty role and team lists rather than
 * zeros, so "nobody available" is never reported for a week nobody was expected to work.
 */
export function aggregateWeekly(days: DailyCapacity[]): WeeklyCapacity[] {
  const byWeek = new Map<string, DailyCapacity[]>();
  for (const d of days) {
    const key = isoWeekStart(d.date);
    const list = byWeek.get(key) ?? [];
    list.push(d);
    byWeek.set(key, list);
  }

  const out: WeeklyCapacity[] = [];
  for (const [weekStart, weekDays] of byWeek) {
    const work = weekDays.filter((d) => d.operations.isOperationalWorkday);
    const first = work[0];
    out.push({
      week: isoWeekLabel(weekStart),
      weekStart,
      workdays: work.map((d) => d.date),
      roles: first
        ? first.roles.map((r, i) => ({
            role: r.role,
            ...rollUp(work.map((d) => d.roles[i]!)),
          }))
        : [],
      teams: first
        ? first.teams.map((t, i) => ({
            teamId: t.teamId,
            all: rollUp(work.map((d) => d.teams[i]!.all)),
            developers: rollUp(work.map((d) => d.teams[i]!.developers)),
          }))
        : [],
    });
  }
  return out;
}

function rollUp(values: Availability[]): WeeklyAvailability {
  const n = values.length;
  const sum = (f: (a: Availability) => number) => values.reduce((s, v) => s + f(v), 0);
  return {
    total: roundCapacity(Math.max(...values.map((v) => v.total))),
    confirmed: roundCapacity(sum((v) => v.confirmed) / n),
    worstCase: roundCapacity(sum((v) => v.worstCase) / n),
    minConfirmed: roundCapacity(Math.min(...values.map((v) => v.confirmed))),
    minWorstCase: roundCapacity(Math.min(...values.map((v) => v.worstCase))),
  };
}
