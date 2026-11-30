import { describe, expect, it } from 'vitest';
import { WorkspaceBuilder } from './__fixtures__/workspace.js';
import { CapacityIndex } from './availability.js';
import { followUpDay, rankLeadCandidates } from './lead.js';
import { planRotation, RotationError, rotationTeams } from './rotation.js';

function rotationWorkspace() {
  const b = new WorkspaceBuilder();
  b.calendar('SE');
  b.team('C', { participatesInDeployRotation: true, rotationOrder: 3 });
  b.team('A', { participatesInDeployRotation: true, rotationOrder: 1 });
  b.team('B', { participatesInDeployRotation: true, rotationOrder: 2 });
  b.team('X'); // not rotating
  const dates = [
    '2026-01-06', '2026-01-13', '2026-01-20', '2026-01-27', '2026-02-03',
    '2026-02-10', '2026-02-17', '2026-02-24', '2026-03-03', '2026-03-10',
  ];
  for (const d of dates) b.slot(d, 'deploy', 'A');
  return b.build();
}

describe('deploy team rotation (R2)', () => {
  it('orders rotating teams by rotationOrder and leaves others out', () => {
    expect(rotationTeams(rotationWorkspace().teams).map((t) => t.id)).toEqual(['A', 'B', 'C']);
  });

  it('gives each team a run of four deploys, wrapping around', () => {
    const ws = rotationWorkspace();
    const out = planRotation({
      slots: ws.deploySlots,
      teams: ws.teams,
      anchorSlotId: 'slot-2026-01-06',
      teamId: 'A',
    });
    expect(out.map((a) => `${a.teamId}${a.turnPosition}`)).toEqual([
      'A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2',
    ]);
    expect(out.filter((a) => a.changed)).toHaveLength(6);
  });

  it('does not spend a turn on slots that do not ship', () => {
    const ws = rotationWorkspace();
    ws.deploySlots[1]!.status = 'freeze';
    ws.deploySlots[2]!.status = 'no_deploy';
    const out = planRotation({
      slots: ws.deploySlots,
      teams: ws.teams,
      anchorSlotId: 'slot-2026-01-06',
      teamId: 'A',
    });
    expect(out.map((a) => a.deployDate)).not.toContain('2026-01-13');
    expect(out.slice(0, 5).map((a) => `${a.teamId}${a.turnPosition}`)).toEqual([
      'A1', 'A2', 'A3', 'A4', 'B1',
    ]);
    // Active deploys left: 01-06, 01-27, 02-03, 02-10 are A's four; B starts on 02-17.
    expect(out[4]!.deployDate).toBe('2026-02-17');
  });

  it('ripples from a mid-turn anchor and leaves earlier slots alone', () => {
    const ws = rotationWorkspace();
    const out = planRotation({
      slots: [...ws.deploySlots].reverse(), // input order must not matter
      teams: ws.teams,
      anchorSlotId: 'slot-2026-02-03',
      teamId: 'C',
      position: 3,
    });
    expect(out[0]!.deployDate).toBe('2026-02-03');
    expect(out.map((a) => `${a.teamId}${a.turnPosition}`)).toEqual([
      'C3', 'C4', 'A1', 'A2', 'A3', 'A4',
    ]);
  });

  it('honours a custom run length', () => {
    const ws = rotationWorkspace();
    const out = planRotation({
      slots: ws.deploySlots,
      teams: ws.teams,
      anchorSlotId: 'slot-2026-01-06',
      teamId: 'B',
      deploysPerTeam: 2,
    });
    expect(out.slice(0, 6).map((a) => a.teamId)).toEqual(['B', 'B', 'C', 'C', 'A', 'A']);
  });

  it('refuses requests it cannot honour, with a code', () => {
    const ws = rotationWorkspace();
    const base = { slots: ws.deploySlots, teams: ws.teams, anchorSlotId: 'slot-2026-01-06', teamId: 'A' };
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof RotationError ? e.code : 'other';
      }
      return 'none';
    };
    expect(code(() => planRotation({ ...base, teamId: 'X' }))).toBe('team_not_in_rotation');
    expect(code(() => planRotation({ ...base, anchorSlotId: 'nope' }))).toBe('anchor_slot_not_found');
    expect(code(() => planRotation({ ...base, position: 5 }))).toBe('position_out_of_range');
    expect(code(() => planRotation({ ...base, teams: [] }))).toBe('no_rotating_teams');
    ws.deploySlots[0]!.status = 'freeze';
    expect(code(() => planRotation(base))).toBe('anchor_slot_inactive');
  });
});

