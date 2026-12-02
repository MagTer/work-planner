// `Team Planning.xlsx` → typed workspace records (work-planner:WORK-PLANNER-R6.1).
//
// The layout was read from the real workbook on 2026-11-30 (8 sheets; findings F1–F6 in
// docs/planning/archive/2026-12-01-work-planner-design.md). Columns are located by their header text where the
// sheet has headers, so an inserted column does not shift the import. Choices the workbook does
// not settle are listed as interpretations in §7 of the plan.
//
// Pure: no database, no clock. The anonymizer runs here, before any record leaves this module.

import { createNameAnonymizer, type NameAnonymizer } from '../../shared/anonymize.js';
import type { ImportReport, ImportWarning } from '../../shared/importReport.js';
import { addDays, isWeekend } from '../../shared/engine/dates.js';
import type {
  AbsenceStatus,
  DeployStatus,
  HolidayKind,
  PlanningStream,
  ProcessArea,
} from '../../shared/types.js';
import { columnLetters, getCell, rowEntries, rowNumbers, serialToIsoDate, type CellValue, type Sheet, type Workbook } from './workbook.js';

export const SHEETS = {
  deploy: 'Deploy Schedule',
  vacations: 'Vacations',
  demo: 'Demo Schedule',
  events: 'Impacting Events',
  holidays: 'Public Holidays',
  hr: 'HR Schedule',
  target: 'Target Content',
} as const;

/** The workbook has no country column; its `Public Holidays` sheet is the Swedish calendar. */
export const OPERATIONS_CALENDAR = { code: 'SE', name: 'Sweden (SE)' } as const;
export const DEFAULT_MIN_DEVS_ON_DEPLOY = 1;

/**
 * Most people and teams one import may create. MEASURED 2026-11-30: the real workbook has 54
 * people and 12 teams. Without a cap, a single cell "Team1/…/Team100000" kept the request thread
 * busy for over 300 s (fifth PR #7 review; the reproducing test was killed at its timeout).
 * Every lookup below is a Set or Map, so cost is linear up to the caps.
 */
export const IMPORT_LIMITS = {
  maxPeople: 2000,
  maxTeams: 500,
  maxRoles: 200,
  maxMemberships: 25_000,
  maxAbsences: 20_000,
  maxHolidayEntries: 5_000,
  maxDeploySlots: 2_000,
  maxPlanningItems: 10_000,
} as const;

const TEAM_COLORS = [
  '#2563eb', '#0891b2', '#7c3aed', '#db2777', '#ea580c', '#059669', '#475569', '#0d9488',
  '#d97706', '#65a30d', '#e11d48', '#4f46e5', '#0284c7', '#9333ea', '#ca8a04', '#16a34a',
];

export interface ImportPlan {
  calendars: Array<{
    code: string;
    name: string;
    entries: Array<{ startDate: string; endDate: string; name: string; kind: HolidayKind }>;
  }>;
  teams: Array<{
    name: string;
    shortCode: string;
    color: string;
    participatesInDeployRotation: boolean;
    rotationOrder: number | null;
    minDevsOnDeploy: number;
  }>;
  people: Array<{
    displayName: string;
    role: string;
    managerName: string | null;
    calendarCode: string;
    teams: Array<{ name: string; weight: number }>;
  }>;
  absences: Array<{
    personName: string;
    startDate: string;
    endDate: string;
    status: AbsenceStatus;
    note: string | null;
  }>;
  deploySlots: Array<{
    deployDate: string;
    status: DeployStatus;
    leadTeamName: string | null;
    leadPersonName: string | null;
    comment: string | null;
  }>;
  planningItems: Array<{
    stream: PlanningStream;
    processArea: ProcessArea | null;
    title: string;
    startDate: string;
    endDate: string;
    reminderDate: string | null;
    deadlineDate: string | null;
    isTentative: boolean;
    ownerRole: string | null;
    recurrenceRule: string | null;
    notes: string | null;
  }>;
  report: ImportReport;
}

export interface ImportOptions {
  anonymize: boolean;
  /** Year for month-only Target Content periods. Default: first 1 January in the Vacations dates. */
  targetYear?: number;
}

