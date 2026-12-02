import { describe, expect, it } from 'vitest';
import { WorkspaceBuilder } from './__fixtures__/workspace.js';
import {
  aggregateWeekly,
  CapacityIndex,
  computeDailyCapacity,
  dominantAbsence,
  type UnavailabilityReason,
} from './availability.js';
import type { AbsenceStatus } from '../types.js';
import {
  addDays,
  daysBetween,
  eachDay,
  isoWeekLabel,
  isoWeekStart,
  parseIsoDate,
  todayInTimeZone,
} from './dates.js';

describe('dates', () => {
  it('rejects impossible dates instead of rolling them over', () => {
    expect(() => parseIsoDate('2026-02-30')).toThrow(RangeError);
    expect(() => parseIsoDate('2026-2-3')).toThrow(RangeError);
  });

  it('does arithmetic across month, year and DST boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30'); // EU DST change on 2026-03-29
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365);
    expect(eachDay('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    expect(eachDay('2026-12-02', '2026-12-01')).toEqual([]);
  });

  it('labels ISO weeks whose week-year differs from the calendar year', () => {
    expect(isoWeekLabel('2026-12-08')).toBe('2026-W50');
    expect(isoWeekLabel('2027-01-01')).toBe('2026-W53');
    expect(isoWeekLabel('2027-01-04')).toBe('2027-W01');
    expect(isoWeekLabel('2021-01-03')).toBe('2020-W53');
    expect(isoWeekStart('2027-01-03')).toBe('2026-12-28');
  });

  it('reads today in the given timezone, not UTC', () => {
    // 23:30 UTC on 30 Nov is already 1 Dec in Stockholm.
    const now = new Date('2026-11-30T23:30:00Z');
    expect(todayInTimeZone(now, 'Europe/Stockholm')).toBe('2026-12-01');
    expect(todayInTimeZone(now, 'UTC')).toBe('2026-11-30');
  });
});

describe('person availability (F4.1: typed absence statuses)', () => {
  const b = new WorkspaceBuilder();
  b.calendar('SE');
  b.person('conf', 'Developer');
  b.person('prelim', 'Developer');
  b.person('half', 'Developer');
  b.person('parental', 'Developer');
  b.person('other', 'Developer');
  b.person('half-and-prelim', 'Developer');
  b.person('free', 'Developer');
  b.absence('conf', '2026-12-08', '2026-12-08', 'confirmed');
  b.absence('prelim', '2026-12-08', '2026-12-08', 'preliminary');
  b.absence('half', '2026-12-08', '2026-12-08', 'half_day');
  b.absence('parental', '2026-10-01', '2027-01-31', 'parental_leave');
  b.absence('other', '2026-12-08', '2026-12-08', 'other_leave');
  b.absence('half-and-prelim', '2026-12-08', '2026-12-08', 'half_day');
  b.absence('half-and-prelim', '2026-12-07', '2026-12-09', 'preliminary');
  const index = new CapacityIndex(b.build());
  const av = (p: string) => index.personAvailability(p, '2026-12-08');

  it('weights each status as the plan specifies (§4.3)', () => {
    expect(av('conf')).toEqual({ confirmed: 0, worstCase: 0 });
    expect(av('prelim')).toEqual({ confirmed: 1, worstCase: 0 });
    expect(av('half')).toEqual({ confirmed: 0.5, worstCase: 0.5 });
    expect(av('parental')).toEqual({ confirmed: 0, worstCase: 0 });
    expect(av('other')).toEqual({ confirmed: 0, worstCase: 0 });
    expect(av('free')).toEqual({ confirmed: 1, worstCase: 1 });
  });

  it('never counts overlapping records as more than a whole day', () => {
    expect(av('half-and-prelim')).toEqual({ confirmed: 0.5, worstCase: 0 });
    expect(index.personDay('half-and-prelim', '2026-12-08').reasons).toHaveLength(2);
  });

  it('applies an absence only inside its range', () => {
    expect(index.personAvailability('conf', '2026-12-07')).toEqual({ confirmed: 1, worstCase: 1 });
    expect(index.personAvailability('conf', '2026-12-09')).toEqual({ confirmed: 1, worstCase: 1 });
  });
});