describe('Deploy Lead candidate ranking (R2)', () => {
  const b = new WorkspaceBuilder();
  b.calendar('SE');
  b.calendar('DE', [['2026-12-09', '2026-12-09', 'Regional holiday']]);
  b.team('plat');
  b.person('free-all-week', 'Developer', [['plat', 1]], { name: 'Ann' });
  b.person('free-split', 'Developer', [['plat', 0.5]], { name: 'Bo' });
  b.person('away-friday', 'Developer', [['plat', 1]], { name: 'Cy' });
  b.person('prelim-deploy', 'Developer', [['plat', 1]], { name: 'Di' });
  b.person('half-followup', 'Developer', [['plat', 1]], { name: 'Ed' });
  b.person('away-deploy', 'Developer', [['plat', 1]], { name: 'Fa' });
  b.person('holiday-followup', 'Developer', [['plat', 1]], { name: 'Gu', calendar: 'cal-DE' });
  b.person('po', 'PO', [['plat', 1]], { name: 'Ha' });
  b.person('inactive', 'Developer', [['plat', 1]], { name: 'Ix', active: false });
  b.person('other-team', 'Developer', [], { name: 'Jo' });
  b.absence('away-friday', '2026-12-11', '2026-12-11', 'confirmed');
  b.absence('prelim-deploy', '2026-12-08', '2026-12-08', 'preliminary');
  b.absence('half-followup', '2026-12-09', '2026-12-09', 'half_day');
  b.absence('away-deploy', '2026-12-07', '2026-12-08', 'confirmed');
  const index = new CapacityIndex(b.build());

  it('ranks by deploy/follow-up coverage, then week availability, weight and name', () => {
    const ranked = rankLeadCandidates(index, { deployDate: '2026-12-08', leadTeamId: 'plat' });
    expect(ranked.map((c) => [c.rank, c.personId, c.coverage.status])).toEqual([
      [1, 'free-all-week', 'available'],
      [2, 'po', 'available'],
      [3, 'free-split', 'available'],
      [4, 'away-friday', 'available'],
      [5, 'half-followup', 'limited'],
      [6, 'prelim-deploy', 'limited'],
      [7, 'holiday-followup', 'unavailable'],
      [8, 'away-deploy', 'unavailable'],
    ]);
    const half = ranked.find((c) => c.personId === 'half-followup')!;
    expect(half.week).toEqual({ weekdays: 5, confirmedDays: 4.5, worstCaseDays: 4.5 });
    const hol = ranked.find((c) => c.personId === 'holiday-followup')!;
    expect(hol.coverage.followUpDay.reasons[0]).toMatchObject({ kind: 'holiday', calendarCode: 'DE' });
  });

  it('filters by role when asked, and returns nothing without a lead team', () => {
    const devsOnly = rankLeadCandidates(
      index,
      { deployDate: '2026-12-08', leadTeamId: 'plat' },
      { roles: ['Developer'] },
    );
    expect(devsOnly.map((c) => c.personId)).not.toContain('po');
    expect(rankLeadCandidates(index, { deployDate: '2026-12-08', leadTeamId: null })).toEqual([]);
  });

  it('follows a Friday deploy up on Monday', () => {
    expect(followUpDay('2026-12-11')).toBe('2026-12-14');
    expect(followUpDay('2026-12-08')).toBe('2026-12-09');
  });
});
