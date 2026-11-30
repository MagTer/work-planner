import { describe, expect, it } from 'vitest';
import { WorkspaceBuilder } from './__fixtures__/workspace.js';
import { CapacityIndex } from './availability.js';
import { evaluateFindings, type Finding } from './rules.js';

const TODAY = '2026-11-30';

function run(b: WorkspaceBuilder, from = '2026-11-30', to = '2027-01-31', today = TODAY) {
  return evaluateFindings(new CapacityIndex(b.build()), { from, to, today });
}

function only<R extends Finding['rule']>(findings: Finding[], rule: R) {
  return findings.filter((f): f is Extract<Finding, { rule: R }> => f.rule === rule);
}

function platformTeam() {
  const b = new WorkspaceBuilder();
  b.calendar('SE', [
    ['2026-12-24', '2026-12-24', 'Christmas Eve'],
    ['2026-12-29', '2026-12-29', 'Bridge day', 'company_bridge'],
    ['2026-12-21', '2027-01-06', 'Christmas school break', 'school_break'],
  ]);
  b.calendar('DE', [['2026-12-16', '2026-12-16', 'Regional holiday']]);
  b.team('plat', { minDevsOnDeploy: 2 });
  b.team('otd');
  b.person('lead', 'Developer', [['plat', 1]]);
  b.person('dev-2', 'Developer', [['plat', 1]]);
  b.person('dev-3', 'Developer', [['plat', 1]], { calendar: 'cal-DE' });
  b.person('dev-split', 'Developer', [['plat', 0.5], ['otd', 0.5]]);
  return b;
}

describe('deploy_team_low_capacity (R4.1)', () => {
  it('warns when only the worst case drops below the floor, with both numbers', () => {
    const b = platformTeam();
    b.absence('lead', '2026-12-08', '2026-12-08', 'confirmed');
    b.absence('dev-2', '2026-12-08', '2026-12-09', 'preliminary');
    b.slot('2026-12-08', 'deploy', 'plat', 'dev-3');
    const [f] = only(run(b).findings, 'deploy_team_low_capacity');
    expect(f).toMatchObject({
      severity: 'warning',
      date: '2026-12-08',
      details: {
        reason: 'below_min_devs',
        teamId: 'plat',
        minDevsOnDeploy: 2,
        developers: { total: 3.5, confirmed: 2.5, worstCase: 1.5 },
      },
    });
  });

  it('errors when confirmed availability is already below the floor', () => {
    const b = platformTeam();
    b.absence('lead', '2026-12-08', '2026-12-08', 'confirmed');
    b.absence('dev-2', '2026-12-08', '2026-12-08', 'confirmed');
    b.slot('2026-12-08', 'bugfix_only', 'plat', 'dev-3');
    expect(only(run(b).findings, 'deploy_team_low_capacity')[0]?.severity).toBe('error');
  });

  it('judges the lead team, not the organisation (F4.2)', () => {
    const b = platformTeam();
    for (let i = 0; i < 10; i++) b.person(`elsewhere-${i}`, 'Developer', [['otd', 1]]);
    b.absence('lead', '2026-12-08', '2026-12-08', 'confirmed');
    b.absence('dev-2', '2026-12-08', '2026-12-08', 'confirmed');
    b.slot('2026-12-08', 'deploy', 'plat', 'dev-3');
    expect(only(run(b).findings, 'deploy_team_low_capacity')).toHaveLength(1);
  });

  it('flags a shipping slot without a lead team as unknown capacity', () => {
    const b = platformTeam();
    b.slot('2026-12-08', 'deploy', null, null);
    expect(only(run(b).findings, 'deploy_team_low_capacity')[0]).toMatchObject({
      severity: 'warning',
      details: { reason: 'lead_team_unassigned' },
    });
  });

  it('ignores slots that do not ship and teams with no floor', () => {
    const b = platformTeam();
    b.absence('lead', '2026-12-01', '2026-12-31', 'confirmed');
    b.absence('dev-2', '2026-12-01', '2026-12-31', 'confirmed');
    b.slot('2026-12-08', 'freeze', 'plat');
    b.slot('2026-12-15', 'no_deploy', 'plat');
    b.slot('2026-12-01', 'deploy', 'otd', 'dev-split');
    expect(only(run(b).findings, 'deploy_team_low_capacity')).toEqual([]);
  });
});

