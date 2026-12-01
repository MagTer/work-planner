import { describe, expect, it } from 'vitest';
import {
  CapacityIndex,
  type EngineWorkspace,
  type Finding,
  type Person,
  type Team,
} from '../../shared/index.js';
import { packLanes } from './lanes.js';
import { personAvatarClass, personInitials, shareStyle, worstSeverity } from './styles.js';
import {
  CROSS_TEAM_KEY,
  coalesceAbsenceRuns,
  filterPeople,
  groupPeopleByTeam,
  implicatedPeople,
  orderPeople,
  partitionRoles,
  primaryTeamId,
} from './people.js';
import {
  EMPTY_FILTER,
  dayIndex,
  parseViewState,
  serializeViewState,
  shiftView,
  todayView,
  viewDays,
} from './view.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('view state', () => {
  it('starts on the Monday of today’s week and covers whole weeks per zoom', () => {
    const v = { ...todayView('2026-12-03', '2w'), filter: EMPTY_FILTER };
    expect(v.from).toBe('2026-11-30');
    expect(viewDays(v)).toHaveLength(14);
    expect(viewDays({ ...v, zoom: '6w' })).toHaveLength(42);
    expect(viewDays({ ...v, zoom: 'quarter' })).toHaveLength(91);
  });

  it('moves by a week or by a page', () => {
    const v = { from: '2026-11-30', zoom: '6w' as const, filter: EMPTY_FILTER };
    expect(shiftView(v, 'week', 1).from).toBe('2026-12-07');
    expect(shiftView(v, 'page', -1).from).toBe('2026-10-19');
  });

  it('round-trips through the URL and repairs what it cannot read', () => {
    const v = {
      from: '2027-01-04',
      zoom: 'quarter' as const,
      filter: { team: 'Guide & Find', role: 'Infra', manager: 'M', country: 'DE', collisionsOnly: true },
    };
    expect(parseViewState(new URLSearchParams(serializeViewState(v)), '2026-12-01')).toEqual(v);
    const repaired = parseViewState(new URLSearchParams('from=2027-01-07&zoom=year&collisions=yes'), '2026-12-01');
    expect(repaired).toEqual({ from: '2027-01-04', zoom: '6w', filter: EMPTY_FILTER });
    expect(parseViewState(new URLSearchParams('from=2027-02-30'), '2026-12-01').from).toBe('2026-11-30');
  });

  it('finds a date’s column only inside the view', () => {
    const days = viewDays({ from: '2026-11-30', zoom: '2w' });
    expect(dayIndex(days, '2026-11-30')).toBe(0);
    expect(dayIndex(days, '2026-12-13')).toBe(13);
    expect(dayIndex(days, '2026-12-14')).toBeNull();
  });
});

describe('packLanes', () => {
  it('gives same-day items separate lanes instead of dropping the second (F3)', () => {
    const items = [
      { id: 'a', startDate: '2026-12-02', endDate: '2026-12-02' },
      { id: 'b', startDate: '2026-12-02', endDate: '2026-12-02' },
      { id: 'c', startDate: '2026-12-03', endDate: '2026-12-04' },
    ];
    const { placed, laneCount } = packLanes(items, '2026-11-30', '2026-12-13');
    expect(laneCount).toBe(2);
    expect(placed.map((p) => [p.item.id, p.lane, p.startCol, p.span])).toEqual([
      ['a', 0, 2, 1],
      ['b', 1, 2, 1],
      ['c', 0, 3, 2],
    ]);
  });

  it('clips spans to the view and drops items outside it', () => {
    const { placed } = packLanes(
      [
        { startDate: '2026-11-20', endDate: '2026-12-01' },
        { startDate: '2026-12-12', endDate: '2027-01-10' },
        { startDate: '2027-01-01', endDate: '2027-01-02' },
      ],
      '2026-11-30',
      '2026-12-13',
    );
    expect(placed.map((p) => [p.startCol, p.span, p.clippedStart, p.clippedEnd])).toEqual([
      [0, 2, true, false],
      [12, 2, false, true],
    ]);
  });
});

