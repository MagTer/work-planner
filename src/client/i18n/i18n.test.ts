import { describe, expect, it } from 'vitest';
import { IMPORT_WARNING_CODES, type Finding, type ImportWarning } from '../../shared/index.js';
import { describeImportWarning } from './importWarnings.js';
import { en } from './en.js';
import { describeFinding } from './findings.js';
import { formatDate, formatMonthName, formatPercent, formatShortMonth, t } from './index.js';

const names = {
  team: (id: string | null) => (id === 't' ? 'Platform' : undefined),
  person: (id: string | null) => (id === 'p' ? 'Alex Example' : undefined),
};
const slot = { slotId: 's', deployDate: '2026-12-08', status: 'deploy' as const };
const base = { id: 'x', severity: 'warning' as const, date: '2026-12-08' };
const item = {
  id: 'i',
  title: 'Roadmap fusion #1',
  stream: 'impacting_event' as const,
  isTentative: true,
  startDate: '2026-12-07',
  endDate: '2026-12-09',
};

// One finding per rule and variant; every one must render with no placeholder left unfilled.
const findings: Finding[] = [
  {
    ...base,
    rule: 'deploy_team_low_capacity',
    details: {
      ...slot,
      reason: 'below_min_devs',
      teamId: 't',
      minDevsOnDeploy: 2,
      developers: { total: 4, confirmed: 1.5, worstCase: 1 },
      all: { total: 5, confirmed: 2, worstCase: 1 },
    },
  },
  { ...base, rule: 'deploy_team_low_capacity', details: { ...slot, reason: 'lead_team_unassigned' } },
  {
    ...base,
    rule: 'role_floor_breach',
    details: { role: 'Infra', floor: 2, floorKind: 'deploy_day', availability: { role: 'Infra', total: 4, confirmed: 1, worstCase: 1 } },
  },
  {
    ...base,
    rule: 'deploy_lead_missing_or_absent',
    details: { ...slot, leadTeamId: 't', leadPersonId: null, problems: ['unassigned'], coverage: null },
  },
  {
    ...base,
    rule: 'deploy_lead_missing_or_absent',
    details: { ...slot, leadTeamId: 't', leadPersonId: 'p', problems: ['lead_not_in_team', 'lead_unavailable'], coverage: null },
  },
  {
    ...base,
    rule: 'deploy_event_collision',
    details: { ...slot, reason: 'operations_holiday', holiday: { id: 'h', name: 'Christmas Eve', kind: 'public_holiday' } },
  },
  { ...base, rule: 'deploy_event_collision', details: { ...slot, reason: 'impacting_event', item } },
  { ...base, rule: 'deploy_event_collision', details: { ...slot, reason: 'freeze_window', item: { ...item, isTentative: false } } },
  {
    ...base,
    rule: 'upcoming_reminder_or_deadline',
    details: {
      phase: 'reminder_active',
      item: { ...item, processArea: 'HR', ownerRole: null, reminderDate: '2026-12-01', deadlineDate: '2026-12-20' },
      daysToDeadline: 12,
    },
  },
  {
    ...base,
    rule: 'upcoming_reminder_or_deadline',
    details: {
      phase: 'deadline_approaching',
      item: { ...item, processArea: 'HR', ownerRole: null, reminderDate: null, deadlineDate: '2026-12-10' },
      daysToDeadline: 2,
    },
  },
];

describe('describeFinding', () => {
  it('renders every rule and variant without an unfilled placeholder', () => {
    for (const f of findings) {
      const text = describeFinding(f, names);
      expect(text, f.rule).not.toMatch(/\{\w+\}/);
      expect(text.length).toBeGreaterThan(5);
    }
  });

  it('carries the engine’s numbers and names through unchanged', () => {
    expect(describeFinding(findings[0]!, names)).toBe(
      'Platform: 1.5 developers available (1 if preliminary absences happen) of 4; minimum 2',
    );
    expect(describeFinding(findings[3]!, names)).toBe('Deploy lead: none assigned');
    expect(describeFinding(findings[4]!, names)).toBe(
      'Deploy lead Alex Example: not a member of the lead team and away on the deploy day or the day after',
    );
    expect(describeFinding(findings[6]!, names)).toBe('Deploy overlaps “Roadmap fusion #1” (to be confirmed)');
    const dueToday = findings[9]!;
    if (dueToday.rule !== 'upcoming_reminder_or_deadline') throw new Error('fixture order');
    expect(describeFinding({ ...dueToday, details: { ...dueToday.details, daysToDeadline: 0 } }, names)).toBe(
      'Deadline today: Roadmap fusion #1',
    );
  });
});

describe('t', () => {
  it('fills placeholders and leaves a missing one visible', () => {
    expect(t('nav.range', { from: 'a', to: 'b' })).toBe('a – b');
    expect(t('nav.range', { from: 'a' })).toBe('a – {to}');
  });

  it('has no empty message', () => {
    for (const [k, v] of Object.entries(en)) expect(v.trim(), k).not.toBe('');
  });

  it('formats ISO calendar dates without a timezone shift', () => {
    expect(formatDate('2026-12-01')).toBe('1 Dec 2026');
  });

  it('formats calendar years without thousands separators when passed as strings, and formats months/percents', () => {
    expect(t('annual.quarterRange', { quarter: 3, year: String(2026) })).toBe('Q3 2026');
    expect(formatShortMonth(2026, 7)).toBe('Jul');
    expect(formatMonthName(2026, 7)).toBe('July');
    expect(formatPercent(0.875)).toBe('88%');
  });
});

describe('describeError', () => {
  it('words a server refusal, a failed fetch and anything else through the catalogue', async () => {
    const { ApiError, describeError } = await import('../api.js');
    expect(describeError(new ApiError(400, 'Team does not participate in the rotation'))).toBe(
      'Team does not participate in the rotation (HTTP 400)',
    );
    expect(describeError(new TypeError('Failed to fetch'))).toBe('the server could not be reached');
    expect(describeError(new Error('boom'))).toBe('unexpected error: boom');
  });
});

describe('describeImportWarning', () => {
  it('renders every import warning code with and without values or location, with no unfilled placeholders', () => {
    for (const code of IMPORT_WARNING_CODES) {
      const bare: ImportWarning = { code };
      const rich: ImportWarning = {
        code,
        sheet: 'Vacations',
        row: 12,
        count: 3,
        values: ['AO2', 'Carnival Monday'],
      };
      for (const sample of [bare, rich]) {
        const text = describeImportWarning(sample);
        expect(text, code).not.toMatch(/\{\w+\}/);
        expect(text.length, code).toBeGreaterThan(5);
      }
    }
  });
});
