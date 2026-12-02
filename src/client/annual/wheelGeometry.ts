import {
  addDays,
  daysBetween,
  type Finding,
  type PlanningItem,
  type PlanningStream,
  type Severity,
  type WeeklyCapacity,
} from '../../shared/index.js';
import { worstSeverity } from '../timeline/styles.js';

// Pure geometry and data projection for the circular SVG Årshjul and 12-month swimlane.
// Angles are measured in radians clockwise from 12 o'clock (0 = Jan 1 00:00, 2π = Dec 31 24:00).

export const TAU = Math.PI * 2;
/** Minimum visual arc angle (~3.2 degrees) so single-day milestones stay visible and clickable. */
export const MIN_ARC_RAD = (3.2 * Math.PI) / 180;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

export function yearStart(year: number): string {
  return `${String(year).padStart(4, '0')}-01-01`;
}

export function yearEnd(year: number): string {
  return `${String(year).padStart(4, '0')}-12-31`;
}

export function monthStart(year: number, month1Based: number): string {
  return `${String(year).padStart(4, '0')}-${String(month1Based).padStart(2, '0')}-01`;
}

export function monthEnd(year: number, month1Based: number): string {
  const lastDay = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month1Based).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

/** 0-based day offset from Jan 1 of `year`, clamped to `[0, daysInYear(year) - 1]`. */
export function dayIndexInYear(iso: string, year: number): number {
  const max = daysInYear(year) - 1;
  const idx = daysBetween(yearStart(year), iso);
  return Math.max(0, Math.min(max, idx));
}

/**
 * Maps an ISO date within `year` to a clockwise angle from 12 o'clock (`0..2π`).
 * When `endOfDay` is true, returns the angle at the end of that calendar day (so an inclusive
 * span `start..end` sweeps continuously across its last day).
 */
export function dateToAngle(iso: string, year: number, endOfDay = false): number {
  const total = daysInYear(year);
  const idx = dayIndexInYear(iso, year) + (endOfDay ? 1 : 0);
  return (idx / total) * TAU;
}