describe('people rows', () => {
  const teams: Team[] = [
    { id: uuid(10), workspaceId: uuid(0), name: 'Zulu', shortCode: 'Z', color: '#000000', participatesInDeployRotation: true, rotationOrder: 1, minDevsOnDeploy: 1 },
    { id: uuid(11), workspaceId: uuid(0), name: 'Alpha', shortCode: 'A', color: '#000000', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0 },
  ];
  const person = (n: number, name: string, extra: Partial<Person> = {}): Person => ({
    id: uuid(n),
    workspaceId: uuid(0),
    displayName: name,
    role: 'Developer',
    managerName: null,
    calendarId: uuid(90),
    active: true,
    teams: [{ teamId: uuid(10), weight: 1 }],
    ...extra,
  });
  const people = [
    person(1, 'Bo'),
    person(2, 'Ann', { teams: [{ teamId: uuid(11), weight: 0.5 }, { teamId: uuid(10), weight: 0.5 }], role: 'UX' }),
    person(3, 'Cid', { teams: [] , role: 'Manager' }),
    person(4, 'Dag', { active: false }),
    person(5, 'Eve', { calendarId: uuid(91), managerName: 'Mia' }),
  ];
  const workspace: EngineWorkspace = {
    teams,
    people,
    calendars: [
      { id: uuid(90), workspaceId: uuid(0), code: 'SE', name: 'Sweden', entries: [] },
      { id: uuid(91), workspaceId: uuid(0), code: 'DE', name: 'Germany', entries: [] },
    ],
    absences: [
      { id: uuid(50), personId: uuid(1), startDate: '2026-12-08', endDate: '2026-12-08', status: 'preliminary', note: null },
      { id: uuid(51), personId: uuid(2), startDate: '2026-12-08', endDate: '2026-12-08', status: 'confirmed', note: null },
    ],
    roleCapacityRules: [],
    deploySlots: [],
    planningItems: [],
  };
  const index = new CapacityIndex(workspace);

  it('lists active people under their primary team, rotation teams first, no team last', () => {
    expect(primaryTeamId(people[1]!)).toBe(uuid(11));
    expect(orderPeople(people, teams).map((p) => p.displayName)).toEqual(['Bo', 'Eve', 'Ann', 'Cid']);
  });

  it('filters by team membership, role, manager and country', () => {
    const ordered = orderPeople(people, teams);
    const names = (f: Partial<typeof EMPTY_FILTER>) =>
      filterPeople(ordered, teams, workspace.calendars, { ...EMPTY_FILTER, ...f }, null).map((p) => p.displayName);
    expect(names({ team: 'Zulu' })).toEqual(['Bo', 'Eve', 'Ann']);
    // A team name no team carries matches nobody, rather than being ignored.
    expect(names({ team: 'Gone' })).toEqual([]);
    expect(names({ role: 'UX' })).toEqual(['Ann']);
    expect(names({ manager: 'Mia' })).toEqual(['Eve']);
    expect(names({ country: 'DE' })).toEqual(['Eve']);
    expect(names({ collisionsOnly: true })).toEqual([]);
  });

  it('points “collisions only” at the people the findings are about', () => {
    const slot = { slotId: uuid(70), deployDate: '2026-12-08', status: 'deploy' as const };
    const findings: Finding[] = [
      {
        id: 'f1',
        severity: 'error',
        date: '2026-12-08',
        rule: 'deploy_team_low_capacity',
        details: {
          ...slot,
          reason: 'below_min_devs',
          teamId: uuid(10),
          minDevsOnDeploy: 3,
          developers: { total: 2, confirmed: 2, worstCase: 1 },
          all: { total: 2.5, confirmed: 2, worstCase: 1 },
        },
      },
      {
        id: 'f2',
        severity: 'warning',
        date: '2026-12-08',
        rule: 'deploy_lead_missing_or_absent',
        details: { ...slot, leadTeamId: uuid(10), leadPersonId: uuid(3), problems: ['lead_not_in_team'], coverage: null },
      },
      {
        id: 'f3',
        severity: 'error',
        date: '2026-12-08',
        rule: 'role_floor_breach',
        details: { role: 'UX', floor: 1, floorKind: 'weekday', availability: { role: 'UX', total: 1, confirmed: 0, worstCase: 0 } },
      },
    ];
    // Bo: preliminary away, developer of the short team. Eve: developer there but present.
    // Cid: the lead named. Ann: away, holds the breached role.
    expect([...implicatedPeople(findings, index)].sort()).toEqual([uuid(1), uuid(2), uuid(3)]);
  });
});