export class ImportError extends Error {
  constructor(
    readonly code:
      | 'vacations_missing'
      | 'vacations_header_not_found'
      | 'no_target_year'
      | 'too_many_people'
      | 'too_many_teams'
      | 'too_many_roles'
      | 'too_many_memberships'
      | 'too_many_absences'
      | 'too_many_holiday_entries'
      | 'too_many_deploy_slots'
      | 'too_many_planning_items',
    message: string,
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

// --- cell helpers ---

function str(v: CellValue | undefined): string | null {
  if (!v) return null;
  if (v.kind === 'string') {
    const t = v.value.replace(/\s+/g, ' ').trim();
    return t === '' ? null : t;
  }
  if (v.kind === 'number') return String(v.value);
  return null;
}

function dateOf(v: CellValue | undefined, date1904: boolean): string | null {
  if (!v) return null;
  if (v.kind === 'number') return serialToIsoDate(v.value, date1904);
  if (v.kind === 'string' && isRealIsoDate(v.value.trim())) return v.value.trim();
  return null;
}

/** `YYYY-MM-DD` naming a day that exists (2025-02-30 and 2025-13-45 do not). */
function isRealIsoDate(t: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return false;
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
}

function findSheet(wb: Workbook, name: string): Sheet | undefined {
  const want = name.toLowerCase();
  for (const [n, s] of wb.sheets) if (n.trim().toLowerCase() === want) return s;
  return undefined;
}

/** Column index of the first header cell in `row` whose text starts with one of `labels`. */
function headerColumn(sheet: Sheet, row: number, labels: string[]): number | null {
  for (const [c, v] of rowEntries(sheet, row)) {
    const t = str(v)?.toLowerCase();
    if (t && labels.some((l) => t.startsWith(l))) return c;
  }
  return null;
}

function countIgnored(sheet: Sheet, fromRow: number, readCols: Set<number>): number {
  let n = 0;
  for (const key of sheet.cells.keys()) {
    const [r, c] = key.split(':').map(Number) as [number, number];
    if (r >= fromRow && !readCols.has(c)) n++;
  }
  return n;
}

/**
 * Collapses sorted ISO dates into inclusive runs. Dates one day apart join; with
 * `bridgeWeekends`, a gap made only of Saturdays and Sundays joins too (a Mon–Fri vacation
 * marked on weekdays only is one absence, not two).
 */
export function coalesceDates(dates: string[], bridgeWeekends: boolean): Array<[string, string]> {
  const sorted = [...new Set(dates)].sort();
  const runs: Array<[string, string]> = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last) {
      let next = addDays(last[1], 1);
      if (bridgeWeekends) while (next < d && isWeekend(next)) next = addDays(next, 1);
      if (next === d) {
        last[1] = d;
        continue;
      }
    }
    runs.push([d, d]);
  }
  return runs;
}

// --- vacation tokens (F4.1) ---

export type VacationToken = { status: AbsenceStatus; note: string | null; label: boolean };

/**
 * `x`/`X` confirmed; `(x)`, `(X)`, `x?`, `?` preliminary; `1/2 X` half day; `FL` parental
 * leave. Any other text — a foreign holiday name typed into a person's row (F5) — is kept as
 * `other_leave` with the text as its note, so availability matches what the workbook showed.
 */
export function classifyVacationToken(raw: string): VacationToken {
  const t = raw.replace(/\s+/g, ' ').trim();
  if (/^x$/i.test(t)) return { status: 'confirmed', note: null, label: false };
  if (/^\(\s*x\s*\)$/i.test(t) || /^x\s*\?$/i.test(t) || t === '?') {
    return { status: 'preliminary', note: null, label: false };
  }
  if (/^(1\/2|½)\s*x?$/i.test(t)) return { status: 'half_day', note: null, label: false };
  if (/^fl$/i.test(t)) return { status: 'parental_leave', note: null, label: false };
  return { status: 'other_leave', note: t, label: true };
}

// --- months (Target Content) ---

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, januari: 1,
  feb: 2, february: 2, februari: 2,
  mar: 3, march: 3, mars: 3,
  apr: 4, april: 4,
  may: 5, maj: 5,
  jun: 6, june: 6, juni: 6,
  jul: 7, july: 7, juli: 7,
  aug: 8, august: 8, augusti: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, okt: 10, october: 10, oktober: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

/** "January", "Mars 2nd", "October 1st" → month and optional day. */
export function parseMonthDay(text: string | null): { month: number; day: number | null } | null {
  if (!text) return null;
  const m = /^([a-zåäö]+)\.?\s*(?:(\d{1,2})(?:st|nd|rd|th|:e|:a)?)?$/i.exec(text.trim());
  if (!m) return null;
  const month = MONTHS[m[1]!.toLowerCase()];
  if (!month) return null;
  const day = m[2] ? Number(m[2]) : null;
  if (day !== null && (day < 1 || day > 31)) return null;
  return { month, day };
}

function isoOf(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// --- the import ---

interface Ctx {
  wb: Workbook;
  warnings: ImportWarning[];
}

function warn(ctx: Ctx, w: ImportWarning): void {
  ctx.warnings.push(w);
}

function shortCodeFor(name: string, taken: Set<string>, nextSuffix: Map<string, number>): string {
  const words = name.split(/[\s&/]+/).filter(Boolean);
  let base = (
    words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? 'T').slice(0, 3)
  ).toUpperCase();
  base = base.slice(0, 10) || 'T';
  // A counter per base: probing TEA2, TEA3 … from 2 each time is quadratic in same-base teams.
  let code = base;
  let i = nextSuffix.get(base) ?? 2;
  while (taken.has(code)) code = `${base}${i++}`;
  nextSuffix.set(base, i);
  taken.add(code);
  return code;
}

