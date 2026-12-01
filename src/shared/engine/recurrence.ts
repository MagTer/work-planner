// Deterministic annual recurrence rule parser and year bootstrap planner
// (work-planner:WORK-PLANNER-R5, work-planner:WORK-PLANNER-U6).
//
// Supported rule grammar (case-insensitive, trimmed):
// - `ANNUAL:Q1`..`ANNUAL:Q4`
// - `ANNUAL:<MON>` or `ANNUAL:<MON>-<MON>` (JAN..DEC or 01..12; wrap like DEC-JAN spans into year+1)
// - `FIRST_WEEKDAY:<MM>` (01..12 or JAN..DEC)
// - `MONTHLY:(FIRST|SECOND|THIRD|FOURTH|LAST)_(MON|TUE|WED|THU|FRI|SAT|SUN)`
// - `BIWEEKLY:(MON|TUE|WED|THU|FRI|SAT|SUN)`
// - `WEEKLY:(MON|TUE|WED|THU|FRI|SAT|SUN)`
//
// Unrecognized rules are never guessed or dropped silently: they are returned in
// `unrecognizedRules` so the caller can show them.

import type {
  BootstrapYearRequest,
  CreateDeploySlotInput,
  CreatePlanningItemInput,
  PlanningItem,
} from '../types.js';
import { CapacityIndex, type EngineWorkspace } from './availability.js';
import { addDays, dayOfWeek, daysBetween, isoWeekStart } from './dates.js';
import { DEFAULT_DEPLOYS_PER_TEAM, rotationTeams } from './rotation.js';

export const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_MAP: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const DOW_MAP: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

const ORDINAL_MAP: Record<string, 1 | 2 | 3 | 4 | -1> = {
  FIRST: 1,
  SECOND: 2,
  THIRD: 3,
  FOURTH: 4,
  LAST: -1,
};

export type ParsedRecurrenceRule =
  | { kind: 'annual_range'; startMonth: number; endMonth: number; canonical: string }
  | { kind: 'first_weekday'; month: number; canonical: string }
  | { kind: 'monthly_nth_weekday'; ordinal: 1 | 2 | 3 | 4 | -1; dow: number; canonical: string }
  | { kind: 'biweekly'; dow: number; canonical: string }
  | { kind: 'weekly'; dow: number; canonical: string };

export type RecurrenceParseResult =
  | { ok: true; rule: ParsedRecurrenceRule }
  | { ok: false; reason: 'empty' | 'unrecognized' };

function parseMonthToken(token: string): number | null {
  const upper = token.toUpperCase();
  if (upper in MONTH_MAP) return MONTH_MAP[upper]!;
  if (/^\d{1,2}$/.test(upper)) {
    const n = Number(upper);
    if (n >= 1 && n <= 12) return n;
  }
  return null;
}

export function parseRecurrenceRule(raw: string | null | undefined): RecurrenceParseResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  const upper = trimmed.toUpperCase();
  const colon = upper.indexOf(':');
  if (colon <= 0) return { ok: false, reason: 'unrecognized' };

  const prefix = upper.slice(0, colon);
  const arg = upper.slice(colon + 1);

  if (prefix === 'ANNUAL') {
    const qMatch = /^Q([1-4])$/.exec(arg);
    if (qMatch) {
      const q = Number(qMatch[1]);
      return {
        ok: true,
        rule: {
          kind: 'annual_range',
          startMonth: (q - 1) * 3 + 1,
          endMonth: q * 3,
          canonical: `ANNUAL:Q${q}`,
        },
      };
    }
    const parts = arg.split('-');
    if (parts.length === 1 || parts.length === 2) {
      const startMonth = parseMonthToken(parts[0]!);
      const endMonth = parts.length === 2 ? parseMonthToken(parts[1]!) : startMonth;
      if (startMonth !== null && endMonth !== null) {
        const sName = SHORT_MONTH_NAMES[startMonth - 1]!.toUpperCase();
        const eName = SHORT_MONTH_NAMES[endMonth - 1]!.toUpperCase();
        return {
          ok: true,
          rule: {
            kind: 'annual_range',
            startMonth,
            endMonth,
            canonical: startMonth === endMonth ? `ANNUAL:${sName}` : `ANNUAL:${sName}-${eName}`,
          },
        };
      }
    }
    return { ok: false, reason: 'unrecognized' };
  }

  if (prefix === 'FIRST_WEEKDAY') {
    const month = parseMonthToken(arg);
    if (month !== null) {
      return {
        ok: true,
        rule: {
          kind: 'first_weekday',
          month,
          canonical: `FIRST_WEEKDAY:${String(month).padStart(2, '0')}`,
        },
      };
    }
    return { ok: false, reason: 'unrecognized' };
  }

  if (prefix === 'MONTHLY') {
    const m = /^(FIRST|SECOND|THIRD|FOURTH|LAST)_(MON|TUE|WED|THU|FRI|SAT|SUN)$/.exec(arg);
    if (m) {
      const ordinal = ORDINAL_MAP[m[1]!]!;
      const dow = DOW_MAP[m[2]!]!;
      return {
        ok: true,
        rule: {
          kind: 'monthly_nth_weekday',
          ordinal,
          dow,
          canonical: `MONTHLY:${m[1]}_${m[2]}`,
        },
      };
    }
    return { ok: false, reason: 'unrecognized' };
  }

  if (prefix === 'BIWEEKLY' || prefix === 'WEEKLY') {
    if (arg in DOW_MAP) {
      const dow = DOW_MAP[arg]!;
      return {
        ok: true,
        rule: {
          kind: prefix === 'BIWEEKLY' ? 'biweekly' : 'weekly',
          dow,
          canonical: `${prefix}:${arg}`,
        },
      };
    }
    return { ok: false, reason: 'unrecognized' };
  }

  return { ok: false, reason: 'unrecognized' };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isoOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** First Monday–Friday of `year`/`month` (1-based). */