describe('role_floor_breach (R4.2, F2)', () => {
  function supportDesk() {
    const b = platformTeam();
    b.person('sup-1', 'Support');
    b.person('sup-2', 'Support');
    b.person('inf-1', 'Infra');
    b.person('inf-2', 'Infra');
    b.person('inf-3', 'Infra');
    b.roleRule('Support', 1, 1).roleRule('Infra', 2, 3);
    return b;
  }

  it('errors on a confirmed breach and warns on a worst-case one', () => {
    const b = supportDesk();
    b.absence('sup-1', '2026-12-15', '2026-12-16', 'confirmed');
    b.absence('sup-2', '2026-12-15', '2026-12-16', 'confirmed');
    b.absence('inf-1', '2026-12-16', '2026-12-16', 'preliminary');
    b.absence('inf-2', '2026-12-16', '2026-12-16', 'preliminary');
    const f = only(run(b, '2026-12-14', '2026-12-18').findings, 'role_floor_breach');
    expect(f.map((x) => [x.date, x.severity, x.details])).toEqual([
      ['2026-12-15', 'error', expect.objectContaining({ role: 'Support', floor: 1 })],
      ['2026-12-16', 'error', expect.objectContaining({ role: 'Support' })],
      ['2026-12-16', 'warning', expect.objectContaining({ role: 'Infra', floor: 2 })],
    ]);
  });

  it('raises the floor to the deploy-day minimum on an active deploy day', () => {
    const b = supportDesk();
    b.absence('inf-1', '2026-12-08', '2026-12-09', 'confirmed');
    b.slot('2026-12-08', 'deploy', 'plat', 'dev-2');
    b.slot('2026-12-09', 'freeze', 'plat');
    const f = only(run(b, '2026-12-07', '2026-12-11').findings, 'role_floor_breach');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      date: '2026-12-08',
      severity: 'error',
      details: { role: 'Infra', floor: 3, floorKind: 'deploy_day' },
    });
  });

  it('does not judge weekends or operations red days, unless something deploys', () => {
    const b = supportDesk();
    b.absence('sup-1', '2026-12-19', '2026-12-31', 'confirmed');
    b.absence('sup-2', '2026-12-19', '2026-12-31', 'confirmed');
    b.slot('2026-12-29', 'deploy', 'plat', 'dev-2'); // on the bridge day
    const dates = only(run(b, '2026-12-19', '2026-12-31').findings, 'role_floor_breach').map(
      (x) => x.date,
    );
    expect(dates).not.toContain('2026-12-19'); // Saturday
    expect(dates).not.toContain('2026-12-24'); // Christmas Eve
    expect(dates).toContain('2026-12-29'); // bridge day, but a deploy is planned
    expect(dates).toContain('2026-12-21'); // school break is still a workday
  });

  it('computes floors far past the workbook ceiling of 2027-09-21 (F2)', () => {
    const b = supportDesk();
    b.absence('sup-1', '2028-04-25', '2028-04-26', 'confirmed');
    b.absence('sup-2', '2028-04-26', '2028-04-26', 'confirmed');
    const f = only(run(b, '2028-04-24', '2028-04-28').findings, 'role_floor_breach');
    expect(f.map((x) => x.date)).toEqual(['2028-04-26']);
  });
});

