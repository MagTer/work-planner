// The collision and readiness rules of work-planner:WORK-PLANNER-R4. Every warning the product
// shows is decided here, by code, from the workspace records — never by the client and never by
// a model (AGENTS.md, "Judgements in code").
//
// Findings carry codes and numbers, never prose: user-facing text is the client's, rendered
// through its locale mechanism.

import type { DeploySlot, DeployStatus, PlanningItem, PlanningStream } from '../types.js';
import {
  type Availability,
  type CapacityIndex,
  lessThan,
  type RoleDayCapacity,
} from './availability.js';
import { addDays, daysBetween, eachDay, inRange } from './dates.js';
import { leadCoverage, type LeadCoverage } from './lead.js';
import { isActiveDeploy } from './rotation.js';

export type Severity = 'error' | 'warning' | 'info';

export const FINDING_RULES = [
  'deploy_team_low_capacity',
  'role_floor_breach',
  'deploy_lead_missing_or_absent',
  'deploy_event_collision',
  'upcoming_reminder_or_deadline',
] as const;
export type FindingRule = (typeof FINDING_RULES)[number];

export const DEFAULT_HORIZON_DAYS = 28;
/** A deadline this close (days, today included) raises a reminder from `info` to `warning`. */
export const DEADLINE_WARNING_DAYS = 7;

/**
 * Streams whose items disturb a deploy that overlaps them. The plan names EBP / CoroPak releases,
 * Innovation week and Roadmap fusion (R4.4); the model has no per-item impact flag, and every row
 * of the workbook's `Impacting Events` sheet is by its name an impacting event, so the whole
 * `impacting_event` and `release` streams count. Demos, HR items and ceremonies do not.
 * (Inferred, not decided: I4 in §6 of docs/planning/archive/2026-12-01-work-planner-design.md.)
 */
export const DEPLOY_IMPACTING_STREAMS: ReadonlySet<PlanningStream> = new Set([
  'impacting_event',
  'release',
]);

interface SlotRef {
  slotId: string;
  deployDate: string;
  status: DeployStatus;
}

export interface DeployTeamLowCapacityFinding {
  rule: 'deploy_team_low_capacity';
  details: SlotRef &
    (
      | {
          reason: 'below_min_devs';
          teamId: string;
          minDevsOnDeploy: number;
          developers: Availability;
          all: Availability;
        }
      | { reason: 'lead_team_unassigned' }
    );
}

export interface RoleFloorBreachFinding {
  rule: 'role_floor_breach';
  details: {
    role: string;
    floor: number;
    /** `deploy_day` when an active deploy that day raised the floor to the deploy-day minimum. */
    floorKind: 'weekday' | 'deploy_day';
    availability: RoleDayCapacity;
  };
}

export type LeadProblem =
  | 'unassigned'
  | 'lead_unknown'
  | 'lead_inactive'
  | 'lead_not_in_team'
  | 'lead_unavailable'
  | 'lead_limited';

export interface DeployLeadFinding {
  rule: 'deploy_lead_missing_or_absent';
  details: SlotRef & {
    leadTeamId: string | null;
    leadPersonId: string | null;
    problems: LeadProblem[];
    coverage: LeadCoverage | null;
  };
}

export interface DeployEventCollisionFinding {
  rule: 'deploy_event_collision';
  details: SlotRef &
    (
      | { reason: 'operations_holiday'; holiday: { id: string; name: string; kind: string } }
      | {
          reason: 'freeze_window' | 'impacting_event';
          item: Pick<PlanningItem, 'id' | 'title' | 'stream' | 'isTentative' | 'startDate' | 'endDate'>;
        }
    );
}

export interface ReminderFinding {
  rule: 'upcoming_reminder_or_deadline';
  details: {
    phase: 'reminder_active' | 'deadline_approaching';
    item: Pick<
      PlanningItem,
      | 'id'
      | 'title'
      | 'stream'
      | 'processArea'
      | 'ownerRole'
      | 'startDate'
      | 'endDate'
      | 'reminderDate'
      | 'deadlineDate'
    >;
    daysToDeadline: number | null;
  };
}

