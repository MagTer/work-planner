// Deploy Lead availability and candidate ranking (work-planner:WORK-PLANNER-R2, R4.3).
//
// A lead is needed on the deploy day and the working day after it (follow-up on what shipped);
// both the ranker and the `deploy_lead_missing_or_absent` rule judge a person through
// `leadCoverage`, so "who can lead" and "this lead is a problem" can never disagree.
// The follow-up day and the ranking order are inferences (I6, I8 in §6 of
// docs/planning/archive/2026-12-01-work-planner-design.md), not operator decisions.

import type { DeploySlot } from '../types.js';
import { addDays, eachDay, isWeekend, isoWeekStart } from './dates.js';
import type { CapacityIndex, UnavailabilityReason } from './availability.js';

/**
 * - `available`: fully present on both days, nothing preliminary.
 * - `limited`: partly away (half day) or preliminarily away on at least one of the days.
 * - `unavailable`: certainly away the whole of at least one of the days.
 */
export type LeadAvailability = 'available' | 'limited' | 'unavailable';

export interface LeadDay {
  date: string;
  confirmed: number;
  worstCase: number;
  reasons: UnavailabilityReason[];
}

export interface LeadCoverage {
  status: LeadAvailability;
  deployDay: LeadDay;
  followUpDay: LeadDay;
}

/** The working day after `date`, skipping weekends (a Friday deploy is followed up on Monday). */
export function followUpDay(date: string): string {
  let d = addDays(date, 1);
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
}

function leadDay(index: CapacityIndex, personId: string, date: string): LeadDay {
  const pd = index.personDay(personId, date);
  const av = index.personAvailability(personId, date);
  return { date, confirmed: av.confirmed, worstCase: av.worstCase, reasons: pd.reasons };
}

function classify(day: LeadDay): LeadAvailability {
  if (day.confirmed <= 0) return 'unavailable';
  if (day.worstCase < 1) return 'limited';
  return 'available';
}

const SEVERITY: Record<LeadAvailability, number> = { available: 0, limited: 1, unavailable: 2 };

export function leadCoverage(index: CapacityIndex, personId: string, deployDate: string): LeadCoverage {
  const deployDay = leadDay(index, personId, deployDate);
  const after = leadDay(index, personId, followUpDay(deployDate));
  const a = classify(deployDay);
  const b = classify(after);
  return { status: SEVERITY[a] >= SEVERITY[b] ? a : b, deployDay, followUpDay: after };
}

export interface LeadCandidate {
  personId: string;
  displayName: string;
  role: string;
  teamWeight: number;
  coverage: LeadCoverage;
  /** Confirmed / worst-case available person-days over the weekdays of the deploy week. */
  week: { weekdays: number; confirmedDays: number; worstCaseDays: number };
  /** 1-based rank, 1 = best candidate. */
  rank: number;
}

export interface RankLeadOptions {
  /** Restrict candidates to these roles. Default: every member of the lead team. */
  roles?: string[];
}

/**
 * Members of the slot's lead team ranked by actual availability during the deploy week.
 * Order: coverage of deploy day + follow-up day (available, limited, unavailable), then
 * worst-case available days that week (a planner wants the lead who is there even if every
 * preliminary absence happens), then confirmed days, then team weight (a full member
 * before a split one), then name and id so the order is total and stable.
 * Inactive people are never candidates. Returns [] when the slot has no lead team.
 */
export function rankLeadCandidates(
  index: CapacityIndex,
  slot: Pick<DeploySlot, 'deployDate' | 'leadTeamId'>,
  options: RankLeadOptions = {},
): LeadCandidate[] {
  if (!slot.leadTeamId) return [];
  const roleFilter = options.roles && options.roles.length > 0 ? new Set(options.roles) : null;
  const weekStart = isoWeekStart(slot.deployDate);
  const weekdays = eachDay(weekStart, addDays(weekStart, 4));

  const candidates = index.activePeople.flatMap((p) => {
    const membership = p.teams.find((t) => t.teamId === slot.leadTeamId);
    if (!membership) return [];
    if (roleFilter && !roleFilter.has(p.role)) return [];
    let confirmedDays = 0;
    let worstCaseDays = 0;
    for (const d of weekdays) {
      const av = index.personAvailability(p.id, d);
      confirmedDays += av.confirmed;
      worstCaseDays += av.worstCase;
    }
    return [
      {
        personId: p.id,
        displayName: p.displayName,
        role: p.role,
        teamWeight: membership.weight,
        coverage: leadCoverage(index, p.id, slot.deployDate),
        week: { weekdays: weekdays.length, confirmedDays, worstCaseDays },
        rank: 0,
      },
    ];
  });

  candidates.sort(
    (a, b) =>
      SEVERITY[a.coverage.status] - SEVERITY[b.coverage.status] ||
      b.week.worstCaseDays - a.week.worstCaseDays ||
      b.week.confirmedDays - a.week.confirmedDays ||
      b.teamWeight - a.teamWeight ||
      a.displayName.localeCompare(b.displayName) ||
      a.personId.localeCompare(b.personId),
  );
  candidates.forEach((c, i) => {
    c.rank = i + 1;
  });
  return candidates;
}
