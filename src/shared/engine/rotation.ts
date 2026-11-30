// Deploy Lead Team rotation (work-planner:WORK-PLANNER-R2): each rotating team leads a run of
// consecutive *active* deploys (default 4, `Deploy Schedule!C` in `Team Planning.xlsx`), then the
// next team in `rotationOrder` takes over. Slots that do not ship (`no_deploy`, `freeze`) do not
// use up a team's turn. That convention came from the synthetic seed and is CONTRADICTED by the
// real workbook, where a turn counts every week shipped or not (measured 2026-11-30; open as I10
// in §6 of docs/planning/WORK-PLANNER-DESIGN.md until the operator decides).
//
// Editing one slot ripples: the caller names an anchor slot, the team that leads it and which
// deploy of that team's turn it is; every active slot from the anchor on is re-derived and every
// slot before it is left alone. The result is a proposal — nothing here writes.

import type { DeploySlot, DeployStatus, Team } from '../types.js';

export const DEFAULT_DEPLOYS_PER_TEAM = 4;

/** Statuses that ship and so need a lead team, a lead and capacity. */
export const ACTIVE_DEPLOY_STATUSES: ReadonlySet<DeployStatus> = new Set([
  'deploy',
  'bugfix_only',
]);

export function isActiveDeploy(slot: Pick<DeploySlot, 'status'>): boolean {
  return ACTIVE_DEPLOY_STATUSES.has(slot.status);
}

export class RotationError extends Error {
  constructor(
    readonly code:
      | 'no_rotating_teams'
      | 'anchor_slot_not_found'
      | 'anchor_slot_inactive'
      | 'team_not_in_rotation'
      | 'position_out_of_range',
    message: string,
  ) {
    super(message);
    this.name = 'RotationError';
  }
}

/** Teams taking part in the rotation, in rotation order (unordered teams last, by name). */
export function rotationTeams(teams: Team[]): Team[] {
  return teams
    .filter((t) => t.participatesInDeployRotation)
    .sort(
      (a, b) =>
        (a.rotationOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.rotationOrder ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name),
    );
}

export interface RotationRequest {
  slots: Array<Pick<DeploySlot, 'id' | 'deployDate' | 'status' | 'leadTeamId'>>;
  teams: Team[];
  anchorSlotId: string;
  /** Team that leads the anchor slot. */
  teamId: string;
  /** Which deploy of the team's turn the anchor is, 1-based. Default 1 (the turn starts here). */
  position?: number;
  deploysPerTeam?: number;
}

export interface RotationAssignment {
  slotId: string;
  deployDate: string;
  previousTeamId: string | null;
  teamId: string;
  /** 1-based position of this deploy within the team's turn. */
  turnPosition: number;
  changed: boolean;
}

export function planRotation(req: RotationRequest): RotationAssignment[] {
  const perTeam = req.deploysPerTeam ?? DEFAULT_DEPLOYS_PER_TEAM;
  const position = req.position ?? 1;
  const order = rotationTeams(req.teams);
  if (order.length === 0) {
    throw new RotationError('no_rotating_teams', 'No team participates in the deploy rotation');
  }
  if (!Number.isInteger(perTeam) || perTeam < 1) {
    throw new RotationError('position_out_of_range', 'deploysPerTeam must be a positive integer');
  }
  if (!Number.isInteger(position) || position < 1 || position > perTeam) {
    throw new RotationError(
      'position_out_of_range',
      `position must be between 1 and ${perTeam}`,
    );
  }
  const teamIndex = order.findIndex((t) => t.id === req.teamId);
  if (teamIndex < 0) {
    throw new RotationError('team_not_in_rotation', 'Team does not participate in the rotation');
  }

  const sorted = [...req.slots].sort((a, b) => a.deployDate.localeCompare(b.deployDate));
  const anchorAt = sorted.findIndex((s) => s.id === req.anchorSlotId);
  if (anchorAt < 0) {
    throw new RotationError('anchor_slot_not_found', 'Anchor deploy slot not found');
  }
  if (!isActiveDeploy(sorted[anchorAt]!)) {
    throw new RotationError(
      'anchor_slot_inactive',
      'Anchor deploy slot does not ship (no_deploy or freeze)',
    );
  }

  const out: RotationAssignment[] = [];
  // `step` counts active deploys from the start of the anchor team's turn.
  let step = position - 1;
  for (const slot of sorted.slice(anchorAt)) {
    if (!isActiveDeploy(slot)) continue;
    const team = order[(teamIndex + Math.floor(step / perTeam)) % order.length]!;
    out.push({
      slotId: slot.id,
      deployDate: slot.deployDate,
      previousTeamId: slot.leadTeamId,
      teamId: team.id,
      turnPosition: (step % perTeam) + 1,
      changed: slot.leadTeamId !== team.id,
    });
    step++;
  }
  return out;
}