/** Converts polar `(r, angle)` (0 at 12 o'clock, clockwise) to SVG `(x, y)`. */
export function polarToCartesian(
  cx: number,
  cy: number,
  r: number,
  angle: number,
): { x: number; y: number } {
  const rad = angle - Math.PI / 2;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function fmt(n: number): string {
  return n.toFixed(2);
}

/**
 * SVG path `d` for an annular wedge between `rInner` and `rOuter`, sweeping clockwise from
 * `startAngle` to `endAngle`. Clamps near-full circles slightly below 2π so SVG arc commands
 * never degenerate to zero-length.
 */
export function describeAnnularSector(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = Math.min(TAU - 0.002, Math.max(0.002, endAngle - startAngle));
  const end = startAngle + sweep;
  const largeArc = sweep > Math.PI ? 1 : 0;

  const p1 = polarToCartesian(cx, cy, rOuter, startAngle);
  const p2 = polarToCartesian(cx, cy, rOuter, end);
  const p3 = polarToCartesian(cx, cy, rInner, end);
  const p4 = polarToCartesian(cx, cy, rInner, startAngle);

  return [
    `M ${fmt(p1.x)} ${fmt(p1.y)}`,
    `A ${fmt(rOuter)} ${fmt(rOuter)} 0 ${largeArc} 1 ${fmt(p2.x)} ${fmt(p2.y)}`,
    `L ${fmt(p3.x)} ${fmt(p3.y)}`,
    `A ${fmt(rInner)} ${fmt(rInner)} 0 ${largeArc} 0 ${fmt(p4.x)} ${fmt(p4.y)}`,
    'Z',
  ].join(' ');
}

/** SVG open circular arc path `d` at radius `r` from `startAngle` clockwise to `endAngle`. */
export function describeArcStroke(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = Math.min(TAU - 0.002, Math.max(0.002, endAngle - startAngle));
  const end = startAngle + sweep;
  const largeArc = sweep > Math.PI ? 1 : 0;
  const p1 = polarToCartesian(cx, cy, r, startAngle);
  const p2 = polarToCartesian(cx, cy, r, end);
  return `M ${fmt(p1.x)} ${fmt(p1.y)} A ${fmt(r)} ${fmt(r)} 0 ${largeArc} 1 ${fmt(p2.x)} ${fmt(p2.y)}`;
}

/**
 * Ensures short/single-day spans have at least `minRad` angular width centered on their span,
 * clamped to `[0, 2π]`.
 */
export function spanAngles(
  startDate: string,
  endDate: string,
  year: number,
  minRad = MIN_ARC_RAD,
): { startAngle: number; endAngle: number } {
  const rawStart = dateToAngle(startDate, year, false);
  const rawEnd = dateToAngle(endDate, year, true);
  if (rawEnd - rawStart >= minRad) {
    return { startAngle: rawStart, endAngle: rawEnd };
  }
  const mid = (rawStart + rawEnd) / 2;
  const startAngle = Math.max(0, mid - minRad / 2);
  const endAngle = Math.min(TAU, startAngle + minRad);
  return { startAngle: Math.max(0, endAngle - minRad), endAngle };
}

export interface YearSpan {
  startDate: string;
  endDate: string;
}

export interface PackedYearSpan<T extends YearSpan> {
  item: T;
  lane: number;
  startDay: number;
  endDay: number;
  clippedStart: boolean;
  clippedEnd: boolean;
}

/**
 * Clips dated spans to `[year-01-01, year-12-31]` and packs overlapping spans onto separate
 * lanes (0-based) so simultaneous periods never hide each other on the wheel or swimlane (F3).
 */
export function packYearSpans<T extends YearSpan>(
  items: readonly T[],
  year: number,
  minGapDays = 0,
): { placed: PackedYearSpan<T>[]; laneCount: number } {
  const yStart = yearStart(year);
  const yEnd = yearEnd(year);

  const visible = items
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => item.startDate <= yEnd && item.endDate >= yStart)
    .sort(
      (a, b) =>
        a.item.startDate.localeCompare(b.item.startDate) ||
        b.item.endDate.localeCompare(a.item.endDate) ||
        a.i - b.i,
    );

  const laneEnds: number[] = [];
  const placed: PackedYearSpan<T>[] = [];
  for (const { item } of visible) {
    const clippedStart = item.startDate < yStart;
    const clippedEnd = item.endDate > yEnd;
    const s = clippedStart ? yStart : item.startDate;
    const e = clippedEnd ? yEnd : item.endDate;
    const startDay = dayIndexInYear(s, year);
    const endDay = dayIndexInYear(e, year);

    let lane = laneEnds.findIndex((last) => last + minGapDays < startDay);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(endDay);
    } else {
      laneEnds[lane] = endDay;
    }

    placed.push({ item, lane, startDay, endDay, clippedStart, clippedEnd });
  }
  return { placed, laneCount: laneEnds.length };
}

export type WheelRingKey = 'hr' | 'releases' | 'freezes' | 'ceremonies';

export function ringForStream(stream: PlanningStream): WheelRingKey {
  switch (stream) {
    case 'hr':
      return 'hr';
    case 'release':
    case 'impacting_event':
      return 'releases';
    case 'freeze_window':
      return 'freezes';
    case 'demo':
    case 'ceremony':
      return 'ceremonies';
  }
}

export interface StreamSvgStyle {
  fill: string;
  stroke: string;
  text: string;
}

/** Softened SVG fill/stroke palette aligned with `STREAM_CLASS` in `timeline/styles.ts`. */
export const STREAM_SVG_STYLE: Record<PlanningStream, StreamSvgStyle> = {
  hr: { fill: '#ffe4e6', stroke: '#f43f5e', text: '#881337' },
  release: { fill: '#f3e8ff', stroke: '#a855f7', text: '#581c87' },
  impacting_event: { fill: '#fef3c7', stroke: '#f59e0b', text: '#78350f' },
  freeze_window: { fill: '#e0e7ff', stroke: '#6366f1', text: '#312e81' },
  demo: { fill: '#ccfbf1', stroke: '#14b8a6', text: '#134e4a' },
  ceremony: { fill: '#d1fae5', stroke: '#10b981', text: '#064e3b' },
};