export function firstWeekdayOfMonth(year: number, month: number): string {
  for (let d = 1; d <= 3; d++) {
    const iso = isoOf(year, month, d);
    const dow = dayOfWeek(iso);
    if (dow >= 1 && dow <= 5) return iso;
  }
  return isoOf(year, month, 1);
}

/** Last Monday–Friday of `year`/`month` (1-based). */
export function lastWeekdayOfMonth(year: number, month: number): string {
  const last = daysInMonth(year, month);
  for (let d = last; d >= last - 2; d--) {
    const iso = isoOf(year, month, d);
    const dow = dayOfWeek(iso);
    if (dow >= 1 && dow <= 5) return iso;
  }
  return isoOf(year, month, last);
}

/** Nth (1..4) or last (-1) occurrence of `dow` (0=Sun..6=Sat) in `year`/`month` (1-based). */
export function nthWeekdayOfMonth(
  year: number,
  month: number,
  ordinal: 1 | 2 | 3 | 4 | -1,
  dow: number,
): string {
  if (ordinal === -1) {
    const last = daysInMonth(year, month);
    const lastDow = dayOfWeek(isoOf(year, month, last));
    const back = (lastDow - dow + 7) % 7;
    return isoOf(year, month, last - back);
  }
  const firstDow = dayOfWeek(isoOf(year, month, 1));
  const offset = (dow - firstDow + 7) % 7;
  return isoOf(year, month, 1 + offset + (ordinal - 1) * 7);
}

export interface RuleOccurrence {
  startDate: string;
  endDate: string;
  /** 1-based month for monthly rules, so month-labelled titles can render `— Mar 2027`. */
  month?: number;
}

/**
 * Generates raw date occurrences for a parsed rule in `year` (without a template item).
 * For `biweekly`, `anchorDate` aligns the 14-day parity to an existing occurrence when given.
 */
export function expandParsedRule(
  rule: ParsedRecurrenceRule,
  year: number,
  options: { anchorDate?: string } = {},
): RuleOccurrence[] {
  if (rule.kind === 'annual_range') {
    const endYear = rule.endMonth < rule.startMonth ? year + 1 : year;
    return [
      {
        startDate: firstWeekdayOfMonth(year, rule.startMonth),
        endDate: lastWeekdayOfMonth(endYear, rule.endMonth),
      },
    ];
  }
  if (rule.kind === 'first_weekday') {
    const d = firstWeekdayOfMonth(year, rule.month);
    return [{ startDate: d, endDate: d, month: rule.month }];
  }
  if (rule.kind === 'monthly_nth_weekday') {
    const out: RuleOccurrence[] = [];
    for (let m = 1; m <= 12; m++) {
      const d = nthWeekdayOfMonth(year, m, rule.ordinal, rule.dow);
      out.push({ startDate: d, endDate: d, month: m });
    }
    return out;
  }
  if (rule.kind === 'weekly' || rule.kind === 'biweekly') {
    const step = rule.kind === 'weekly' ? 7 : 14;
    const jan1 = isoOf(year, 1, 1);
    const dec31 = isoOf(year, 12, 31);
    const firstOffset = (rule.dow - dayOfWeek(jan1) + 7) % 7;
    let cur = addDays(jan1, firstOffset);
    if (rule.kind === 'biweekly' && options.anchorDate) {
      const diff = daysBetween(options.anchorDate, cur);
      const rem = ((diff % 14) + 14) % 14;
      if (rem === 7) cur = addDays(cur, 7);
    }
    const out: RuleOccurrence[] = [];
    while (cur <= dec31) {
      out.push({ startDate: cur, endDate: cur });
      cur = addDays(cur, step);
    }
    return out;
  }
  return [];
}

