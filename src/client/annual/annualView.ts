import {
  daysBetween,
  isoWeekStart,
  planningStreamSchema,
  processAreaSchema,
  type PlanningItem,
  type PlanningStream,
  type ProcessArea,
} from '../../shared/index.js';
import {
  EMPTY_FILTER,
  parseViewState,
  serializeViewState,
  type ViewState,
  type Zoom,
} from '../timeline/view.js';

// Top-level route state for the app: either the operational micro timeline (the default, so
// existing `/?from=...&zoom=...` URLs of plan §8 stay unchanged) or the macro Annual Wheel
// (`?view=annual&year=2026&layout=wheel|swimlane`). Every filter is stored by value, never id,
// so links survive sandbox forks.

export const ANNUAL_LAYOUTS = ['wheel', 'swimlane'] as const;
export type AnnualLayout = (typeof ANNUAL_LAYOUTS)[number];

export interface AnnualViewState {
  year: number;
  layout: AnnualLayout;
  area: ProcessArea | null;
  stream: PlanningStream | null;
}

export type AppRoute =
  | { tab: 'timeline'; timeline: ViewState }
  | { tab: 'annual'; annual: AnnualViewState };

export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;

export function clampYear(year: number): number {
  return Math.max(MIN_YEAR, Math.min(MAX_YEAR, Math.trunc(year)));
}

export function defaultAnnualState(today: string): AnnualViewState {
  return {
    year: clampYear(Number(today.slice(0, 4))),
    layout: 'wheel',
    area: null,
    stream: null,
  };
}

export function parseAppRoute(search: URLSearchParams, today: string): AppRoute {
  const viewParam = search.get('view');
  if (viewParam === 'annual') {
    const rawYear = search.get('year');
    const parsedYear = rawYear && /^\d{4}$/.test(rawYear) ? Number(rawYear) : Number(today.slice(0, 4));
    const year = clampYear(parsedYear >= MIN_YEAR && parsedYear <= MAX_YEAR ? parsedYear : Number(today.slice(0, 4)));

    const rawLayout = search.get('layout');
    const layout: AnnualLayout = (ANNUAL_LAYOUTS as readonly string[]).includes(rawLayout ?? '')
      ? (rawLayout as AnnualLayout)
      : 'wheel';

    const rawArea = search.get('area');
    const areaParsed = rawArea ? processAreaSchema.safeParse(rawArea) : null;
    const area: ProcessArea | null = areaParsed?.success ? areaParsed.data : null;

    const rawStream = search.get('stream');
    const streamParsed = rawStream ? planningStreamSchema.safeParse(rawStream) : null;
    const stream: PlanningStream | null = streamParsed?.success ? streamParsed.data : null;

    return { tab: 'annual', annual: { year, layout, area, stream } };
  }

  return { tab: 'timeline', timeline: parseViewState(search, today) };
}

export function serializeAppRoute(route: AppRoute): string {
  if (route.tab === 'timeline') {
    return serializeViewState(route.timeline);
  }
  const p = new URLSearchParams();
  p.set('view', 'annual');
  p.set('year', String(route.annual.year));
  p.set('layout', route.annual.layout);
  if (route.annual.area) p.set('area', route.annual.area);
  if (route.annual.stream) p.set('stream', route.annual.stream);
  return p.toString();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Drill-down from a month segment (1..12) to the operational micro timeline (6-week zoom). */
export function drillDownMonth(year: number, month1Based: number): ViewState {
  const firstDay = `${String(year).padStart(4, '0')}-${pad2(month1Based)}-01`;
  return { from: isoWeekStart(firstDay), zoom: '6w', filter: EMPTY_FILTER };
}

/** Drill-down from a quarter segment (1..4) to the operational micro timeline (13-week quarter zoom). */
export function drillDownQuarter(year: number, quarter1Based: 1 | 2 | 3 | 4): ViewState {
  const startMonth = (quarter1Based - 1) * 3 + 1;
  const firstDay = `${String(year).padStart(4, '0')}-${pad2(startMonth)}-01`;
  return { from: isoWeekStart(firstDay), zoom: 'quarter', filter: EMPTY_FILTER };
}

/** Drill-down from a capacity week segment to the operational micro timeline (2-week zoom). */
export function drillDownWeek(weekStart: string): ViewState {
  return { from: isoWeekStart(weekStart), zoom: '2w', filter: EMPTY_FILTER };
}

/** Drill-down from any date with an explicit zoom. */
export function drillDownDate(isoDate: string, zoom: Zoom = '2w'): ViewState {
  return { from: isoWeekStart(isoDate), zoom, filter: EMPTY_FILTER };
}

/** Drill-down from a planning item, picking a zoom that fits its span cleanly. */
export function drillDownItem(item: Pick<PlanningItem, 'startDate' | 'endDate'>): ViewState {
  const spanDays = Math.max(1, daysBetween(item.startDate, item.endDate) + 1);
  const zoom: Zoom = spanDays <= 14 ? '2w' : spanDays <= 42 ? '6w' : 'quarter';
  return { from: isoWeekStart(item.startDate), zoom, filter: EMPTY_FILTER };
}

/** Filters planning items for the annual view by optional process area and stream. */
export function filterAnnualItems(
  items: readonly PlanningItem[],
  filter: Pick<AnnualViewState, 'area' | 'stream'>,
): PlanningItem[] {
  return items.filter((item) => {
    if (filter.area && item.processArea !== filter.area) return false;
    if (filter.stream && item.stream !== filter.stream) return false;
    return true;
  });
}