export type Finding = {
  /** Stable across runs over the same records: usable as a UI key. */
  id: string;
  severity: Severity;
  date: string;
} & (
  | DeployTeamLowCapacityFinding
  | RoleFloorBreachFinding
  | DeployLeadFinding
  | DeployEventCollisionFinding
  | ReminderFinding
);

/** A check that could not be made, with why — reported instead of a silent pass. */
export interface Unknown {
  check: 'operations_calendar';
  reason: 'calendar_not_found';
  calendarCode: string;
}

export interface EvaluateOptions {
  from: string;
  to: string;
  /** The day the planner stands on. The lead rule and reminders are judged against it. */
  today: string;
  horizonDays?: number;
}

export interface Evaluation {
  from: string;
  to: string;
  today: string;
  horizonDays: number;
  findings: Finding[];
  counts: {
    bySeverity: Record<Severity, number>;
    byRule: Record<FindingRule, number>;
  };
  unknowns: Unknown[];
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

function slotRef(s: DeploySlot): SlotRef {
  return { slotId: s.id, deployDate: s.deployDate, status: s.status };
}

export function deployTeamLowCapacity(index: CapacityIndex, slot: DeploySlot): Finding[] {
  if (!isActiveDeploy(slot)) return [];
  if (!slot.leadTeamId) {
    // Without a lead team its capacity is unknown, which is itself the finding.
    return [
      {
        id: `deploy_team_low_capacity:${slot.id}`,
        rule: 'deploy_team_low_capacity',
        severity: 'warning',
        date: slot.deployDate,
        details: { ...slotRef(slot), reason: 'lead_team_unassigned' },
      },
    ];
  }
  const team = index.teamsById.get(slot.leadTeamId);
  if (!team) return [];
  const cap = index.teamDay(team.id, slot.deployDate);
  const min = team.minDevsOnDeploy;
  let severity: Severity | null = null;
  if (lessThan(cap.developers.confirmed, min)) severity = 'error';
  else if (lessThan(cap.developers.worstCase, min)) severity = 'warning';
  if (!severity) return [];
  return [
    {
      id: `deploy_team_low_capacity:${slot.id}`,
      rule: 'deploy_team_low_capacity',
      severity,
      date: slot.deployDate,
      details: {
        ...slotRef(slot),
        reason: 'below_min_devs',
        teamId: team.id,
        minDevsOnDeploy: min,
        developers: cap.developers,
        all: cap.all,
      },
    },
  ];
}

/**
 * Role floors are judged on operational workdays and on any day with an active deploy. On a
 * deploy day the floor is the higher of the two configured minimums, since that day is a
 * weekday too — a deploy-day floor set lower than the weekday floor must not relax it.
 * (Inferred, not decided: I1–I3 in §6 of docs/planning/archive/2026-12-01-work-planner-design.md.)
 */
export function roleFloorBreaches(
  index: CapacityIndex,
  date: string,
  activeDeployOnDate: boolean,
): Finding[] {
  const ops = index.operationsDay(date);
  if (!ops.isOperationalWorkday && !activeDeployOnDate) return [];
  const out: Finding[] = [];
  for (const rule of index.workspace.roleCapacityRules) {
    const floor = activeDeployOnDate
      ? Math.max(rule.minAvailableWeekdays, rule.minAvailableDeployDays)
      : rule.minAvailableWeekdays;
    if (floor <= 0) continue;
    const availability = index.roleDay(rule.role, date);
    let severity: Severity | null = null;
    if (lessThan(availability.confirmed, floor)) severity = 'error';
    else if (lessThan(availability.worstCase, floor)) severity = 'warning';
    if (!severity) continue;
    out.push({
      id: `role_floor_breach:${rule.role}:${date}`,
      rule: 'role_floor_breach',
      severity,
      date,
      details: {
        role: rule.role,
        floor,
        floorKind:
          activeDeployOnDate && rule.minAvailableDeployDays > rule.minAvailableWeekdays
            ? 'deploy_day'
            : 'weekday',
        availability,
      },
    });
  }
  return out;
}

/**
 * Judged on every weekly slot, shipping to prod or not: dev and test deploys go out every week,
 * so the lead is needed then too (operator, 2026-11-30; I11 in §6 of the plan). Capacity and
 * collision rules still judge shipping slots only.
 */
export function deployLeadProblems(index: CapacityIndex, slot: DeploySlot): Finding[] {
  const problems: LeadProblem[] = [];
  let coverage: LeadCoverage | null = null;
  let severity: Severity = 'warning';

  if (!slot.leadPersonId) {
    problems.push('unassigned');
    severity = 'error';
  } else {
    const person = index.peopleById.get(slot.leadPersonId);
    if (!person) {
      problems.push('lead_unknown');
      severity = 'error';
    } else {
      if (!person.active) {
        problems.push('lead_inactive');
        severity = 'error';
      }
      if (slot.leadTeamId && !person.teams.some((t) => t.teamId === slot.leadTeamId)) {
        problems.push('lead_not_in_team');
      }
      coverage = leadCoverage(index, person.id, slot.deployDate);
      if (coverage.status === 'unavailable') {
        problems.push('lead_unavailable');
        severity = 'error';
      } else if (coverage.status === 'limited') {
        problems.push('lead_limited');
      }
    }
  }
  if (problems.length === 0) return [];
  return [
    {
      id: `deploy_lead_missing_or_absent:${slot.id}`,
      rule: 'deploy_lead_missing_or_absent',
      severity,
      date: slot.deployDate,
      details: {
        ...slotRef(slot),
        leadTeamId: slot.leadTeamId,
        leadPersonId: slot.leadPersonId,
        problems,
        coverage,
      },
    },
  ];
}

/**
 * One finding per colliding holiday or item, so two events on the same day are both reported
 * (F3: the workbook's INDEX/MATCH kept only the first). A `bugfix_only` slot inside a freeze
 * window is how a freeze is meant to be run, so only a full `deploy` collides with one
 * (inferred from the seed's "Bugfix Only" pause: I5 in §6 of the plan).
 */
export function deployEventCollisions(index: CapacityIndex, slot: DeploySlot): Finding[] {
  if (!isActiveDeploy(slot)) return [];
  const out: Finding[] = [];
  const base = slotRef(slot);
  for (const h of index.operationsDay(slot.deployDate).holidays) {
    if (h.kind === 'school_break') continue;
    out.push({
      id: `deploy_event_collision:${slot.id}:holiday:${h.id}`,
      rule: 'deploy_event_collision',
      severity: 'error',
      date: slot.deployDate,
      details: { ...base, reason: 'operations_holiday', holiday: h },
    });
  }
  for (const item of index.workspace.planningItems) {
    if (!inRange(slot.deployDate, item.startDate, item.endDate)) continue;
    const ref = {
      id: item.id,
      title: item.title,
      stream: item.stream,
      isTentative: item.isTentative,
      startDate: item.startDate,
      endDate: item.endDate,
    };
    if (item.stream === 'freeze_window') {
      if (slot.status !== 'deploy') continue;
      out.push({
        id: `deploy_event_collision:${slot.id}:item:${item.id}`,
        rule: 'deploy_event_collision',
        severity: item.isTentative ? 'warning' : 'error',
        date: slot.deployDate,
        details: { ...base, reason: 'freeze_window', item: ref },
      });
    } else if (DEPLOY_IMPACTING_STREAMS.has(item.stream)) {
      out.push({
        id: `deploy_event_collision:${slot.id}:item:${item.id}`,
        rule: 'deploy_event_collision',
        severity: 'warning',
        date: slot.deployDate,
        details: { ...base, reason: 'impacting_event', item: ref },
      });
    }
  }
  return out;
}

/**
 * An item is surfaced while it is actionable on `today`:
 * - reminder and deadline: from the reminder date through the deadline;
 * - deadline only: from `horizonDays` before the deadline through the deadline;
 * - reminder only: from the reminder date through the item's end date.
 * A passed deadline is not reported: the model records no completion, so "overdue" could not
 * be told apart from "done" (I7 in §6 of the plan).
 */
export function reminderFinding(
  item: PlanningItem,
  today: string,
  horizonDays: number,
): Finding[] {
  const { reminderDate, deadlineDate } = item;
  if (!reminderDate && !deadlineDate) return [];
  const start = reminderDate ?? addDays(deadlineDate!, -horizonDays);
  const end = deadlineDate ?? item.endDate;
  if (!inRange(today, start, end)) return [];
  const daysToDeadline = deadlineDate ? daysBetween(today, deadlineDate) : null;
  const approaching = daysToDeadline !== null && daysToDeadline < DEADLINE_WARNING_DAYS;
  return [
    {
      id: `upcoming_reminder_or_deadline:${item.id}`,
      rule: 'upcoming_reminder_or_deadline',
      severity: approaching ? 'warning' : 'info',
      date: deadlineDate ?? reminderDate!,
      details: {
        phase: approaching ? 'deadline_approaching' : 'reminder_active',
        item: {
          id: item.id,
          title: item.title,
          stream: item.stream,
          processArea: item.processArea,
          ownerRole: item.ownerRole,
          startDate: item.startDate,
          endDate: item.endDate,
          reminderDate: item.reminderDate,
          deadlineDate: item.deadlineDate,
        },
        daysToDeadline,
      },
    },
  ];
}

/**
 * Runs every rule. Capacity, role-floor and collision rules cover deploys and days in
 * `from..to`. The lead rule covers every slot in `today..today+horizonDays` that also falls
 * in `from..to` (R4.3: the upcoming planning horizon). Reminders are judged on `today` alone,
 * whatever the range, because they are "act now" banners.
 */
export function evaluateFindings(index: CapacityIndex, options: EvaluateOptions): Evaluation {
  const horizonDays = options.horizonDays ?? DEFAULT_HORIZON_DAYS;
  const { from, to, today } = options;
  const horizonEnd = addDays(today, horizonDays);
  const findings: Finding[] = [];
  const unknowns: Unknown[] = [];

  if (!index.hasOperationsCalendar()) {
    unknowns.push({
      check: 'operations_calendar',
      reason: 'calendar_not_found',
      calendarCode: index.options.operationsCalendarCode,
    });
  }

  const slotsInRange = index.workspace.deploySlots.filter((s) => inRange(s.deployDate, from, to));
  const activeDeployDates = new Set(slotsInRange.filter(isActiveDeploy).map((s) => s.deployDate));

  for (const slot of slotsInRange) {
    findings.push(...deployTeamLowCapacity(index, slot));
    findings.push(...deployEventCollisions(index, slot));
    if (inRange(slot.deployDate, today, horizonEnd)) {
      findings.push(...deployLeadProblems(index, slot));
    }
  }
  for (const date of eachDay(from, to)) {
    findings.push(...roleFloorBreaches(index, date, activeDeployDates.has(date)));
  }
  for (const item of index.workspace.planningItems) {
    findings.push(...reminderFinding(item, today, horizonDays));
  }

  findings.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.rule.localeCompare(b.rule) ||
      a.id.localeCompare(b.id),
  );

  const bySeverity: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  const byRule = Object.fromEntries(FINDING_RULES.map((r) => [r, 0])) as Record<FindingRule, number>;
  for (const f of findings) {
    bySeverity[f.severity]++;
    byRule[f.rule]++;
  }

  return { from, to, today, horizonDays, findings, counts: { bySeverity, byRule }, unknowns };
}