const MONTH_SUFFIX_RE =
  /\s*[\u2014\u2013-]\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:\s+(?:19|20)\d{2})?\s*$/i;
const YEAR_TOKEN_RE = /\b(?:19|20)\d{2}\b/;
const YEAR_TOKEN_GLOBAL_RE = /\b(?:19|20)\d{2}\b/g;

/**
 * Strips trailing month/year suffixes and standalone 4-digit years so instances of the same
 * recurring series (e.g. `Monthly Demo & Retro — Jan` and `Monthly Demo & Retro — Jan 2027`,
 * or `CoroPak Spring Release` and `CoroPak Spring Release 2027`) collapse to one series key.
 */
export function normalizeSeriesTitle(title: string): string {
  return title
    .replace(MONTH_SUFFIX_RE, '')
    .replace(YEAR_TOKEN_GLOBAL_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function cleanDisplayBaseTitle(title: string): string {
  return title.replace(MONTH_SUFFIX_RE, '').replace(/\s+/g, ' ').trim();
}

const MAX_PLANNING_TITLE_LEN = 160;
const MAX_DEPLOY_COMMENT_LEN = 400;

function formatOccurrenceTitle(
  templateTitle: string,
  templateStartYear: number,
  rule: ParsedRecurrenceRule,
  year: number,
  month?: number,
): string {
  if (rule.kind === 'monthly_nth_weekday' && month !== undefined && MONTH_SUFFIX_RE.test(templateTitle)) {
    const base = cleanDisplayBaseTitle(templateTitle);
    const suffix = ` \u2014 ${SHORT_MONTH_NAMES[month - 1]} ${year}`;
    const maxBase = Math.max(1, MAX_PLANNING_TITLE_LEN - suffix.length);
    return `${base.slice(0, maxBase).trimEnd()}${suffix}`.slice(0, MAX_PLANNING_TITLE_LEN);
  }
  if (YEAR_TOKEN_RE.test(templateTitle)) {
    const delta = year - templateStartYear;
    return templateTitle
      .replace(YEAR_TOKEN_GLOBAL_RE, (m) => String(Number(m) + delta))
      .slice(0, MAX_PLANNING_TITLE_LEN);
  }
  return templateTitle.slice(0, MAX_PLANNING_TITLE_LEN);
}

export interface UnrecognizedRule {
  itemId: string;
  title: string;
  rule: string;
}

export interface BootstrapYearPlan {
  year: number;
  planningItemsToCreate: CreatePlanningItemInput[];
  deploySlotsToCreate: CreateDeploySlotInput[];
  skippedExisting: {
    planningItems: number;
    deploySlots: number;
  };
  unrecognizedRules: UnrecognizedRule[];
}

function listTuesdaysInYear(year: number): string[] {
  const jan1 = isoOf(year, 1, 1);
  const dec31 = isoOf(year, 12, 31);
  const offset = (2 - dayOfWeek(jan1) + 7) % 7;
  const out: string[] = [];
  let cur = addDays(jan1, offset);
  while (cur <= dec31) {
    out.push(cur);
    cur = addDays(cur, 7);
  }
  return out;
}

/**
 * Plans the new planning items and weekly Tuesday deploy slots needed to bootstrap `year`,
 * skipping anything already present in `year` so running it twice is a no-op.
 *
 * Choices (documented in §9 of docs/planning/archive/2026-12-01-work-planner-design.md):
 * - Series grouping is by `(stream, canonicalRule, normalizeSeriesTitle(title))`, taking the
 *   chronologically latest existing item in the series as the template for duration and
 *   reminder/deadline offsets.
 * - Deduplication: for `annual_range` and `first_weekday`, any existing item in that series
 *   starting in `year` counts as already present; for `monthly_nth_weekday`, any existing item
 *   in that series starting in the same `YYYY-MM` counts (so moved-earlier December demos are
 *   not duplicated); for `weekly`/`biweekly`, exact `startDate` matches count.
 * - Deploy slot bootstrap creates one Tuesday slot only for ISO weeks in `year` that have no
 *   existing deploy slot on any weekday (so weeks moved off Tuesday are not duplicated). Tuesdays
 *   falling on closed operations-calendar days (`public_holiday` or `company_bridge`) receive
 *   `status: 'no_deploy'` with the closing holiday name(s) in `comment`. Rotation continues from
 *   the trailing run before the first Tuesday ISO week (every slot consumes a turn per I10; an
 *   existing in-year slot for a different rotating team re-anchors as turn 1 per L4).
 */
export function planYearBootstrap(
  workspace: EngineWorkspace,
  input: BootstrapYearRequest,
): BootstrapYearPlan {
  const year = input.year;
  const deploysPerTeam = input.deploysPerTeam ?? DEFAULT_DEPLOYS_PER_TEAM;
  const planningItemsToCreate: CreatePlanningItemInput[] = [];
  const deploySlotsToCreate: CreateDeploySlotInput[] = [];
  const unrecognizedRules: UnrecognizedRule[] = [];
  let skippedPlanning = 0;
  let skippedDeploys = 0;

  if (input.includePlanningItems) {
    // Group recurring items into series by (stream, canonicalRule, normalizedTitle).
    const series = new Map<
      string,
      { rule: ParsedRecurrenceRule; items: PlanningItem[] }
    >();
    for (const item of workspace.planningItems) {
      if (!item.recurrenceRule || !item.recurrenceRule.trim()) continue;
      const parsed = parseRecurrenceRule(item.recurrenceRule);
      if (!parsed.ok) {
        unrecognizedRules.push({
          itemId: item.id,
          title: item.title,
          rule: item.recurrenceRule,
        });
        continue;
      }
      const key = `${item.stream}|${parsed.rule.canonical}|${normalizeSeriesTitle(item.title)}`;
      const entry = series.get(key) ?? { rule: parsed.rule, items: [] };
      entry.items.push(item);
      series.set(key, entry);
    }

    // Deterministic order across series.
    const sortedKeys = [...series.keys()].sort();
    for (const key of sortedKeys) {
      const { rule, items } = series.get(key)!;
      const sorted = [...items].sort((a, b) => a.startDate.localeCompare(b.startDate));
      const template = sorted[sorted.length - 1]!;

      const templateDuration = Math.max(0, daysBetween(template.startDate, template.endDate));
      const reminderOffset = template.reminderDate
        ? daysBetween(template.startDate, template.reminderDate)
        : null;
      const deadlineOffset = template.deadlineDate
        ? rule.kind === 'annual_range'
          ? daysBetween(template.endDate, template.deadlineDate)
          : daysBetween(template.startDate, template.deadlineDate)
        : null;

      const occurrences = expandParsedRule(rule, year, {
        anchorDate: template.startDate,
      });

      const yearPrefix = `${String(year).padStart(4, '0')}-`;
      const existingInYear = sorted.filter((it) => it.startDate.startsWith(yearPrefix));
      const existingMonths = new Set(existingInYear.map((it) => it.startDate.slice(0, 7)));
      const existingDates = new Set(existingInYear.map((it) => it.startDate));

      for (const occ of occurrences) {
        const exists =
          rule.kind === 'annual_range' || rule.kind === 'first_weekday'
            ? existingInYear.length > 0
            : rule.kind === 'monthly_nth_weekday'
              ? existingMonths.has(occ.startDate.slice(0, 7))
              : existingDates.has(occ.startDate);

        if (exists) {
          skippedPlanning++;
          continue;
        }

        const startDate = occ.startDate;
        const endDate =
          rule.kind === 'annual_range'
            ? occ.endDate
            : addDays(startDate, Math.min(templateDuration, 31));
        const reminderDate = reminderOffset !== null ? addDays(startDate, reminderOffset) : null;
        const deadlineDate =
          deadlineOffset !== null
            ? rule.kind === 'annual_range'
              ? addDays(endDate, deadlineOffset)
              : addDays(startDate, deadlineOffset)
            : null;

        planningItemsToCreate.push({
          stream: template.stream,
          processArea: template.processArea,
          title: formatOccurrenceTitle(template.title, Number(template.startDate.slice(0, 4)), rule, year, occ.month),
          startDate,
          endDate,
          reminderDate,
          deadlineDate,
          isTentative: template.isTentative,
          ownerRole: template.ownerRole,
          recurrenceRule: rule.canonical,
          notes: template.notes,
        });
      }
    }

    planningItemsToCreate.sort(
      (a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title),
    );
  }

  if (input.includeDeploySlots) {
    const tuesdays = listTuesdaysInYear(year);
    const opsIndex = new CapacityIndex(workspace);
    const existingByWeek = new Map<string, typeof workspace.deploySlots>();
    for (const slot of workspace.deploySlots) {
      const weekKey = isoWeekStart(slot.deployDate);
      const list = existingByWeek.get(weekKey) ?? [];
      list.push(slot);
      existingByWeek.set(weekKey, list);
    }
    for (const list of existingByWeek.values()) {
      list.sort((a, b) => a.deployDate.localeCompare(b.deployDate));
    }

    const rotating = rotationTeams(workspace.teams);
    const rotIndexById = new Map(rotating.map((t, i) => [t.id, i]));

    // Determine starting rotation state from the latest slot strictly before the first ISO week
    // that contains a Tuesday of `year`, so boundary weeks moved off Tuesday are not double-counted.
    let teamIdx = 0;
    let turnCount = 0; // 0..deploysPerTeam-1 already used by `rotating[teamIdx]`
    const firstWeekStart = tuesdays.length > 0 ? isoWeekStart(tuesdays[0]!) : isoOf(year, 1, 1);
    if (rotating.length > 0) {
      const prior = [...workspace.deploySlots]
        .filter((s) => isoWeekStart(s.deployDate) < firstWeekStart)
        .sort((a, b) => a.deployDate.localeCompare(b.deployDate));
      let lastIdx = -1;
      for (let i = prior.length - 1; i >= 0; i--) {
        const lid = prior[i]!.leadTeamId;
        if (lid && rotIndexById.has(lid)) {
          lastIdx = i;
          break;
        }
      }
      if (lastIdx >= 0) {
        const lastTeamId = prior[lastIdx]!.leadTeamId!;
        const idx = rotIndexById.get(lastTeamId)!;
        let run = 0;
        for (let i = lastIdx; i >= 0 && prior[i]!.leadTeamId === lastTeamId; i--) {
          run++;
        }
        const used = ((run - 1) % deploysPerTeam) + 1;
        const trailingUnassigned = prior.length - 1 - lastIdx;
        const totalStep = idx * deploysPerTeam + used + trailingUnassigned;
        const cycle = rotating.length * deploysPerTeam;
        const nextOffset = ((totalStep % cycle) + cycle) % cycle;
        teamIdx = Math.floor(nextOffset / deploysPerTeam);
        turnCount = nextOffset % deploysPerTeam;
      }
    }

    const advanceCursor = (existingLeadTeamId?: string | null) => {
      if (rotating.length === 0) return;
      const existingIdx = existingLeadTeamId ? rotIndexById.get(existingLeadTeamId) : undefined;
      // Inference (L4 in docs/planning/archive/2026-12-01-work-planner-design.md): when an existing in-year slot
      // names a rotating team other than the running cursor, treat it as turn 1 of a fresh run
      // for that team so later generated slots follow the override or partial-year import.
      if (existingIdx !== undefined && existingIdx !== teamIdx) {
        teamIdx = existingIdx;
        turnCount = 1;
      } else {
        turnCount++;
      }
      if (turnCount >= deploysPerTeam) {
        turnCount = 0;
        teamIdx = (teamIdx + 1) % rotating.length;
      }
    };

    for (const date of tuesdays) {
      const weekSlots = existingByWeek.get(isoWeekStart(date));
      if (weekSlots && weekSlots.length > 0) {
        // Week already has at least one deploy slot (including slots moved off Tuesday).
        // Do not add a second Tuesday slot; advance once per existing slot (I10).
        skippedDeploys++;
        for (const existing of weekSlots) {
          advanceCursor(existing.leadTeamId);
        }
        continue;
      }

      const leadTeamId = rotating.length > 0 ? rotating[teamIdx]!.id : null;
      const opsDay = opsIndex.operationsDay(date);
      const isHolidayClosed = !opsDay.isOperationalWorkday;
      const rawHolidayComment = isHolidayClosed
        ? opsDay.holidays.filter((h) => h.kind !== 'school_break').map((h) => h.name).join(', ')
        : '';
      const holidayComment = rawHolidayComment
        ? rawHolidayComment.slice(0, MAX_DEPLOY_COMMENT_LEN)
        : null;

      deploySlotsToCreate.push({
        deployDate: date,
        status: isHolidayClosed ? 'no_deploy' : 'deploy',
        leadTeamId,
        leadPersonId: null,
        comment: holidayComment,
      });

      // Every weekly slot consumes a rotation turn, shipping or not (I10).
      advanceCursor();
    }
  }

  return {
    year,
    planningItemsToCreate,
    deploySlotsToCreate,
    skippedExisting: {
      planningItems: skippedPlanning,
      deploySlots: skippedDeploys,
    },
    unrecognizedRules,
  };
}
