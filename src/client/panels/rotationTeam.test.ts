import { describe, expect, it } from 'vitest';
import type { Team } from '../../shared/index.js';
import { resolveRotationTeam } from './rotationTeam.js';

const team = (id: string, name: string): Team => ({
  id,
  workspaceId: 'w',
  name,
  shortCode: name.slice(0, 3),
  color: '#000000',
  participatesInDeployRotation: true,
  rotationOrder: 1,
  minDevsOnDeploy: 1,
});

describe('resolveRotationTeam', () => {
  // After a fork every id is new; the same names come back with other ids.
  const afterFork = [team('new-1', 'Platform'), team('new-2', 'Walter')];

  it('keeps the chosen team across a fork, by name', () => {
    expect(resolveRotationTeam(afterFork, 'Walter', 'new-1')?.id).toBe('new-2');
  });

  it('falls back to the slot’s lead team, then the first rotation team', () => {
    expect(resolveRotationTeam(afterFork, null, 'new-2')?.id).toBe('new-2');
    expect(resolveRotationTeam(afterFork, 'CRM', 'not-in-rotation')?.id).toBe('new-1');
    expect(resolveRotationTeam([], 'Walter', null)).toBeNull();
  });
});