export interface WeekHeatSummary {
  week: WeeklyCapacity;
  /** Clipped start/end inside the displayed year for drawing. */
  clippedStart: string;
  clippedEnd: string;
  /** Overall confirmed share across all roles on operational workdays, or null when closed. */
  confirmedShare: number | null;
  /** Overall worst-case share across all roles on operational workdays, or null when closed. */
  worstCaseShare: number | null;
  /** Engine-reported findings falling in this week (never judged in client). */
  findingCount: number;
  worstSeverity: Severity | null;
}

/**
 * Summarizes weekly capacity and engine findings for the annual capacity heat band.
 * Never compares capacity against a floor: `worstSeverity` comes strictly from `/api/findings` (K5).
 */
export function buildWeekHeatSummaries(
  weeks: readonly WeeklyCapacity[],
  findings: readonly Finding[],
  year: number,
): WeekHeatSummary[] {
  const yStart = yearStart(year);
  const yEnd = yearEnd(year);

  return weeks.map((week) => {
    const wStart = week.weekStart;
    const wEnd = addDays(week.weekStart, 6);
    const clippedStart = wStart < yStart ? yStart : wStart;
    const clippedEnd = wEnd > yEnd ? yEnd : wEnd;

    let confirmedShare: number | null = null;
    let worstCaseShare: number | null = null;
    if (week.workdays.length > 0 && week.roles.length > 0) {
      const total = week.roles.reduce((s, r) => s + r.total, 0);
      if (total > 0) {
        const confirmed = week.roles.reduce((s, r) => s + r.confirmed, 0);
        const worstCase = week.roles.reduce((s, r) => s + r.worstCase, 0);
        confirmedShare = Math.max(0, Math.min(1, confirmed / total));
        worstCaseShare = Math.max(0, Math.min(1, worstCase / total));
      }
    }

    const weekFindings = findings.filter((f) => f.date >= clippedStart && f.date <= clippedEnd);
    return {
      week,
      clippedStart,
      clippedEnd,
      confirmedShare,
      worstCaseShare,
      findingCount: weekFindings.length,
      worstSeverity: worstSeverity(weekFindings.map((f) => f.severity)),
    };
  });
}

/**
 * Quiet-when-healthy neutral slate fill for weekly availability share (work-planner:ADR-003):
 * 100 % availability returns pure white ('#ffffff'), closed weeks return '#f8fafc', and partial
 * absence applies a cool-slate wash proportional to 1 - share. Never compares against floors.
 */
export function heatFill(share: number | null): string {
  if (share === null) return '#f8fafc';
  const clamped = Math.max(0, Math.min(1, share));
  const absenceShare = 1 - clamped;
  if (absenceShare <= 0.001) return '#ffffff';
  const alpha = (0.06 + absenceShare * 0.38).toFixed(3);
  return `rgba(100, 116, 139, ${alpha})`;
}

/** Computes reminder->deadline span clipped to `year`, if either date sits inside `year`. */
export function reminderDeadlineInYear(
  item: Pick<PlanningItem, 'reminderDate' | 'deadlineDate'>,
  year: number,
): {
  reminderDate: string | null;
  deadlineDate: string | null;
  arcStart: string | null;
  arcEnd: string | null;
} | null {
  const yStart = yearStart(year);
  const yEnd = yearEnd(year);
  const r = item.reminderDate;
  const d = item.deadlineDate;
  if (!r && !d) return null;

  const rIn = r && r >= yStart && r <= yEnd ? r : null;
  const dIn = d && d >= yStart && d <= yEnd ? d : null;

  let arcStart: string | null = null;
  let arcEnd: string | null = null;
  if (r && d && r <= d && r <= yEnd && d >= yStart) {
    arcStart = r < yStart ? yStart : r;
    arcEnd = d > yEnd ? yEnd : d;
  }

  if (!rIn && !dIn && !arcStart) return null;
  return { reminderDate: rIn, deadlineDate: dIn, arcStart, arcEnd };
}
