import { daysBetween } from '../../shared/index.js';

// Places dated spans on lanes so that two items on the same day never cover each other. The
// workbook's INDEX/MATCH showed only the first item of a date and dropped the rest (F3 in
// docs/planning/archive/2026-12-01-work-planner-design.md); here every item in range gets a lane of its own.

export interface Span {
  startDate: string;
  endDate: string;
}

export interface PlacedSpan<T extends Span> {
  item: T;
  lane: number;
  /** First column, 0-based, clipped to the view. */
  startCol: number;
  /** Number of columns, clipped to the view. */
  span: number;
  clippedStart: boolean;
  clippedEnd: boolean;
}

/**
 * Items overlapping `[from, to]`, each on the lowest lane free over its clipped span. Order is
 * by start, then longer first, then the caller's order, so the layout is stable.
 */
export function packLanes<T extends Span>(items: readonly T[], from: string, to: string): {
  placed: PlacedSpan<T>[];
  laneCount: number;
} {
  const visible = items
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => item.startDate <= to && item.endDate >= from)
    .sort(
      (a, b) =>
        a.item.startDate.localeCompare(b.item.startDate) ||
        b.item.endDate.localeCompare(a.item.endDate) ||
        a.i - b.i,
    );

  // laneEnds[l] = last column used on lane l.
  const laneEnds: number[] = [];
  const placed: PlacedSpan<T>[] = [];
  for (const { item } of visible) {
    const start = item.startDate < from ? from : item.startDate;
    const end = item.endDate > to ? to : item.endDate;
    const startCol = daysBetween(from, start);
    const endCol = daysBetween(from, end);
    let lane = laneEnds.findIndex((last) => last < startCol);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(endCol);
    } else {
      laneEnds[lane] = endCol;
    }
    placed.push({
      item,
      lane,
      startCol,
      span: endCol - startCol + 1,
      clippedStart: item.startDate < from,
      clippedEnd: item.endDate > to,
    });
  }
  return { placed, laneCount: laneEnds.length };
}
