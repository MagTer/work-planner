// Synthetic workspace builder for engine unit tests. Names are invented (work-planner:WORK-PLANNER-D2:
// no real personal data in git). Ids are readable strings — the engine never validates them.

import type {
  Absence,
  AbsenceStatus,
  DeploySlot,
  DeployStatus,
  HolidayCalendar,
  HolidayKind,
  Person,
  PlanningItem,
  RoleCapacityRule,
  Team,
} from '../../types.js';
import type { EngineWorkspace } from '../availability.js';

const WS = 'ws-test';

export class WorkspaceBuilder {
  private readonly ws: EngineWorkspace = {
    teams: [],
    people: [],
    calendars: [],
    absences: [],
    roleCapacityRules: [],
    deploySlots: [],
    planningItems: [],
  };
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq++;
    return `${prefix}-${this.seq}`;
  }

  calendar(code: string, entries: Array<[string, string, string, HolidayKind?]> = []): string {
    const id = `cal-${code}`;
    const cal: HolidayCalendar = {
      id,
      workspaceId: WS,
      code,
      name: code,
      entries: entries.map(([startDate, endDate, name, kind]) => ({
        id: this.nextId(`hol-${code}`),
        calendarId: id,
        startDate,
        endDate,
        name,
        kind: kind ?? 'public_holiday',
      })),
    };
    this.ws.calendars.push(cal);
    return id;
  }

  team(id: string, opts: Partial<Omit<Team, 'id' | 'workspaceId'>> = {}): string {
    this.ws.teams.push({
      id,
      workspaceId: WS,
      name: opts.name ?? id,
      shortCode: opts.shortCode ?? id.slice(0, 3).toUpperCase(),
      color: opts.color ?? '#000000',
      participatesInDeployRotation: opts.participatesInDeployRotation ?? false,
      rotationOrder: opts.rotationOrder ?? null,
      minDevsOnDeploy: opts.minDevsOnDeploy ?? 0,
    });
    return id;
  }

  person(
    id: string,
    role: string,
    teams: Array<[string, number]> = [],
    opts: { calendar?: string; active?: boolean; name?: string } = {},
  ): string {
    const p: Person = {
      id,
      workspaceId: WS,
      displayName: opts.name ?? id,
      role,
      managerName: null,
      calendarId: opts.calendar ?? 'cal-SE',
      active: opts.active ?? true,
      teams: teams.map(([teamId, weight]) => ({ teamId, weight })),
    };
    this.ws.people.push(p);
    return id;
  }

  absence(personId: string, startDate: string, endDate: string, status: AbsenceStatus): string {
    const a: Absence = {
      id: this.nextId('abs'),
      personId,
      startDate,
      endDate,
      status,
      note: null,
    };
    this.ws.absences.push(a);
    return a.id;
  }

  roleRule(role: string, minAvailableWeekdays: number, minAvailableDeployDays: number): this {
    const r: RoleCapacityRule = {
      id: this.nextId('rule'),
      workspaceId: WS,
      role,
      minAvailableWeekdays,
      minAvailableDeployDays,
    };
    this.ws.roleCapacityRules.push(r);
    return this;
  }

  slot(
    deployDate: string,
    status: DeployStatus = 'deploy',
    leadTeamId: string | null = null,
    leadPersonId: string | null = null,
    id?: string,
  ): string {
    const s: DeploySlot = {
      id: id ?? `slot-${deployDate}`,
      workspaceId: WS,
      deployDate,
      status,
      leadTeamId,
      leadPersonId,
      comment: null,
    };
    this.ws.deploySlots.push(s);
    return s.id;
  }

  item(
    stream: PlanningItem['stream'],
    title: string,
    startDate: string,
    endDate: string,
    opts: Partial<Omit<PlanningItem, 'id' | 'workspaceId' | 'stream' | 'title' | 'startDate' | 'endDate'>> = {},
  ): string {
    const it: PlanningItem = {
      id: this.nextId('item'),
      workspaceId: WS,
      stream,
      title,
      startDate,
      endDate,
      processArea: opts.processArea ?? null,
      reminderDate: opts.reminderDate ?? null,
      deadlineDate: opts.deadlineDate ?? null,
      isTentative: opts.isTentative ?? false,
      ownerRole: opts.ownerRole ?? null,
      recurrenceRule: opts.recurrenceRule ?? null,
      notes: opts.notes ?? null,
    };
    this.ws.planningItems.push(it);
    return it.id;
  }

  build(): EngineWorkspace {
    return structuredClone(this.ws);
  }
}