describe('deploy_lead_missing_or_absent (R4.3, F5)', () => {
  it('flags an unassigned lead inside the horizon and nothing outside it', () => {
    const b = platformTeam();
    b.slot('2026-12-15', 'deploy', 'plat', null);
    b.slot('2027-01-12', 'deploy', 'plat', null); // 43 days out
    b.slot('2026-11-24', 'deploy', 'plat', null); // past
    const f = only(run(b, '2026-11-01', '2027-01-31').findings, 'deploy_lead_missing_or_absent');
    expect(f.map((x) => [x.date, x.severity, x.details.problems])).toEqual([
      ['2026-12-15', 'error', ['unassigned']],
    ]);
  });

  it('flags a lead away on the follow-up day through their country calendar', () => {
    const b = platformTeam();
    b.slot('2026-12-15', 'deploy', 'plat', 'dev-3'); // DE holiday on 2026-12-16
    const [f] = only(run(b).findings, 'deploy_lead_missing_or_absent');
    expect(f).toMatchObject({ severity: 'error', details: { problems: ['lead_unavailable'] } });
  });

  it('warns about a preliminary absence and a lead outside the lead team', () => {
    const b = platformTeam();
    b.person('outsider', 'Developer', [['otd', 1]]);
    b.absence('outsider', '2026-12-08', '2026-12-08', 'preliminary');
    b.slot('2026-12-08', 'deploy', 'plat', 'outsider');
    const [f] = only(run(b).findings, 'deploy_lead_missing_or_absent');
    expect(f).toMatchObject({
      severity: 'warning',
      details: { problems: ['lead_not_in_team', 'lead_limited'] },
    });
  });

  it('judges the lead on frozen and no-deploy weeks too (operator 2026-11-30: dev/test still ships)', () => {
    const b = platformTeam();
    b.absence('lead', '2026-12-22', '2026-12-22', 'confirmed');
    b.slot('2026-12-22', 'freeze', 'plat', 'lead');
    b.slot('2026-12-15', 'no_deploy', 'plat', null);
    const f = only(run(b).findings, 'deploy_lead_missing_or_absent');
    expect(f.map((x) => [x.date, x.details.status, x.details.problems])).toEqual([
      ['2026-12-15', 'no_deploy', ['unassigned']],
      ['2026-12-22', 'freeze', ['lead_unavailable']],
    ]);
    // Capacity and collisions still judge shipping slots only.
    expect(only(run(b).findings, 'deploy_team_low_capacity')).toEqual([]);
  });

  it('errors on an inactive lead, and stays quiet for an available one', () => {
    const b = platformTeam();
    b.person('left', 'Developer', [['plat', 1]], { active: false });
    b.slot('2026-12-08', 'deploy', 'plat', 'left');
    b.slot('2026-12-01', 'deploy', 'plat', 'lead');
    const f = only(run(b).findings, 'deploy_lead_missing_or_absent');
    expect(f.map((x) => [x.date, x.details.problems])).toEqual([['2026-12-08', ['lead_inactive']]]);
  });
});

describe('deploy_event_collision (R4.4, F3)', () => {
  it('reports every event on the same day, not only the first', () => {
    const b = platformTeam();
    b.slot('2026-12-01', 'deploy', 'plat', 'lead');
    b.item('release', 'Platform release', '2026-12-01', '2026-12-02');
    b.item('impacting_event', 'Offsite', '2026-12-01', '2026-12-01');
    b.item('demo', 'Demo', '2026-12-01', '2026-12-01');
    b.item('hr', 'Review cycle', '2026-11-01', '2026-12-31');
    const f = only(run(b).findings, 'deploy_event_collision');
    expect(f.map((x) => [x.severity, 'item' in x.details ? x.details.item.title : null])).toEqual(
      expect.arrayContaining([
        ['warning', 'Offsite'],
        ['warning', 'Platform release'],
      ]),
    );
    expect(f).toHaveLength(2);
  });

  it('catches a deploy inside a multi-day span, not only on its first day', () => {
    const b = platformTeam();
    b.slot('2026-12-08', 'deploy', 'plat', 'lead');
    b.item('impacting_event', 'Innovation Week', '2026-12-07', '2026-12-10');
    expect(only(run(b).findings, 'deploy_event_collision')).toHaveLength(1);
  });

  it('errors on an operations red day, but not on a school break', () => {
    const b = platformTeam();
    b.slot('2026-12-24', 'bugfix_only', 'plat', 'lead');
    b.slot('2026-12-22', 'deploy', 'plat', 'lead');
    const f = only(run(b).findings, 'deploy_event_collision');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      date: '2026-12-24',
      severity: 'error',
      details: { reason: 'operations_holiday', holiday: { name: 'Christmas Eve' } },
    });
  });

  it('errors on a full deploy in a freeze window but accepts bugfix_only there', () => {
    const b = platformTeam();
    b.item('freeze_window', 'Christmas freeze', '2026-12-21', '2027-01-06');
    b.item('freeze_window', 'Maybe freeze', '2027-01-11', '2027-01-15', { isTentative: true });
    b.slot('2026-12-22', 'deploy', 'plat', 'lead');
    b.slot('2026-12-29', 'bugfix_only', 'plat', 'lead');
    b.slot('2027-01-05', 'freeze', 'plat');
    b.slot('2027-01-12', 'deploy', 'plat', 'lead');
    const f = only(run(b).findings, 'deploy_event_collision').filter(
      (x) => x.details.reason === 'freeze_window',
    );
    expect(f.map((x) => [x.date, x.severity])).toEqual([
      ['2026-12-22', 'error'],
      ['2027-01-12', 'warning'],
    ]);
  });
});

