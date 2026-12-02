import { describe, expect, it } from 'vitest';
import type { Finding, PlanningItem, WeeklyCapacity } from '../../shared/index.js';
import {
  drillDownItem,
  drillDownMonth,
  drillDownQuarter,
  drillDownWeek,
  filterAnnualItems,
  parseAppRoute,
  serializeAppRoute,
} from './annualView.js';
import {
  buildWeekHeatSummaries,
  dateToAngle,
  daysInYear,
  describeAnnularSector,
  heatFill,
  packYearSpans,
  polarToCartesian,
  reminderDeadlineInYear,
  TAU,
} from './wheelGeometry.js';

describe('annualView route & drill-down', () => {
  it('keeps timeline URLs backwards-compatible when view param is absent', () => {
    const route = parseAppRoute(new URLSearchParams('from=2026-12-03&zoom=2w&team=Platform&collisions=1'), '2026-12-01');
    expect(route.tab).toBe('timeline');
    if (route.tab !== 'timeline') return;
    expect(route.timeline.from).toBe('2026-11-30');
    expect(route.timeline.zoom).toBe('2w');
    expect(route.timeline.filter.team).toBe('Platform');
    expect(route.timeline.filter.collisionsOnly).toBe(true);
    expect(serializeAppRoute(route)).toBe('from=2026-11-30&zoom=2w&team=Platform&collisions=1');
  });

  it('parses and serializes annual view state with fallbacks for bad values', () => {
    const route = parseAppRoute(
      new URLSearchParams('view=annual&year=2027&layout=swimlane&area=HR&stream=hr'),
      '2026-12-01',
    );
    expect(route).toEqual({
      tab: 'annual',
      annual: { year: 2027, layout: 'swimlane', area: 'HR', stream: 'hr' },
    });
    expect(serializeAppRoute(route)).toBe('view=annual&year=2027&layout=swimlane&area=HR&stream=hr');

    const fallback = parseAppRoute(
      new URLSearchParams('view=annual&year=9999&layout=bogus&area=NOPE&stream=bad'),
      '2026-12-01',
    );
    expect(fallback).toEqual({
      tab: 'annual',
      annual: { year: 2026, layout: 'wheel', area: null, stream: null },
    });
  });

  it('computes Monday-aligned drill-down targets for months, quarters, weeks and items', () => {
    // March 2026 starts on Sunday 2026-03-01 -> Monday 2026-02-23
    expect(drillDownMonth(2026, 3)).toMatchObject({ from: '2026-02-23', zoom: '6w' });
    // Q3 2026 starts Wednesday 2026-07-01 -> Monday 2026-06-29, quarter zoom
    expect(drillDownQuarter(2026, 3)).toMatchObject({ from: '2026-06-29', zoom: 'quarter' });
    expect(drillDownWeek('2026-12-07')).toMatchObject({ from: '2026-12-07', zoom: '2w' });

    expect(drillDownItem({ startDate: '2026-03-02', endDate: '2026-03-03' })).toMatchObject({
      from: '2026-03-02',
      zoom: '2w',
    });
    expect(drillDownItem({ startDate: '2026-07-06', endDate: '2026-08-02' })).toMatchObject({
      from: '2026-07-06',
      zoom: '6w',
    });
    expect(drillDownItem({ startDate: '2026-01-12', endDate: '2026-03-27' })).toMatchObject({
      from: '2026-01-12',
      zoom: 'quarter',
    });
  });

  it('filters annual items by process area and stream', () => {
    const base: PlanningItem = {
      id: '1',
      workspaceId: 'w',
      stream: 'hr',
      processArea: 'HR',
      title: 'A',
      startDate: '2026-01-01',
      endDate: '2026-01-10',
      reminderDate: null,
      deadlineDate: null,
      isTentative: false,
      ownerRole: null,
      recurrenceRule: null,
      notes: null,
    };
    const items: PlanningItem[] = [
      base,
      { ...base, id: '2', stream: 'release', processArea: 'EXTERNAL', title: 'B' },
    ];
    expect(filterAnnualItems(items, { area: 'HR', stream: null }).map((i) => i.id)).toEqual(['1']);
    expect(filterAnnualItems(items, { area: null, stream: 'release' }).map((i) => i.id)).toEqual(['2']);
  });
});