export function importTeamPlanning(wb: Workbook, options: ImportOptions): ImportPlan {
  const ctx: Ctx = { wb, warnings: [] };
  const sheets: ImportReport['sheets'] = Object.values(SHEETS).map((name) => ({
    name,
    status: findSheet(wb, name) ? 'read' : 'missing',
  }));
  for (const s of sheets) {
    if (s.status === 'missing') warn(ctx, { code: 'sheet_missing', sheet: s.name });
  }

  // ---- Vacations: people, teams, absences ----
  const vac = findSheet(wb, SHEETS.vacations);
  if (!vac) throw new ImportError('vacations_missing', 'The workbook has no Vacations sheet');

  let headerRow = 0;
  for (const r of rowNumbers(vac)) {
    if (r > 50) break;
    const b = str(getCell(vac, r, 2))?.toLowerCase();
    const c = str(getCell(vac, r, 3))?.toLowerCase();
    if (b === 'team' && c === 'role') {
      headerRow = r;
      break;
    }
  }
  if (!headerRow) {
    throw new ImportError('vacations_header_not_found', 'No Team/Role header row in Vacations');
  }

  // The date row is the row above the header with the most date serials from column E on.
  let dateRow = 0;
  let best = 0;
  for (const r of rowNumbers(vac)) {
    if (r >= headerRow) break;
    let n = 0;
    for (const [c, v] of rowEntries(vac, r)) if (c >= 5 && v.kind === 'number') n++;
    if (n > best) {
      best = n;
      dateRow = r;
    }
  }
  const dateByCol = new Map<number, string>();
  if (dateRow) {
    const dateRowCells = rowEntries(vac, dateRow).filter(([c]) => c >= 5);
    for (const [c, v] of dateRowCells) {
      const d = dateOf(v, wb.date1904);
      if (d) dateByCol.set(c, d);
    }
    // Cells per column below the header, counted once over the cells that exist.
    const filledInColumn = new Map<number, number>();
    for (const r of rowNumbers(vac, headerRow + 1)) {
      for (const [c] of rowEntries(vac, r)) filledInColumn.set(c, (filledInColumn.get(c) ?? 0) + 1);
    }
    // The date row is one column per consecutive day. A cell in it that is not a date, between
    // two dates exactly two days apart, can only be the day between them. MEASURED 2026-11-30:
    // the real workbook holds `48` in AO2 (2025-11-28, between 45988 and 45990); without this, two people's cells for
    // that day were dropped with no trace.
    const repaired: string[] = [];
    let unreadable = 0;
    for (const [c] of dateRowCells) {
      if (dateByCol.has(c)) continue;
      const before = dateByCol.get(c - 1);
      const after = dateByCol.get(c + 1);
      if (before && after && addDays(before, 2) === after) {
        dateByCol.set(c, addDays(before, 1));
        repaired.push(`${columnLetters(c)}${dateRow}`);
      } else {
        unreadable += filledInColumn.get(c) ?? 0;
      }
    }
    if (repaired.length) {
      warn(ctx, { code: 'date_cell_inferred', sheet: SHEETS.vacations, count: repaired.length, values: repaired });
    }
    if (unreadable) {
      warn(ctx, { code: 'unparseable_date', sheet: SHEETS.vacations, row: dateRow, count: unreadable });
    }
  }

  interface RawPerson {
    name: string;
    teams: string[];
    role: string;
    manager: string | null;
    row: number;
  }
  const rawPeople: RawPerson[] = [];
  const seenNames = new Set<string>();
  const seenVacTeams = new Set<string>();
  let totalMemberships = 0;
  for (const r of rowNumbers(vac, headerRow + 1)) {
    // Cut to the stored width first, so names equal there are caught as duplicates here
    // instead of merging onto one person at commit.
    const name = str(getCell(vac, r, 1))?.slice(0, 120) ?? null;
    if (!name) continue;
    if (seenNames.has(name)) {
      // Only the first row of a name is read; say so rather than lose the second one's cells.
      warn(ctx, { code: 'duplicate_person', sheet: SHEETS.vacations, row: r });
      continue;
    }
    seenNames.add(name);
    if (seenNames.size > IMPORT_LIMITS.maxPeople) {
      throw new ImportError('too_many_people', `More than ${IMPORT_LIMITS.maxPeople} people`);
    }
    const teamText = str(getCell(vac, r, 2));
    const role = str(getCell(vac, r, 3));
    if (!role) warn(ctx, { code: 'person_without_role', sheet: SHEETS.vacations, row: r });
    // Unique per person: "Alpha / Alpha" is one membership (person_teams is keyed on it).
    const personTeamList: string[] = [];
    if (teamText) {
      const perPersonSeen = new Set<string>();
      for (const rawPart of teamText.split('/')) {
        const t = rawPart.trim();
        if (!t || perPersonSeen.has(t)) continue;
        perPersonSeen.add(t);
        seenVacTeams.add(t);
        if (seenVacTeams.size > IMPORT_LIMITS.maxTeams) {
          throw new ImportError('too_many_teams', `More than ${IMPORT_LIMITS.maxTeams} teams`);
        }
        personTeamList.push(t);
      }
    }
    totalMemberships += personTeamList.length;
    if (totalMemberships > IMPORT_LIMITS.maxMemberships) {
      throw new ImportError(
        'too_many_memberships',
        `More than ${IMPORT_LIMITS.maxMemberships} team memberships`,
      );
    }
    rawPeople.push({
      name,
      teams: personTeamList,
      role: role ?? 'Unknown',
      manager: str(getCell(vac, r, 4))?.slice(0, 120) ?? null,
      row: r,
    });
  }
  const withoutTeam = rawPeople.filter((p) => p.teams.length === 0).length;
  if (withoutTeam) warn(ctx, { code: 'person_without_team', sheet: SHEETS.vacations, count: withoutTeam });

  // ---- Deploy Schedule (read before teams: it fixes the rotation order) ----
  const dep = findSheet(wb, SHEETS.deploy);
  interface RawSlot {
    date: string;
    status: DeployStatus;
    team: string | null;
    person: string | null;
    comment: string | null;
  }
  const rawSlots: RawSlot[] = [];
  const pendingWarnings: Array<(textOut: (t: string) => string) => ImportWarning> = [];
  const rotationOrder: string[] = [];
  const inRotation = new Set<string>();
  if (dep) {
    const cDate = headerColumn(dep, 1, ['date']) ?? 1;
    const cStatus = headerColumn(dep, 1, ['status']) ?? 2;
    const cTeam = headerColumn(dep, 1, ['responsible team']) ?? 3;
    const cPerson = headerColumn(dep, 1, ['responsible person', 'deploy lead']) ?? 4;
    const cComment = headerColumn(dep, 1, ['comment']) ?? 5;
    const seenDates = new Set<string>();
    const unknownStatuses = new Set<string>();
    let unknownStatusRows = 0;
    for (const r of rowNumbers(dep, 2)) {
      const rawDate = getCell(dep, r, cDate);
      if (!rawDate) continue;
      const date = dateOf(rawDate, wb.date1904);
      if (!date) {
        warn(ctx, { code: 'unparseable_date', sheet: SHEETS.deploy, row: r });
        continue;
      }
      const statusText = str(getCell(dep, r, cStatus))?.toLowerCase() ?? '';
      const comment = str(getCell(dep, r, cComment));
      let status: DeployStatus | null = null;
      if (statusText === 'deploy') {
        status = comment && /bugfix only/i.test(comment) ? 'bugfix_only' : 'deploy';
      } else if (statusText === 'no deploy') status = 'no_deploy';
      else if (statusText === 'bugfix only') status = 'bugfix_only';
      else if (statusText === 'freeze') status = 'freeze';
      if (!status) {
        unknownStatuses.add(statusText || '(empty)');
        unknownStatusRows++;
        continue;
      }
      if (seenDates.has(date)) {
        warn(ctx, { code: 'duplicate_deploy_date', sheet: SHEETS.deploy, row: r });
        continue;
      }
      seenDates.add(date);
      const team = str(getCell(dep, r, cTeam));
      if (team && !inRotation.has(team)) {
        inRotation.add(team);
        rotationOrder.push(team);
        if (inRotation.size > IMPORT_LIMITS.maxTeams) {
          throw new ImportError('too_many_teams', `More than ${IMPORT_LIMITS.maxTeams} teams`);
        }
      }
      if (rawSlots.length >= IMPORT_LIMITS.maxDeploySlots) {
        throw new ImportError(
          'too_many_deploy_slots',
          `More than ${IMPORT_LIMITS.maxDeploySlots} deploy slots`,
        );
      }
      // Cut like Vacations names, so a long lead name still matches its person.
      rawSlots.push({ date, status, team, person: str(getCell(dep, r, cPerson))?.slice(0, 120) ?? null, comment });
    }
    if (unknownStatuses.size) {
      // Emitted after the anonymizer exists: a status cell may hold anything, a name included.
      pendingWarnings.push((out) => ({
        code: 'unknown_deploy_status',
        sheet: SHEETS.deploy,
        count: unknownStatusRows,
        values: [...unknownStatuses].map(out).sort(),
      }));
    }
    const ignored = countIgnored(dep, 1, new Set([cDate, cStatus, cTeam, cPerson, cComment]));
    if (ignored) warn(ctx, { code: 'ignored_cells', sheet: SHEETS.deploy, count: ignored });
  }

  // ---- Anonymizer: every person and manager name, in order of first appearance ----
  // Every name from the lead column goes to the anonymizer, people of this workbook or not:
  // an unknown lead is dropped from the slot, but the same name may stand in a comment (sixth
  // PR #7 review). Distinct unknown leads count against the people cap, so the anonymizer's
  // pattern stays bounded by names, not deploy rows.
  const knownPeople = new Set(rawPeople.map((p) => p.name));
  const leadNames = [...new Set(rawSlots.map((s) => s.person).filter((p): p is string => !!p))];
  if (leadNames.filter((n) => !knownPeople.has(n)).length > IMPORT_LIMITS.maxPeople) {
    throw new ImportError('too_many_people', `More than ${IMPORT_LIMITS.maxPeople} unknown deploy leads`);
  }
  const anon: NameAnonymizer | null = options.anonymize
    ? createNameAnonymizer([
        ...rawPeople.flatMap((p) => [p.name, ...(p.manager ? [p.manager] : [])]),
        ...leadNames,
      ])
    : null;
  const nameOut = (n: string) => (anon ? anon.name(n) : n);
  const textOut = (t: string | null) => (t === null ? null : anon ? anon.text(t) : t);
  for (const make of pendingWarnings) warn(ctx, make((t) => textOut(t)!));

  // ---- Teams ----
  const teamNames: string[] = [...rotationOrder];
  const seenTeams = new Set(teamNames);
  for (const p of rawPeople) {
    for (const t of p.teams) {
      if (seenTeams.has(t)) continue;
      seenTeams.add(t);
      teamNames.push(t);
      if (seenTeams.size > IMPORT_LIMITS.maxTeams) {
        throw new ImportError('too_many_teams', `More than ${IMPORT_LIMITS.maxTeams} teams`);
      }
    }
  }
  // Team names are kept as written: they are not secret (operator, 2026-11-30, J10 in §7 of
  // the plan). They are only cut to the column width and kept unique after the cut.
  const teamOutByRaw = new Map<string, string>();
  const usedTeamNames = new Set<string>();
  for (const raw of teamNames) {
    const base = raw.slice(0, 96);
    let out = base;
    for (let i = 2; usedTeamNames.has(out); i++) out = `${base} ${i}`;
    usedTeamNames.add(out);
    teamOutByRaw.set(raw, out);
  }
  const teamOut = (raw: string | null) => (raw === null ? null : teamOutByRaw.get(raw)!);
  const codes = new Set<string>();
  const codeSuffix = new Map<string, number>();
  const teams: ImportPlan['teams'] = teamNames.map((raw, i) => {
    const order = rotationOrder.indexOf(raw);
    const name = teamOut(raw)!;
    return {
      name,
      shortCode: shortCodeFor(name, codes, codeSuffix),
      color: TEAM_COLORS[i % TEAM_COLORS.length]!,
      participatesInDeployRotation: order >= 0,
      rotationOrder: order >= 0 ? order + 1 : null,
      minDevsOnDeploy: DEFAULT_MIN_DEVS_ON_DEPLOY,
    };
  });
  if (rotationOrder.length) {
    warn(ctx, { code: 'min_devs_defaulted', count: rotationOrder.length });
  }

  const seenRoles = new Set<string>();
  const people: ImportPlan['people'] = rawPeople.map((p) => {
    // Roles pass the anonymizer BEFORE any 80-char width cut: a role cell can hold a name
    // ("Assistant to …"), and cutting first would split a name part straddling index 80 and
    // leave the fragment un-anonymized (eighth PR #7 review; PR #18 review, work-planner:ADR-002).
    const outRole = textOut(p.role)!;
    seenRoles.add(outRole.slice(0, 80));
    if (seenRoles.size > IMPORT_LIMITS.maxRoles) {
      throw new ImportError('too_many_roles', `More than ${IMPORT_LIMITS.maxRoles} distinct roles`);
    }
    return {
      displayName: nameOut(p.name),
      role: outRole,
      managerName: p.manager ? nameOut(p.manager) : null,
      calendarCode: OPERATIONS_CALENDAR.code,
      teams: p.teams.map((t) => ({ name: teamOut(t)!, weight: Math.round((1 / p.teams.length) * 1e6) / 1e6 })),
    };
  });
  if (people.length) warn(ctx, { code: 'no_country_column', sheet: SHEETS.vacations, count: people.length });

  // ---- Absences ----
  const absences: ImportPlan['absences'] = [];
  const vacationCells: Record<string, number> = {};
  const labelCounts = new Map<string, number>();
  for (const p of rawPeople) {
    const byKey = new Map<string, { token: VacationToken; dates: string[] }>();
    // Only this person's own cells: O(cells), not O(people × date columns).
    for (const [col, raw] of rowEntries(vac, p.row)) {
      const date = dateByCol.get(col);
      if (!date) continue;
      const text = raw ? (raw.kind === 'string' ? raw.value : str(raw)) : null;
      if (!text || !text.trim()) continue;
      const token = classifyVacationToken(text);
      vacationCells[token.status] = (vacationCells[token.status] ?? 0) + 1;
      if (token.label) labelCounts.set(token.note!, (labelCounts.get(token.note!) ?? 0) + 1);
      const key = `${token.status}|${token.note ?? ''}`;
      const entry = byKey.get(key) ?? { token, dates: [] };
      entry.dates.push(date);
      byKey.set(key, entry);
    }
    for (const { token, dates } of byKey.values()) {
      for (const [startDate, endDate] of coalesceDates(dates, true)) {
        if (absences.length >= IMPORT_LIMITS.maxAbsences) {
          throw new ImportError(
            'too_many_absences',
            `More than ${IMPORT_LIMITS.maxAbsences} absences`,
          );
        }
        absences.push({
          personName: nameOut(p.name),
          startDate,
          endDate,
          status: token.status,
          note: textOut(token.note),
        });
      }
    }
  }
  absences.sort(
    (a, b) => a.personName.localeCompare(b.personName) || a.startDate.localeCompare(b.startDate),
  );
  if (labelCounts.size) {
    warn(ctx, {
      code: 'vacation_label',
      sheet: SHEETS.vacations,
      count: [...labelCounts.values()].reduce((s, n) => s + n, 0),
      values: [...labelCounts.keys()].map((l) => textOut(l)!).sort(),
    });
  }

  // ---- Deploy slots (resolved against people) ----
  const personSet = new Set(rawPeople.map((p) => p.name));
  const deploySlots: ImportPlan['deploySlots'] = rawSlots.map((s) => {
    let lead: string | null = null;
    if (s.person) {
      if (personSet.has(s.person)) lead = nameOut(s.person);
      else warn(ctx, { code: 'lead_person_not_found', sheet: SHEETS.deploy });
    }
    return {
      deployDate: s.date,
      status: s.status,
      leadTeamName: teamOut(s.team),
      leadPersonName: lead,
      comment: textOut(s.comment),
    };
  });

  // ---- Planning items ----
  const planningItems: ImportPlan['planningItems'] = [];
  const item = (
    p: Partial<ImportPlan['planningItems'][number]> &
      Pick<ImportPlan['planningItems'][number], 'stream' | 'title' | 'startDate' | 'endDate'>,
  ) => {
    if (planningItems.length >= IMPORT_LIMITS.maxPlanningItems) {
      throw new ImportError(
        'too_many_planning_items',
        `More than ${IMPORT_LIMITS.maxPlanningItems} planning items`,
      );
    }
    const defaults = {
      processArea: null,
      reminderDate: null,
      deadlineDate: null,
      isTentative: false,
      recurrenceRule: null,
    };
    planningItems.push({
      ...defaults,
      ...p,
      title: textOut(p.title)!.slice(0, 160),
      notes: p.notes ? textOut(p.notes)!.slice(0, 1000) : null,
      ownerRole: p.ownerRole ? textOut(p.ownerRole)!.slice(0, 80) : null,
    });
  };

  const demo = findSheet(wb, SHEETS.demo);
  if (demo) {
    for (const r of rowNumbers(demo, 2)) {
      const d = dateOf(getCell(demo, r, 1), wb.date1904);
      if (!d) {
        if (getCell(demo, r, 1)) warn(ctx, { code: 'unparseable_date', sheet: SHEETS.demo, row: r });
        continue;
      }
      item({ stream: 'demo', processArea: 'WEB', title: str(getCell(demo, r, 2)) ?? 'Demo', startDate: d, endDate: d });
    }
    const ignored = countIgnored(demo, 1, new Set([1, 2]));
    if (ignored) warn(ctx, { code: 'ignored_cells', sheet: SHEETS.demo, count: ignored });
  }

  // Impacting Events: one row per day in the workbook (F3); coalesced into spans per title.
  const ev = findSheet(wb, SHEETS.events);
  if (ev) {
    const groups = new Map<string, { dates: string[]; tentative: boolean; freeze: boolean; notes: Set<string> }>();
    for (const r of rowNumbers(ev, 2)) {
      const title = str(getCell(ev, r, 2));
      const rawDate = getCell(ev, r, 1);
      if (!title || !rawDate) continue;
      const d = dateOf(rawDate, wb.date1904);
      if (!d) {
        warn(ctx, { code: 'unparseable_date', sheet: SHEETS.events, row: r });
        continue;
      }
      const note = str(getCell(ev, r, 3));
      let g = groups.get(title);
      if (!g) {
        if (groups.size >= IMPORT_LIMITS.maxPlanningItems) {
          throw new ImportError(
            'too_many_planning_items',
            `More than ${IMPORT_LIMITS.maxPlanningItems} planning items`,
          );
        }
        g = { dates: [], tentative: false, freeze: false, notes: new Set() };
      }
      g.dates.push(d);
      if (/\(preliminary\)/i.test(title) || (note && /to be confirmed|tbc|preliminary/i.test(note))) {
        g.tentative = true;
      }
      if (note && /freeze window/i.test(note)) g.freeze = true;
      if (note) g.notes.add(note);
      groups.set(title, g);
    }
    for (const [title, g] of groups) {
      // Freeze windows exported by this app keep their weekends; workbook events are weekday rows.
      for (const [startDate, endDate] of coalesceDates(g.dates, !g.freeze)) {
        let stream: PlanningStream = 'impacting_event';
        let processArea: ProcessArea = 'WEB';
        let deadlineDate: string | null = null;
        if (g.freeze) {
          stream = 'freeze_window';
          processArea = 'HOLIDAY';
        } else if (/release/i.test(title)) {
          stream = 'release';
          processArea = 'EXTERNAL';
        } else if (/deployschema|deploy schedule/i.test(title)) {
          // "Deployschema for summer / Christmas Holidays": a decision deadline (F1.3).
          stream = 'hr';
          deadlineDate = endDate;
        }
        const notes = [...g.notes].filter((n) => !/^(to be confirmed|tbc|freeze window)$/i.test(n));
        item({
          stream,
          processArea,
          title,
          startDate,
          endDate,
          deadlineDate,
          isTentative: g.tentative,
          notes: notes.length ? notes.join('; ') : null,
        });
      }
    }
    const ignored = countIgnored(ev, 1, new Set([1, 2, 3]));
    if (ignored) warn(ctx, { code: 'ignored_cells', sheet: SHEETS.events, count: ignored });
  }

  const hr = findSheet(wb, SHEETS.hr);
  if (hr) {
    for (const r of rowNumbers(hr, 2)) {
      const title = str(getCell(hr, r, 2));
      const rawDate = getCell(hr, r, 1);
      if (!title || !rawDate) continue;
      const d = dateOf(rawDate, wb.date1904);
      if (!d) {
        warn(ctx, { code: 'unparseable_date', sheet: SHEETS.hr, row: r });
        continue;
      }
      // The sheet's column header is "Deadline": each row is a deadline on its date.
      item({ stream: 'hr', processArea: 'HR', title, startDate: d, endDate: d, deadlineDate: d });
    }
    const ignored = countIgnored(hr, 1, new Set([1, 2]));
    if (ignored) warn(ctx, { code: 'ignored_cells', sheet: SHEETS.hr, count: ignored });
  }

  // ---- Public Holidays (the operations calendar) ----
  const holidayEntries: ImportPlan['calendars'][number]['entries'] = [];
  const hol = findSheet(wb, SHEETS.holidays);
  if (hol) {
    const byName = new Map<string, string[]>();
    for (const r of rowNumbers(hol, 2)) {
      const name = str(getCell(hol, r, 2));
      const rawDate = getCell(hol, r, 1);
      if (!name || !rawDate) continue;
      const d = dateOf(rawDate, wb.date1904);
      if (!d) {
        warn(ctx, { code: 'unparseable_date', sheet: SHEETS.holidays, row: r });
        continue;
      }
      // push, not [...list, d]: copying per row was quadratic (ninth PR #7 review, 58 s measured
      // for 150,000 rows of one name).
      let list = byName.get(name);
      if (!list) {
        if (byName.size >= IMPORT_LIMITS.maxHolidayEntries) {
          throw new ImportError(
            'too_many_holiday_entries',
            `More than ${IMPORT_LIMITS.maxHolidayEntries} holiday entries`,
          );
        }
        byName.set(name, (list = []));
      }
      list.push(d);
    }
    for (const [name, dates] of byName) {
      const kind: HolidayKind = /break|lov\b/i.test(name) ? 'school_break' : 'public_holiday';
      for (const [startDate, endDate] of coalesceDates(dates, false)) {
        if (holidayEntries.length >= IMPORT_LIMITS.maxHolidayEntries) {
          throw new ImportError(
            'too_many_holiday_entries',
            `More than ${IMPORT_LIMITS.maxHolidayEntries} holiday entries`,
          );
        }
        holidayEntries.push({ startDate, endDate, name: textOut(name)!, kind });
      }
    }
    holidayEntries.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name));
    const ignored = countIgnored(hol, 1, new Set([1, 2]));
    if (ignored) warn(ctx, { code: 'ignored_cells', sheet: SHEETS.holidays, count: ignored });
  }

  // ---- Target Content (month periods in targetYear) ----
  const allDates = [...dateByCol.values()].sort();
  const targetYear =
    options.targetYear ??
    (() => {
      const jan1 = allDates.find((d) => d.endsWith('-01-01'));
      if (jan1) return Number(jan1.slice(0, 4));
      if (allDates[0]) return Number(allDates[0].slice(0, 4));
      return null;
    })();

  const tc = findSheet(wb, SHEETS.target);
  if (tc) {
    const col = (labels: string[], fallback: number) => headerColumn(tc, 1, labels) ?? fallback;
    const cProcess = col(['process'], 1);
    const cArea = col(['area'], 2);
    const cCategory = col(['overview category'], 3);
    const cActivity = col(['activity'], 4);
    const cStart = col(['start'], 5);
    const cEnd = col(['end'], 6);
    const cPeriod = col(['friendly period'], 7);
    const cNote = col(['deviation'], 8);
    const cOwner = col(['owner'], 9);
    const cComment = col(['comment'], 10);
    for (const r of rowNumbers(tc, 2)) {
      const title = str(getCell(tc, r, cActivity));
      if (!title) continue;
      const category = str(getCell(tc, r, cCategory)) ?? '';
      // Rows whose category another sheet holds with real dates (deploy slots, Impacting
      // Events, Demo Schedule) would double every collision those dates cause. MEASURED on the
      // real workbook 2026-11-30: CoroPak and Skills days appeared twice before this.
      if (/^(deploy|responsible team|deploy lead|impacting events|demo schedule)$/i.test(category)) {
        warn(ctx, { code: 'target_content_represented_elsewhere', sheet: SHEETS.target, row: r });
        continue;
      }
      const start = parseMonthDay(str(getCell(tc, r, cStart)));
      const end = parseMonthDay(str(getCell(tc, r, cEnd))) ?? start;
      const first = start ?? end;
      if (!first || !end) {
        warn(ctx, { code: 'target_content_without_period', sheet: SHEETS.target, row: r });
        continue;
      }
      // Only a row that needs a year can fail for want of one: an empty workspace's export,
      // with no dates and no Target Content rows, re-imports.
      if (targetYear === null) {
        throw new ImportError('no_target_year', 'No dates in Vacations to place Target Content in');
      }
      const startDate = isoOf(targetYear, first.month, first.day ?? 1);
      const wraps = end.month < first.month || (end.month === first.month && (end.day ?? 31) < (first.day ?? 1));
      const endYear = wraps ? targetYear + 1 : targetYear;
      const endDate = isoOf(endYear, end.month, end.day ?? lastDayOfMonth(endYear, end.month));
      if (!isRealIsoDate(startDate) || !isRealIsoDate(endDate)) {
        warn(ctx, { code: 'unparseable_date', sheet: SHEETS.target, row: r });
        continue;
      }

      const process = (str(getCell(tc, r, cProcess)) ?? '').toUpperCase();
      const area = str(getCell(tc, r, cArea)) ?? '';
      const processArea: ProcessArea | null =
        process === 'HR' ? 'HR'
        : process === 'WEB' ? 'WEB'
        : process.startsWith('EXTERNAL') ? 'EXTERNAL'
        : process.replace(/\s/g, '') === 'PUBLICHOLIDAYS' ? 'HOLIDAY'
        : null;
      let stream: PlanningStream = 'impacting_event';
      if (/release/i.test(title) || /release/i.test(area)) stream = 'release';
      else if (/^event$/i.test(area)) stream = 'impacting_event';
      else if (/ceremon/i.test(area)) stream = 'ceremony';
      else if (processArea === 'HR' || /people management|vacation planning/i.test(area)) stream = 'hr';

      const rule = [str(getCell(tc, r, cPeriod)), str(getCell(tc, r, cComment))]
        .filter((x): x is string => !!x)
        .join(' · ');
      item({
        stream,
        processArea,
        title,
        startDate,
        endDate,
        ownerRole: str(getCell(tc, r, cOwner)),
        recurrenceRule: rule ? textOut(rule)!.slice(0, 160) : null,
        notes: str(getCell(tc, r, cNote)),
      });
    }
  }

  planningItems.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title));
  warn(ctx, { code: 'no_role_floors' });

  const byStream: Record<string, number> = {};
  for (const it of planningItems) byStream[it.stream] = (byStream[it.stream] ?? 0) + 1;

  return {
    calendars: [{ ...OPERATIONS_CALENDAR, entries: holidayEntries }],
    teams,
    people,
    absences,
    deploySlots,
    planningItems,
    report: {
      anonymized: options.anonymize,
      namesReplaced: anon?.replacements ?? 0,
      targetYear,
      sheets,
      counts: {
        people: people.length,
        teams: teams.length,
        rotationTeams: rotationOrder.length,
        holidayEntries: holidayEntries.length,
        absences: absences.length,
        deploySlots: deploySlots.length,
        planningItems: byStream,
      },
      vacationCells,
      warnings: ctx.warnings,
    },
  };
}