describe('upcoming_reminder_or_deadline (R4.5, R5)', () => {
  it('surfaces each item while actionable, warning in the last week', () => {
    const b = platformTeam();
    b.item('hr', 'Active reminder', '2026-10-19', '2026-12-18', {
      reminderDate: '2026-11-16',
      deadlineDate: '2026-12-18',
    });
    b.item('release', 'Deadline close', '2026-12-01', '2026-12-02', {
      reminderDate: '2026-11-24',
      deadlineDate: '2026-12-01',
    });
    b.item('hr', 'Reminder not yet reached', '2027-01-11', '2027-03-26', {
      reminderDate: '2027-01-11',
      deadlineDate: '2027-03-26',
    });
    b.item('hr', 'Deadline passed', '2026-09-01', '2026-11-27', {
      reminderDate: '2026-09-01',
      deadlineDate: '2026-11-27',
    });
    b.item('hr', 'Deadline only, inside horizon', '2026-12-01', '2026-12-20', {
      deadlineDate: '2026-12-20',
    });
    b.item('hr', 'Deadline only, beyond horizon', '2027-02-01', '2027-02-20', {
      deadlineDate: '2027-02-20',
    });
    b.item('ceremony', 'Reminder only', '2026-11-01', '2026-12-05', { reminderDate: '2026-11-20' });
    b.item('demo', 'No dates', '2026-12-02', '2026-12-02');

    const f = only(run(b).findings, 'upcoming_reminder_or_deadline');
    const byTitle = Object.fromEntries(
      f.map((x) => [x.details.item.title, [x.severity, x.details.phase, x.details.daysToDeadline]]),
    );
    expect(byTitle).toEqual({
      'Active reminder': ['info', 'reminder_active', 18],
      'Deadline close': ['warning', 'deadline_approaching', 1],
      'Deadline only, inside horizon': ['info', 'reminder_active', 20],
      'Reminder only': ['info', 'reminder_active', null],
    });
  });

  it('judges reminders on today regardless of the requested range', () => {
    const b = platformTeam();
    b.item('hr', 'Now', '2026-11-01', '2026-12-18', {
      reminderDate: '2026-11-16',
      deadlineDate: '2026-12-18',
    });
    expect(only(run(b, '2027-06-01', '2027-06-30').findings, 'upcoming_reminder_or_deadline')).toHaveLength(1);
  });
});

describe('evaluateFindings', () => {
  it('is deterministic, sorted and counted', () => {
    const b = platformTeam();
    b.absence('lead', '2026-12-08', '2026-12-08', 'confirmed');
    b.slot('2026-12-08', 'deploy', 'plat', 'lead');
    b.slot('2026-12-01', 'deploy', 'plat', null);
    b.item('impacting_event', 'Innovation Week', '2026-12-07', '2026-12-10');
    const ws = b.build();
    const a = evaluateFindings(new CapacityIndex(ws), { from: '2026-11-30', to: '2026-12-31', today: TODAY });
    const c = evaluateFindings(new CapacityIndex(structuredClone(ws)), {
      from: '2026-11-30',
      to: '2026-12-31',
      today: TODAY,
    });
    expect(c).toEqual(a);
    expect(a.findings.map((f) => [f.date, f.severity, f.rule])).toEqual([
      ['2026-12-01', 'error', 'deploy_lead_missing_or_absent'],
      ['2026-12-08', 'error', 'deploy_lead_missing_or_absent'],
      ['2026-12-08', 'warning', 'deploy_event_collision'],
    ]);
    expect(a.counts.bySeverity).toEqual({ error: 2, warning: 1, info: 0 });
    expect(a.counts.byRule.deploy_lead_missing_or_absent).toBe(2);
    expect(a.unknowns).toEqual([]);
  });

  it('reports a missing operations calendar as unknown instead of passing silently', () => {
    const b = new WorkspaceBuilder();
    b.calendar('DE');
    const out = evaluateFindings(new CapacityIndex(b.build()), {
      from: '2026-12-01',
      to: '2026-12-31',
      today: TODAY,
    });
    expect(out.unknowns).toEqual([
      { check: 'operations_calendar', reason: 'calendar_not_found', calendarCode: 'SE' },
    ]);
  });
});