describe('hybrid timeline style tokens (work-planner:VISUAL-REFRESH-U1)', () => {
  it('leaves 100% availability pure white and shades partial absence monotonically', () => {
    expect(shareStyle(1)).toEqual({});
    expect(shareStyle(1.2)).toEqual({});
    const mild = shareStyle(0.75);
    const heavy = shareStyle(0.25);
    const zero = shareStyle(0);
    expect(mild.backgroundColor).toBe('rgba(148, 163, 184, 0.095)');
    expect(heavy.backgroundColor).toBe('rgba(148, 163, 184, 0.205)');
    expect(zero.backgroundColor).toBe('rgba(148, 163, 184, 0.26)');
  });

  it('computes deterministic initials, pastel avatar classes and worst severity', () => {
    expect(personInitials('Oskar Nyström')).toBe('ON');
    expect(personInitials('Anna-Karin Ek')).toBe('AE');
    expect(personAvatarClass('Oskar Nyström')).toBe(personAvatarClass('Oskar Nyström'));
    expect(worstSeverity([])).toBeNull();
    expect(worstSeverity(['info', 'warning'])).toBe('warning');
    expect(worstSeverity(['warning', 'error', 'info'])).toBe('error');
  });
});

describe('hybrid timeline grouping, role visibility and absence coalescing (work-planner:VISUAL-REFRESH-U2)', () => {
  it('partitions floor roles, breached roles and selected filter role into primary and hides the rest', () => {
    const roles = ['PO', 'Developer', 'UX', 'Infra', 'Support', 'BA'];
    const floors = new Set(['Developer', 'Infra', 'Support']);
    const breachFinding: Finding = {
      id: 'f-ux',
      severity: 'warning',
      date: '2026-12-08',
      rule: 'role_floor_breach',
      details: {
        role: 'UX',
        floor: 1,
        floorKind: 'weekday',
        availability: { role: 'UX', total: 1, confirmed: 0, worstCase: 0 },
      },
    };

    expect(partitionRoles(roles, floors, [], null)).toEqual({
      primary: ['Developer', 'Infra', 'Support'],
      secondary: ['BA', 'PO', 'UX'],
    });

    expect(partitionRoles(roles, floors, [breachFinding], 'PO')).toEqual({
      primary: ['Developer', 'Infra', 'Support', 'PO', 'UX'],
      secondary: ['BA'],
    });
  });

  it('groups ordered people by primary team using stable team-name keys and Cross-team last', () => {
    const teams: Team[] = [
      { id: uuid(10), workspaceId: uuid(0), name: 'Platform', shortCode: 'PL', color: '#2563eb', participatesInDeployRotation: true, rotationOrder: 1, minDevsOnDeploy: 1 },
      { id: uuid(11), workspaceId: uuid(0), name: 'Checkout', shortCode: 'CH', color: '#059669', participatesInDeployRotation: true, rotationOrder: 2, minDevsOnDeploy: 1 },
    ];
    const mk = (n: number, name: string, teamId: string | null): Person => ({
      id: uuid(n),
      workspaceId: uuid(0),
      displayName: name,
      role: 'Developer',
      managerName: null,
      calendarId: uuid(90),
      active: true,
      teams: teamId ? [{ teamId, weight: 1 }] : [],
    });
    const ordered = orderPeople([mk(1, 'Oskar', uuid(10)), mk(2, 'Karin', null), mk(3, 'Erik', uuid(11)), mk(4, 'Alva', uuid(10))], teams);
    const groups = groupPeopleByTeam(ordered, teams);
    expect(groups.map((g) => [g.key, g.people.map((p) => p.displayName)])).toEqual([
      ['Platform', ['Alva', 'Oskar']],
      ['Checkout', ['Erik']],
      [CROSS_TEAM_KEY, ['Karin']],
    ]);
  });

  it('coalesces consecutive identical absences into continuous spans and marks clipped view edges', () => {
    const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
    const map = new Map<string, 'confirmed' | 'preliminary'>([
      ['2026-11-30', 'confirmed'],
      ['2026-12-01', 'confirmed'],
      ['2026-12-02', 'confirmed'],
      ['2026-12-03', 'preliminary'],
      ['2026-12-05', 'confirmed'],
      ['2026-12-06', 'confirmed'],
    ]);
    const runs = coalesceAbsenceRuns(days, (d) => map.get(d) ?? null, {
      beforeFirst: map.get('2026-11-30') ?? null,
      afterLast: map.get('2026-12-06') ?? null,
    });
    expect(runs).toEqual([
      { startCol: 0, span: 2, status: 'confirmed', clippedStart: true, clippedEnd: false },
      { startCol: 2, span: 1, status: 'preliminary', clippedStart: false, clippedEnd: false },
      { startCol: 4, span: 1, status: 'confirmed', clippedStart: false, clippedEnd: true },
    ]);
  });
});