describe('country calendars (F5: foreign holidays without manual vacation cells)', () => {
  const b = new WorkspaceBuilder();
  b.calendar('SE', [
    ['2026-12-24', '2026-12-24', 'Christmas Eve'],
    ['2026-10-26', '2026-10-30', 'Autumn Break', 'school_break'],
    ['2026-05-15', '2026-05-15', 'Ascension Bridge', 'company_bridge'],
  ]);
  b.calendar('DE', [['2026-02-16', '2026-02-16', 'Rosenmontag']]);
  b.person('se', 'Developer');
  b.person('de', 'Developer', [], { calendar: 'cal-DE' });
  const index = new CapacityIndex(b.build());

  it("marks a person away on their own country's public holiday only", () => {
    expect(index.personAvailability('de', '2026-02-16').confirmed).toBe(0);
    expect(index.personAvailability('se', '2026-02-16').confirmed).toBe(1);
    expect(index.personAvailability('se', '2026-12-24').confirmed).toBe(0);
    expect(index.personAvailability('de', '2026-12-24').confirmed).toBe(1);
    expect(index.personDay('de', '2026-02-16').reasons).toEqual([
      { kind: 'holiday', holidayKind: 'public_holiday', name: 'Rosenmontag', calendarCode: 'DE' },
    ]);
  });

  it('treats company bridge days as away and school breaks as informational', () => {
    expect(index.personAvailability('se', '2026-05-15').confirmed).toBe(0);
    expect(index.personAvailability('se', '2026-10-27').confirmed).toBe(1);
  });

  it('closes the operations day on its own red days, but not on school breaks', () => {
    expect(index.operationsDay('2026-12-24').isOperationalWorkday).toBe(false);
    expect(index.operationsDay('2026-10-27')).toMatchObject({
      isOperationalWorkday: true,
      holidays: [{ name: 'Autumn Break', kind: 'school_break' }],
    });
    expect(index.operationsDay('2026-02-16').isOperationalWorkday).toBe(true); // DE only
    expect(index.operationsDay('2026-12-12').isOperationalWorkday).toBe(false); // Saturday
  });
});

describe('team and role capacity (F4.2, F4.3)', () => {
  const b = new WorkspaceBuilder();
  b.calendar('SE');
  b.team('plat', { minDevsOnDeploy: 2 });
  b.team('otd');
  b.person('dev-a', 'Developer', [['plat', 1]]);
  b.person('dev-b', 'Developer', [['plat', 1]]);
  b.person('dev-split', 'Developer', [['plat', 0.5], ['otd', 0.5]]);
  b.person('po', 'PO', [['plat', 1]]);
  b.person('mgr', 'Manager'); // no team
  b.person('gone', 'Developer', [['plat', 1]], { active: false });
  b.person('dev-elsewhere', 'Developer', [['otd', 1]]);
  b.absence('dev-a', '2026-12-08', '2026-12-08', 'confirmed');
  b.absence('dev-split', '2026-12-08', '2026-12-08', 'preliminary');
  b.absence('mgr', '2026-12-08', '2026-12-08', 'half_day');
  const index = new CapacityIndex(b.build());

  it('weights split members into each team and separates developers', () => {
    expect(index.teamDay('plat', '2026-12-08')).toEqual({
      teamId: 'plat',
      all: { total: 3.5, confirmed: 2.5, worstCase: 2 },
      developers: { total: 2.5, confirmed: 1.5, worstCase: 1 },
    });
    expect(index.teamDay('otd', '2026-12-08').developers).toEqual({
      total: 1.5,
      confirmed: 1.5,
      worstCase: 1,
    });
  });

  it('shows a team short while the global role total looks healthy (F4.2)', () => {
    const plat = index.teamDay('plat', '2026-12-08').developers;
    const global = index.roleDay('Developer', '2026-12-08');
    expect(plat.confirmed).toBeLessThan(2);
    expect(global).toEqual({ role: 'Developer', total: 4, confirmed: 3, worstCase: 2 });
  });

  it('counts people with no team in their role, and never counts inactive people', () => {
    expect(index.roleDay('Manager', '2026-12-08')).toEqual({
      role: 'Manager',
      total: 1,
      confirmed: 0.5,
      worstCase: 0.5,
    });
    expect(index.roles()).toEqual(['Developer', 'Manager', 'PO']);
  });

  it('keeps summed fractional weights free of float noise', () => {
    const b2 = new WorkspaceBuilder();
    b2.calendar('SE');
    b2.team('t');
    for (const id of ['a', 'b', 'c']) b2.person(id, 'Developer', [['t', 0.1]]);
    b2.person('d', 'Developer', [['t', 0.2]]);
    const cap = new CapacityIndex(b2.build()).teamDay('t', '2026-12-08').developers;
    expect(cap.total).toBe(0.5);
  });
});

