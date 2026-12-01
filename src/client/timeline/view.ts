import { addDays, eachDay, isoWeekStart, isoDateSchema } from '../../shared/index.js';

// What the micro timeline shows: a range of whole ISO weeks starting on a Monday, a zoom level
// and the people filter. All of it lives in the URL query, so a view can be linked to — the
// Årshjul drill-down of work-planner:WORK-PLANNER-U6 lands here by setting `from` and `zoom`.

export const ZOOMS = ['2w', '6w', 'quarter'] as const;
export type Zoom = (typeof ZOOMS)[number];

/** Weeks shown per zoom. A quarter is 13 weeks from the anchor, not a calendar quarter. */
export const ZOOM_WEEKS: Record<Zoom, number> = { '2w': 2, '6w': 6, quarter: 13 };

/** Pixel width of one day column per zoom. */
export const DAY_WIDTH: Record<Zoom, number> = { '2w': 64, '6w': 28, quarter: 14 };

export interface PeopleFilter {
  /**
   * Team name, not id: a visitor's first write forks a sandbox that renumbers every id, and a
   * link may be opened in another workspace. Names are unique per workspace (teams_ws_name_uidx).
   */
  team: string | null;
  role: string | null;
  manager: string | null;
  /** Holiday calendar code (`SE`, `DE` …) — the person's country. */
  country: string | null;
  collisionsOnly: boolean;
}

export const EMPTY_FILTER: PeopleFilter = {
  team: null,
  role: null,
  manager: null,
  country: null,
  collisionsOnly: false,
};

export interface ViewState {
  /** Monday of the first week shown. */
  from: string;
  zoom: Zoom;
  filter: PeopleFilter;
}

export function viewDays(state: Pick<ViewState, 'from' | 'zoom'>): string[] {
  return eachDay(state.from, addDays(state.from, ZOOM_WEEKS[state.zoom] * 7 - 1));
}

export function viewEnd(state: Pick<ViewState, 'from' | 'zoom'>): string {
  return addDays(state.from, ZOOM_WEEKS[state.zoom] * 7 - 1);
}

/** The view that puts `today` in its first week. */
export function todayView(today: string, zoom: Zoom): Pick<ViewState, 'from' | 'zoom'> {
  return { from: isoWeekStart(today), zoom };
}

/** Moves by one week, or by a whole page (the number of weeks shown). */
export function shiftView(state: ViewState, step: 'week' | 'page', direction: 1 | -1): ViewState {
  const weeks = step === 'week' ? 1 : ZOOM_WEEKS[state.zoom];
  return { ...state, from: addDays(state.from, direction * weeks * 7) };
}

function isIsoDate(v: string | null): v is string {
  return v !== null && isoDateSchema.safeParse(v).success;
}

/**
 * Reads a view from a URL query. Anything missing or malformed falls back to the today view and
 * no filter; a `from` that is not a Monday is moved to its week's Monday.
 */
export function parseViewState(search: URLSearchParams, today: string): ViewState {
  const zoomParam = search.get('zoom');
  const zoom: Zoom = (ZOOMS as readonly string[]).includes(zoomParam ?? '') ? (zoomParam as Zoom) : '6w';
  const fromParam = search.get('from');
  const from = isIsoDate(fromParam) ? isoWeekStart(fromParam) : isoWeekStart(today);
  const text = (k: string) => {
    const v = search.get(k);
    return v && v.length <= 200 ? v : null;
  };
  return {
    from,
    zoom,
    filter: {
      team: text('team'),
      role: text('role'),
      manager: text('manager'),
      country: text('country'),
      collisionsOnly: search.get('collisions') === '1',
    },
  };
}

export function serializeViewState(state: ViewState): string {
  const p = new URLSearchParams();
  p.set('from', state.from);
  p.set('zoom', state.zoom);
  if (state.filter.team) p.set('team', state.filter.team);
  if (state.filter.role) p.set('role', state.filter.role);
  if (state.filter.manager) p.set('manager', state.filter.manager);
  if (state.filter.country) p.set('country', state.filter.country);
  if (state.filter.collisionsOnly) p.set('collisions', '1');
  return p.toString();
}

/** Column index of `date` in the view (0-based), or null outside it. */
export function dayIndex(days: readonly string[], date: string): number | null {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last || date < first || date > last) return null;
  return days.indexOf(date);
}
