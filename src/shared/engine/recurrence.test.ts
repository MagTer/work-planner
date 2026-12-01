import { describe, expect, it } from 'vitest';
import { createDeploySlotSchema, createPlanningItemSchema } from '../types.js';
import { WorkspaceBuilder } from './__fixtures__/workspace.js';
import {
  expandParsedRule,
  firstWeekdayOfMonth,
  lastWeekdayOfMonth,
  normalizeSeriesTitle,
  nthWeekdayOfMonth,
  parseRecurrenceRule,
  planYearBootstrap,
} from './recurrence.js';

describe('parseRecurrenceRule', () => {
  it('parses quarterly, month-range, first-weekday, monthly, biweekly and weekly rules', () => {
    expect(parseRecurrenceRule('ANNUAL:Q1')).toEqual({
      ok: true,
      rule: { kind: 'annual_range', startMonth: 1, endMonth: 3, canonical: 'ANNUAL:Q1' },
    });
    expect(parseRecurrenceRule('annual:feb-mar')).toEqual({
      ok: true,
      rule: { kind: 'annual_range', startMonth: 2, endMonth: 3, canonical: 'ANNUAL:FEB-MAR' },
    });
    expect(parseRecurrenceRule('ANNUAL:DEC-JAN')).toEqual({
      ok: true,
      rule: { kind: 'annual_range', startMonth: 12, endMonth: 1, canonical: 'ANNUAL:DEC-JAN' },
    });
    expect(parseRecurrenceRule('FIRST_WEEKDAY:03')).toEqual({
      ok: true,
      rule: { kind: 'first_weekday', month: 3, canonical: 'FIRST_WEEKDAY:03' },
    });
    expect(parseRecurrenceRule('FIRST_WEEKDAY:OCT')).toEqual({
      ok: true,
      rule: { kind: 'first_weekday', month: 10, canonical: 'FIRST_WEEKDAY:10' },
    });
    expect(parseRecurrenceRule('MONTHLY:LAST_WED')).toEqual({
      ok: true,
      rule: { kind: 'monthly_nth_weekday', ordinal: -1, dow: 3, canonical: 'MONTHLY:LAST_WED' },
    });
    expect(parseRecurrenceRule('MONTHLY:SECOND_THU')).toEqual({
      ok: true,
      rule: { kind: 'monthly_nth_weekday', ordinal: 2, dow: 4, canonical: 'MONTHLY:SECOND_THU' },
    });
    expect(parseRecurrenceRule('BIWEEKLY:FRI')).toEqual({
      ok: true,
      rule: { kind: 'biweekly', dow: 5, canonical: 'BIWEEKLY:FRI' },
    });
    expect(parseRecurrenceRule('WEEKLY:TUE')).toEqual({
      ok: true,
      rule: { kind: 'weekly', dow: 2, canonical: 'WEEKLY:TUE' },
    });
  });

  it('rejects empty and unrecognized rules without guessing', () => {
    expect(parseRecurrenceRule('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseRecurrenceRule(null)).toEqual({ ok: false, reason: 'empty' });
    expect(parseRecurrenceRule('ANNUAL:Q5')).toEqual({ ok: false, reason: 'unrecognized' });
    expect(parseRecurrenceRule('FIRST_WEEKDAY:13')).toEqual({ ok: false, reason: 'unrecognized' });
    expect(parseRecurrenceRule('EVERY_OTHER_MOON')).toEqual({ ok: false, reason: 'unrecognized' });
  });
});

describe('date helpers and expandParsedRule', () => {
  it('finds first and last weekday of a month including weekend edges and leap years', () => {
    // 2026-03-01 is Sunday -> first weekday is Monday 2026-03-02 (CoroPak Spring)
    expect(firstWeekdayOfMonth(2026, 3)).toBe('2026-03-02');
    // 2027-03-01 is Monday -> 2027-03-01
    expect(firstWeekdayOfMonth(2027, 3)).toBe('2027-03-01');
    // 2028-01-01 is Saturday -> Monday 2028-01-03
    expect(firstWeekdayOfMonth(2028, 1)).toBe('2028-01-03');
    // 2028 is a leap year; 2028-02-29 is Tuesday
    expect(lastWeekdayOfMonth(2028, 2)).toBe('2028-02-29');
    // 2026-05-31 is Sunday -> Friday 2026-05-29
    expect(lastWeekdayOfMonth(2026, 5)).toBe('2026-05-29');
  });

  it('finds nth and last weekday of a month', () => {
    expect(nthWeekdayOfMonth(2027, 1, -1, 3)).toBe('2027-01-27');
    expect(nthWeekdayOfMonth(2026, 12, 1, 4)).toBe('2026-12-03');
    expect(nthWeekdayOfMonth(2026, 12, 2, 4)).toBe('2026-12-10');
  });

  it('wraps DEC-JAN annual ranges into the following year', () => {
    const parsed = parseRecurrenceRule('ANNUAL:DEC-JAN');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(expandParsedRule(parsed.rule, 2027)).toEqual([
      { startDate: '2027-12-01', endDate: '2028-01-31' },
    ]);
  });

  it('aligns biweekly expansion to the anchor parity', () => {
    const parsed = parseRecurrenceRule('BIWEEKLY:FRI');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // 2026-12-04 is Friday; 2027-01-01 is 28 days later (even multiple of 14 -> same parity).
    const occs = expandParsedRule(parsed.rule, 2027, { anchorDate: '2026-12-04' });
    expect(occs[0]!.startDate).toBe('2027-01-01');
    expect(occs[1]!.startDate).toBe('2027-01-15');
    // Anchor on 2026-12-11 (21 days before 2027-01-01) -> shifts to 2027-01-08.
    const shifted = expandParsedRule(parsed.rule, 2027, { anchorDate: '2026-12-11' });
    expect(shifted[0]!.startDate).toBe('2027-01-08');
  });

  it('normalizes series titles across month suffixes and years', () => {
    expect(normalizeSeriesTitle('Monthly Demo & Retro — Jan')).toBe('monthly demo & retro');
    expect(normalizeSeriesTitle('Monthly Demo & Retro — Feb 2027')).toBe('monthly demo & retro');
    expect(normalizeSeriesTitle('CoroPak Spring Release')).toBe('coropak spring release');
    expect(normalizeSeriesTitle('CoroPak Spring Release 2027')).toBe('coropak spring release');
  });
});

describe('planYearBootstrap', () => {
  it('expands recurring items, preserves reminder/deadline offsets and skips existing occurrences', () => {
    const b = new WorkspaceBuilder();
    b.item('release', 'CoroPak Spring Release', '2026-03-02', '2026-03-03', {
      processArea: 'EXTERNAL',
      reminderDate: '2026-02-16',
      deadlineDate: '2026-03-02',
      recurrenceRule: 'FIRST_WEEKDAY:03',
    });
    b.item('release', 'CoroPak Spring Release 2027', '2027-03-01', '2027-03-02', {
      processArea: 'EXTERNAL',
      reminderDate: '2027-02-15',
      deadlineDate: '2027-03-01',
      recurrenceRule: 'FIRST_WEEKDAY:03',
    });
    b.item('release', 'CoroPak Autumn Release', '2026-10-01', '2026-10-02', {
      processArea: 'EXTERNAL',
      reminderDate: '2026-09-17',
      deadlineDate: '2026-10-01',
      recurrenceRule: 'FIRST_WEEKDAY:10',
    });
    b.item('demo', 'Monthly Demo & Retro — Jan 2027', '2027-01-27', '2027-01-27', {
      processArea: 'WEB',
      recurrenceRule: 'MONTHLY:LAST_WED',
    });
    b.item('hr', 'Salary Review Cycle', '2026-02-02', '2026-03-31', {
      processArea: 'HR',
      reminderDate: '2026-02-09',
      deadlineDate: '2026-03-20',
      recurrenceRule: 'ANNUAL:FEB-MAR',
    });
    const weirdId = b.item('ceremony', 'Weird Custom Rule', '2026-06-01', '2026-06-01', {
      processArea: 'HR',
      recurrenceRule: 'CUSTOM:SOLSTICE',
    });

    const ws = b.build();

    const plan2027 = planYearBootstrap(ws, {
      year: 2027,
      includePlanningItems: true,
      includeDeploySlots: false,
      deploysPerTeam: 4,
    });

    // Unrecognized rule is reported, never silently dropped.
    expect(plan2027.unrecognizedRules).toEqual([
      { itemId: weirdId, title: 'Weird Custom Rule', rule: 'CUSTOM:SOLSTICE' },
    ]);

    // CoroPak Spring 2027 and Jan 2027 Demo already exist -> 2 skipped.
    expect(plan2027.skippedExisting.planningItems).toBe(2);

    // CoroPak Autumn 2027: first weekday of Oct 2027 is Friday 2027-10-01, 2 days, reminder -14d.
    const autumn = plan2027.planningItemsToCreate.find((i) => i.title === 'CoroPak Autumn Release');
    expect(autumn).toMatchObject({
      startDate: '2027-10-01',
      endDate: '2027-10-02',
      reminderDate: '2027-09-17',
      deadlineDate: '2027-10-01',
    });

    // Salary Review Cycle: ANNUAL:FEB-MAR -> 2027-02-01..2027-03-31, reminder +7d, deadline -11d from end.
    const salary = plan2027.planningItemsToCreate.find((i) => i.title === 'Salary Review Cycle');
    expect(salary).toMatchObject({
      startDate: '2027-02-01',
      endDate: '2027-03-31',
      reminderDate: '2027-02-08',
      deadlineDate: '2027-03-20',
    });

    // Monthly Demo & Retro: 11 remaining months (Feb..Dec 2027).
    const demos = plan2027.planningItemsToCreate.filter((i) => i.stream === 'demo');
    expect(demos).toHaveLength(11);
    expect(demos[0]!.title).toBe('Monthly Demo & Retro — Feb 2027');
    expect(demos[10]!.title).toBe('Monthly Demo & Retro — Dec 2027');

    // Bootstrapping 2028 replaces the 2027 year token cleanly (and works repeatedly without regex /g bug).
    const plan2028 = planYearBootstrap(ws, {
      year: 2028,
      includePlanningItems: true,
      includeDeploySlots: false,
      deploysPerTeam: 4,
    });
    const spring2028 = plan2028.planningItemsToCreate.find((i) => i.recurrenceRule === 'FIRST_WEEKDAY:03');
    expect(spring2028?.title).toBe('CoroPak Spring Release 2028');
    expect(spring2028?.startDate).toBe('2028-03-01');
  });

  it('bootstraps missing Tuesday deploy slots and continues the 4-deploy rotation across years (I10)', () => {
    const b = new WorkspaceBuilder();
    const tA = b.team('t-alpha', { name: 'Alpha', rotationOrder: 1, participatesInDeployRotation: true });
    const tB = b.team('t-beta', { name: 'Beta', rotationOrder: 2, participatesInDeployRotation: true });
    // 3 slots at the end of 2026 for Alpha (including freeze slots, which count per I10)
    b.slot('2026-12-15', 'deploy', tA);
    b.slot('2026-12-22', 'freeze', tA);
    b.slot('2026-12-29', 'freeze', tA);

    const plan = planYearBootstrap(b.build(), {
      year: 2027,
      includePlanningItems: false,
      includeDeploySlots: true,
      deploysPerTeam: 4,
    });

    // 2027 has 52 Tuesdays (2027-01-05 .. 2027-12-28).
    expect(plan.deploySlotsToCreate).toHaveLength(52);
    expect(plan.deploySlotsToCreate[0]).toMatchObject({ deployDate: '2027-01-05', leadTeamId: tA });
    // Next 4 Tuesdays go to Beta
    expect(plan.deploySlotsToCreate[1]).toMatchObject({ deployDate: '2027-01-12', leadTeamId: tB });
    expect(plan.deploySlotsToCreate[4]).toMatchObject({ deployDate: '2027-02-02', leadTeamId: tB });
    // Then back to Alpha
    expect(plan.deploySlotsToCreate[5]).toMatchObject({ deployDate: '2027-02-09', leadTeamId: tA });
  });

  it('resyncs rotation cursor across existing mid-year manual shifts', () => {
    const b = new WorkspaceBuilder();
    const tA = b.team('t-alpha', { name: 'Alpha', rotationOrder: 1, participatesInDeployRotation: true });
    const tB = b.team('t-beta', { name: 'Beta', rotationOrder: 2, participatesInDeployRotation: true });
    b.slot('2026-12-29', 'deploy', tA);
    // Manual shift in Jan 2027 to Beta for 1 week
    b.slot('2027-01-05', 'deploy', tB);

    const plan = planYearBootstrap(b.build(), {
      year: 2027,
      includePlanningItems: false,
      includeDeploySlots: true,
      deploysPerTeam: 4,
    });

    expect(plan.skippedExisting.deploySlots).toBe(1);
    expect(plan.deploySlotsToCreate).toHaveLength(51);
    // Beta continues for 3 more weeks (Jan 12, 19, 26), then Alpha starts Feb 2.
    expect(plan.deploySlotsToCreate[0]).toMatchObject({ deployDate: '2027-01-12', leadTeamId: tB });
    expect(plan.deploySlotsToCreate[2]).toMatchObject({ deployDate: '2027-01-26', leadTeamId: tB });
    expect(plan.deploySlotsToCreate[3]).toMatchObject({ deployDate: '2027-02-02', leadTeamId: tA });
  });

  it('does not add a second Tuesday slot in a week whose deploy was moved to another weekday', () => {
    const b = new WorkspaceBuilder();
    const tA = b.team('t-alpha', { name: 'Alpha', rotationOrder: 1, participatesInDeployRotation: true });
    const tB = b.team('t-beta', { name: 'Beta', rotationOrder: 2, participatesInDeployRotation: true });
    // 2027-01-05 is Tuesday; deploy was moved to Wednesday 2027-01-06.
    b.slot('2026-12-29', 'deploy', tA); // turn 1 of Alpha
    b.slot('2027-01-06', 'deploy', tA); // Wednesday in W01 2027 -> turn 2 of Alpha

    const plan = planYearBootstrap(b.build(), {
      year: 2027,
      includePlanningItems: false,
      includeDeploySlots: true,
      deploysPerTeam: 4,
    });

    expect(plan.skippedExisting.deploySlots).toBe(1);
    expect(plan.deploySlotsToCreate).toHaveLength(51);
    // No slot created on 2027-01-05!
    expect(plan.deploySlotsToCreate.some((s) => s.deployDate === '2027-01-05')).toBe(false);
    // W02 (2027-01-12) is turn 3 of Alpha, W03 (2027-01-19) is turn 4, W04 (2027-01-26) switches to Beta.
    expect(plan.deploySlotsToCreate[0]).toMatchObject({ deployDate: '2027-01-12', leadTeamId: tA });
    expect(plan.deploySlotsToCreate[1]).toMatchObject({ deployDate: '2027-01-19', leadTeamId: tA });
    expect(plan.deploySlotsToCreate[2]).toMatchObject({ deployDate: '2027-01-26', leadTeamId: tB });
  });

  it('marks Tuesday operations-calendar holidays as no_deploy while still advancing rotation (I10)', () => {
    const b = new WorkspaceBuilder();
    b.calendar('SE', [['2028-12-26', '2028-12-26', 'Boxing Day', 'public_holiday'], ['2028-12-22', '2029-01-05', 'Winter break', 'school_break']]);
    const tA = b.team('t-alpha', { name: 'Alpha', rotationOrder: 1, participatesInDeployRotation: true });
    const tB = b.team('t-beta', { name: 'Beta', rotationOrder: 2, participatesInDeployRotation: true });
    b.slot('2027-12-28', 'deploy', tA);

    const plan = planYearBootstrap(b.build(), {
      year: 2028,
      includePlanningItems: false,
      includeDeploySlots: true,
      deploysPerTeam: 4,
    });

    const boxingDay = plan.deploySlotsToCreate.find((s) => s.deployDate === '2028-12-26');
    expect(boxingDay).toBeDefined();
    expect(boxingDay).toMatchObject({
      deployDate: '2028-12-26',
      status: 'no_deploy',
      comment: 'Boxing Day',
    });
    expect([tA, tB]).toContain(boxingDay!.leadTeamId);
  });

  it('shifts multi-year title ranges by delta instead of collapsing both years', () => {
    const b = new WorkspaceBuilder();
    b.item('hr', 'Plan 2026–2027', '2026-12-01', '2027-01-29', {
      processArea: 'HR',
      recurrenceRule: 'ANNUAL:DEC-JAN',
    });

    const plan = planYearBootstrap(b.build(), {
      year: 2028,
      includePlanningItems: true,
      includeDeploySlots: false,
      deploysPerTeam: 4,
    });

    expect(plan.planningItemsToCreate).toHaveLength(1);
    expect(plan.planningItemsToCreate[0]!.title).toBe('Plan 2028–2029');
    expect(plan.planningItemsToCreate[0]!.startDate).toBe('2028-12-01');
    expect(plan.planningItemsToCreate[0]!.endDate).toBe('2029-01-31');
  });

  it('shifts title years relative to the template start year even when the title names the next year', () => {
    const b = new WorkspaceBuilder();
    b.item('hr', 'Budget planning 2027', '2026-10-01', '2026-12-31', {
      processArea: 'HR',
      recurrenceRule: 'ANNUAL:Q4',
    });

    const plan2027 = planYearBootstrap(b.build(), {
      year: 2027,
      includePlanningItems: true,
      includeDeploySlots: false,
      deploysPerTeam: 4,
    });
    expect(plan2027.planningItemsToCreate[0]!.title).toBe('Budget planning 2028');

    const plan2028 = planYearBootstrap(b.build(), {
      year: 2028,
      includePlanningItems: true,
      includeDeploySlots: false,
      deploysPerTeam: 4,
    });
    expect(plan2028.planningItemsToCreate[0]!.title).toBe('Budget planning 2029');
  });

  it('keeps generated titles (<=160) and holiday comments (<=400) valid under write schemas', () => {
    const b = new WorkspaceBuilder();
    const longBase = 'X'.repeat(154); // "X...X — Jan" = 160 chars; adding " 2028" would be 165 without truncation
    b.item('demo', `${longBase} — Jan`, '2027-01-27', '2027-01-27', {
      processArea: 'WEB',
      recurrenceRule: 'MONTHLY:LAST_WED',
    });
    const longHol = 'H'.repeat(120);
    b.calendar('SE', [
      ['2028-12-26', '2028-12-26', `${longHol}1`, 'public_holiday'],
      ['2028-12-26', '2028-12-26', `${longHol}2`, 'public_holiday'],
      ['2028-12-26', '2028-12-26', `${longHol}3`, 'public_holiday'],
      ['2028-12-26', '2028-12-26', `${longHol}4`, 'public_holiday'],
    ]);

    const plan = planYearBootstrap(b.build(), {
      year: 2028,
      includePlanningItems: true,
      includeDeploySlots: true,
      deploysPerTeam: 4,
    });

    for (const it of plan.planningItemsToCreate) {
      expect(it.title.length).toBeLessThanOrEqual(160);
      expect(() => createPlanningItemSchema.parse(it)).not.toThrow();
    }
    const dec26 = plan.deploySlotsToCreate.find((s) => s.deployDate === '2028-12-26')!;
    expect(dec26.status).toBe('no_deploy');
    expect(dec26.comment!.length).toBe(400);
    for (const sl of plan.deploySlotsToCreate) {
      expect(() => createDeploySlotSchema.parse(sl)).not.toThrow();
    }
  });
});
