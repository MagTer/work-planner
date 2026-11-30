// Calendar-date arithmetic on ISO `YYYY-MM-DD` strings, done in UTC so a date never shifts with
// the host's timezone or a DST change. Every engine function takes and returns these strings;
// none of them looks at a clock — "today" is always an explicit argument.

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseIsoDate(iso: string): Date {
  if (!ISO_DATE_RE.test(iso)) throw new RangeError(`Invalid ISO date: ${iso}`);
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) {
    throw new RangeError(`Invalid ISO date: ${iso}`);
  }
  return d;
}

export function formatIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  return formatIsoDate(new Date(parseIsoDate(iso).getTime() + days * DAY_MS));
}

/** Whole days from `a` to `b` (positive when `b` is later). */
export function daysBetween(a: string, b: string): number {
  return Math.round((parseIsoDate(b).getTime() - parseIsoDate(a).getTime()) / DAY_MS);
}

/** Every date from `from` to `to`, both inclusive. Empty when `to` is before `from`. */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  const n = daysBetween(from, to);
  for (let i = 0; i <= n; i++) out.push(addDays(from, i));
  return out;
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(iso: string): number {
  return parseIsoDate(iso).getUTCDay();
}

export function isWeekend(iso: string): boolean {
  const d = dayOfWeek(iso);
  return d === 0 || d === 6;
}

/** Monday of the ISO week containing `iso`. */
export function isoWeekStart(iso: string): string {
  const d = dayOfWeek(iso);
  return addDays(iso, d === 0 ? -6 : 1 - d);
}

/** ISO-8601 week label, e.g. `2026-W49`. The week-year can differ from the calendar year. */
export function isoWeekLabel(iso: string): string {
  const thursday = addDays(isoWeekStart(iso), 3);
  const year = Number(thursday.slice(0, 4));
  const week = Math.floor(daysBetween(`${year}-01-01`, thursday) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function rangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

export function inRange(iso: string, start: string, end: string): boolean {
  return start <= iso && iso <= end;
}

/** The calendar date at `now` in `timeZone` — the default "today" of a request. */
export function todayInTimeZone(now: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
