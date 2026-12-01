import type { Team } from '../../shared/index.js';

/**
 * The rotation team the form acts on. The choice is remembered by name, not id: a visitor's
 * first write forks a sandbox that renumbers every record, and an id kept from before the fork
 * names no team (PR #8 review: Preview then failed with HTTP 400). Team names are unique per
 * workspace (teams_ws_name_uidx) and survive the fork. A choice that is not a rotation team
 * falls back to the slot's lead team, then to the first rotation team, so the request always
 * sends the team the dropdown shows.
 */
export function resolveRotationTeam(
  rotation: readonly Team[],
  chosenName: string | null,
  slotLeadTeamId: string | null,
): Team | null {
  return (
    rotation.find((t) => t.name === chosenName) ??
    rotation.find((t) => t.id === slotLeadTeamId) ??
    rotation[0] ??
    null
  );
}
