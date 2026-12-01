import type { Finding, LeadProblem } from '../../shared/index.js';
import { formatDate, formatList, t, type MessageKey } from './index.js';

// The engine reports findings as codes and numbers (work-planner:WORK-PLANNER-U3); this is the
// only place that turns them into words. It never judges: severity and every number come from
// the finding as the server computed it.

export interface NameLookup {
  team(id: string | null): string | undefined;
  person(id: string | null): string | undefined;
}

const LEAD_PROBLEM_KEYS: Record<LeadProblem, MessageKey> = {
  unassigned: 'finding.lead.unassigned',
  lead_unknown: 'finding.lead.lead_unknown',
  lead_inactive: 'finding.lead.lead_inactive',
  lead_not_in_team: 'finding.lead.lead_not_in_team',
  lead_unavailable: 'finding.lead.lead_unavailable',
  lead_limited: 'finding.lead.lead_limited',
};

export function describeFinding(f: Finding, names: NameLookup): string {
  switch (f.rule) {
    case 'deploy_team_low_capacity': {
      const d = f.details;
      if (d.reason === 'lead_team_unassigned') return t('finding.leadTeamUnassigned');
      return t('finding.lowCapacity', {
        team: names.team(d.teamId) ?? t('finding.unknownTeam'),
        confirmed: d.developers.confirmed,
        worstCase: d.developers.worstCase,
        total: d.developers.total,
        min: d.minDevsOnDeploy,
      });
    }
    case 'role_floor_breach': {
      const d = f.details;
      return t('finding.roleFloor', {
        role: d.role,
        confirmed: d.availability.confirmed,
        worstCase: d.availability.worstCase,
        total: d.availability.total,
        floor: d.floor,
        floorKind: t(d.floorKind === 'weekday' ? 'finding.floorKind.weekday' : 'finding.floorKind.deploy_day'),
      });
    }
    case 'deploy_lead_missing_or_absent': {
      const d = f.details;
      const problems = formatList(d.problems.map((p) => t(LEAD_PROBLEM_KEYS[p])));
      if (!d.leadPersonId) return t('finding.leadNoPerson', { problems });
      const lead = names.person(d.leadPersonId) ?? t('finding.unknownPerson');
      return t('finding.lead', { lead, problems });
    }
    case 'deploy_event_collision': {
      const d = f.details;
      if (d.reason === 'operations_holiday') return t('finding.holidayCollision', { name: d.holiday.name });
      const text = t(d.reason === 'freeze_window' ? 'finding.freezeCollision' : 'finding.eventCollision', {
        title: d.item.title,
      });
      return d.item.isTentative ? t('finding.tentativeSuffix', { text }) : text;
    }
    case 'upcoming_reminder_or_deadline': {
      const d = f.details;
      if (d.phase === 'deadline_approaching') {
        if (d.daysToDeadline === 0) return t('finding.deadlineToday', { title: d.item.title });
        return t('finding.deadlineApproaching', { title: d.item.title, days: d.daysToDeadline ?? 0 });
      }
      if (d.item.deadlineDate && d.daysToDeadline !== null) {
        return t('finding.reminderActiveDeadline', {
          title: d.item.title,
          deadline: formatDate(d.item.deadlineDate),
          days: d.daysToDeadline,
        });
      }
      return t('finding.reminderActive', { title: d.item.title });
    }
  }
}

/** The deploy slot a finding is about, when it is about one. */
export function findingSlotId(f: Finding): string | null {
  return 'slotId' in f.details ? f.details.slotId : null;
}