describe('wheelGeometry', () => {
  it('handles leap years and maps dates cleanly around the 12-o-clock circle', () => {
    expect(daysInYear(2026)).toBe(365);
    expect(daysInYear(2028)).toBe(366);
    expect(dateToAngle('2026-01-01', 2026, false)).toBe(0);
    expect(dateToAngle('2026-12-31', 2026, true)).toBeCloseTo(TAU, 6);

    // 12 o'clock is (cx, cy - r); 3 o'clock (π/2) is (cx + r, cy)
    const top = polarToCartesian(100, 100, 50, 0);
    expect(top.x).toBeCloseTo(100, 5);
    expect(top.y).toBeCloseTo(50, 5);
    const right = polarToCartesian(100, 100, 50, Math.PI / 2);
    expect(right.x).toBeCloseTo(150, 5);
    expect(right.y).toBeCloseTo(100, 5);

    const path = describeAnnularSector(100, 100, 30, 50, 0, Math.PI / 2);
    expect(path).toContain('M 100.00 50.00');
    expect(path).toContain('A 50.00 50.00 0 0 1 150.00 100.00');
    expect(path).toContain('Z');
  });

  it('clips multi-year spans and packs overlapping periods into distinct lanes', () => {
    const packed = packYearSpans(
      [
        { id: 'q1', startDate: '2026-01-12', endDate: '2026-03-27' },
        { id: 'sal', startDate: '2026-02-02', endDate: '2026-03-31' },
        { id: 'xmas', startDate: '2026-12-21', endDate: '2027-01-06' },
        { id: 'next', startDate: '2027-02-01', endDate: '2027-02-10' },
      ],
      2026,
    );
    expect(packed.placed.map((p) => p.item.id)).toEqual(['q1', 'sal', 'xmas']);
    expect(packed.laneCount).toBe(2);
    expect(packed.placed[0]!.lane).toBe(0);
    expect(packed.placed[1]!.lane).toBe(1);
    expect(packed.placed[2]!.clippedEnd).toBe(true);
    expect(packed.placed[2]!.endDay).toBe(364);

    const sameStart = packYearSpans(
      [
        { id: 'short', startDate: '2026-04-01', endDate: '2026-04-03' },
        { id: 'long', startDate: '2026-04-01', endDate: '2026-04-20' },
      ],
      2026,
    );
    expect(sameStart.placed.map((p) => p.item.id)).toEqual(['long', 'short']);
  });

  it('computes neutral capacity share and preserves engine-only finding severity (K5)', () => {
    const weeks: WeeklyCapacity[] = [
      {
        week: '2026-W49',
        weekStart: '2026-11-30',
        workdays: ['2026-11-30', '2026-12-01'],
        roles: [
          { role: 'Developer', total: 10, confirmed: 8, worstCase: 6, minConfirmed: 8, minWorstCase: 6 },
          { role: 'Infra', total: 2, confirmed: 2, worstCase: 2, minConfirmed: 2, minWorstCase: 2 },
        ],
        teams: [],
      },
      {
        week: '2026-W52',
        weekStart: '2026-12-21',
        workdays: [],
        roles: [],
        teams: [],
      },
    ];
    const findings: Finding[] = [
      {
        id: 'f1',
        rule: 'role_floor_breach',
        severity: 'error',
        date: '2026-12-01',
        details: {
          role: 'Developer',
          floor: 9,
          floorKind: 'deploy_day',
          availability: { role: 'Developer', total: 10, confirmed: 8, worstCase: 6 },
        },
      },
    ];
    const summaries = buildWeekHeatSummaries(weeks, findings, 2026);
    expect(summaries[0]!.confirmedShare).toBeCloseTo(10 / 12, 4);
    expect(summaries[0]!.worstCaseShare).toBeCloseTo(8 / 12, 4);
    expect(summaries[0]!.findingCount).toBe(1);
    expect(summaries[0]!.worstSeverity).toBe('error');
    // Closed week (no operational workdays) reports null share, never 0%.
    expect(summaries[1]!.confirmedShare).toBeNull();
    expect(summaries[1]!.worstSeverity).toBeNull();
  });

  it('inverts heatFill so 100 % availability is pure white and heavier absence deepens cool slate', () => {
    expect(heatFill(null)).toBe('#f8fafc');
    expect(heatFill(1)).toBe('#ffffff');
    expect(heatFill(1.2)).toBe('#ffffff');

    const slightAbsence = heatFill(0.8);
    const heavyAbsence = heatFill(0.2);
    const fullAbsence = heatFill(0);
    expect(slightAbsence).toMatch(/^rgba\(100, 116, 139, 0\.\d+\)$/);
    expect(heavyAbsence).toMatch(/^rgba\(100, 116, 139, 0\.\d+\)$/);
    expect(fullAbsence).toBe('rgba(100, 116, 139, 0.440)');

    const alphaOf = (rgba: string) => Number(rgba.match(/, (0\.\d+)\)/)?.[1]);
    expect(alphaOf(heavyAbsence)).toBeGreaterThan(alphaOf(slightAbsence));
    expect(alphaOf(fullAbsence)).toBeGreaterThan(alphaOf(heavyAbsence));
  });

  it('projects reminder->deadline arcs inside the displayed year', () => {
    expect(
      reminderDeadlineInYear({ reminderDate: '2026-02-16', deadlineDate: '2026-03-02' }, 2026),
    ).toEqual({
      reminderDate: '2026-02-16',
      deadlineDate: '2026-03-02',
      arcStart: '2026-02-16',
      arcEnd: '2026-03-02',
    });
    expect(
      reminderDeadlineInYear({ reminderDate: '2026-12-20', deadlineDate: '2027-01-10' }, 2026),
    ).toEqual({
      reminderDate: '2026-12-20',
      deadlineDate: null,
      arcStart: '2026-12-20',
      arcEnd: '2026-12-31',
    });
    expect(
      reminderDeadlineInYear({ reminderDate: '2027-02-15', deadlineDate: '2027-03-01' }, 2026),
    ).toBeNull();
  });
});