describe('daily and weekly series (F2: no date ceiling)', () => {
  const b = new WorkspaceBuilder();
  b.calendar('SE', [['2028-06-06', '2028-06-06', 'National Day']]);
  b.team('plat');
  b.person('a', 'Infra', [['plat', 1]]);
  b.person('b', 'Infra', [['plat', 1]]);
  b.absence('a', '2028-06-05', '2028-06-05', 'confirmed');
  b.absence('b', '2028-06-07', '2028-06-07', 'preliminary');
  const index = new CapacityIndex(b.build());

  it('computes days far beyond the workbook\'s 2027-09-21 AAA column ceiling', () => {
    const days = computeDailyCapacity(index, '2028-06-05', '2028-06-11');
    expect(days).toHaveLength(7);
    expect(days[0]!.roles).toEqual([{ role: 'Infra', total: 2, confirmed: 1, worstCase: 1 }]);
    expect(days[1]!.operations.isOperationalWorkday).toBe(false);
  });

  it('rolls weeks up over operational workdays only, with the bottleneck day', () => {
    const [week] = aggregateWeekly(computeDailyCapacity(index, '2028-06-05', '2028-06-11'));
    expect(week!.week).toBe('2028-W23');
    expect(week!.workdays).toEqual(['2028-06-05', '2028-06-07', '2028-06-08', '2028-06-09']);
    expect(week!.roles[0]).toEqual({
      role: 'Infra',
      total: 2,
      confirmed: 1.75,
      worstCase: 1.5,
      minConfirmed: 1,
      minWorstCase: 1,
    });
  });

  it('reports a week without workdays as empty rather than zero capacity', () => {
    const weeks = aggregateWeekly(computeDailyCapacity(index, '2028-06-10', '2028-06-11'));
    expect(weeks).toEqual([
      { week: '2028-W23', weekStart: '2028-06-05', workdays: [], roles: [], teams: [] },
    ]);
  });
});

describe('dominantAbsence', () => {
  const a = (absenceId: string, status: AbsenceStatus): UnavailabilityReason => ({ kind: 'absence', absenceId, status });
  const holiday: UnavailabilityReason = { kind: 'holiday', holidayKind: 'public_holiday', name: 'X', calendarCode: 'SE' };

  it('picks the record personDay counts most, not the first one listed', () => {
    expect(dominantAbsence([holiday, a('p', 'preliminary'), a('h', 'half_day'), a('c', 'confirmed')])?.absenceId).toBe('c');
    expect(dominantAbsence([a('p', 'preliminary'), a('h', 'half_day')])?.absenceId).toBe('h');
  });

  it('keeps the earlier of two equal records, and returns nothing without an absence', () => {
    expect(dominantAbsence([a('c1', 'confirmed'), a('c2', 'parental_leave')])?.absenceId).toBe('c1');
    expect(dominantAbsence([holiday])).toBeUndefined();
  });
});

describe('high-cardinality capacity indexing (OWASP DoS regression)', () => {
  it('computes 731 days across 2,000 people, 200 roles and 50 teams without O(P*(R+T)*D) blowup', () => {
    const b = new WorkspaceBuilder();
    b.calendar('SE', [['2026-12-24', '2026-12-26', 'Christmas']]);
    for (let t = 0; t < 50; t++) b.team(`team-${t}`);
    for (let i = 0; i < 2000; i++) {
      b.person(`p-${i}`, `Role-${i % 200}`, [
        [`team-${i % 50}`, 0.5],
        [`team-${(i + 1) % 50}`, 0.5],
      ]);
      if (i % 4 === 0) {
        b.absence(`p-${i}`, '2026-07-06', '2026-07-24', 'confirmed');
      }
    }
    const ws = b.build();
    const t0 = performance.now();
    const index = new CapacityIndex(ws);
    const days = computeDailyCapacity(index, '2026-01-01', '2027-12-31');
    const elapsedMs = performance.now() - t0;

    expect(days).toHaveLength(730);
    expect(days[0]!.roles).toHaveLength(200);
    expect(days[0]!.teams).toHaveLength(50);
    // Unindexed O(P*(R+T)*D) does ~365M scans (several seconds); pre-indexed O((P+R+T)*D) runs in ~80-150ms.
    expect(elapsedMs).toBeLessThan(1000);
  });
});
