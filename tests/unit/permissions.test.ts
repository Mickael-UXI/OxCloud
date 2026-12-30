import { type Actor, can, canManageRole } from '@oxcloud/core';
import { describe, expect, it } from 'vitest';

const grant = {
  canDeployProduction: false,
  canViewLogs: true,
  canUseTerminal: false,
  canManageSecrets: false,
};
const developer: Actor = { userId: 'd', role: 'developer', grant };
const viewer: Actor = { userId: 'v', role: 'viewer', grant: { ...grant, canUseTerminal: true } };
const production = { name: 'production', protected: false };
const staging = { name: 'staging', protected: false };

describe('authorization', () => {
  it('requires a project grant from developers and viewers', () => {
    expect(can({ ...developer, grant: null }, 'app.read')).toBe(false);
    expect(can(developer, 'app.read')).toBe(true);
  });

  it('never lets a viewer change anything, whatever the grant says', () => {
    for (const action of ['app.deploy', 'app.control', 'app.terminal', 'app.secrets', 'app.logs'] as const) {
      expect(can(viewer, action, staging)).toBe(false);
    }
  });

  it('honours production and protected restrictions', () => {
    expect(can(developer, 'app.deploy', staging)).toBe(true);
    expect(can(developer, 'app.deploy', production)).toBe(false);
    expect(can(developer, 'app.control', { name: 'staging', protected: true })).toBe(false);
  });

  it('keeps billing and removal away from developers', () => {
    expect(can(developer, 'billing.manage')).toBe(false);
    expect(can(developer, 'app.delete')).toBe(false);
    expect(can({ userId: 'a', role: 'admin', grant: null }, 'billing.manage')).toBe(false);
  });

  it('lets administrators manage only roles below their own', () => {
    expect(canManageRole('admin', 'developer')).toBe(true);
    expect(canManageRole('admin', 'admin')).toBe(false);
    expect(canManageRole('admin', 'owner')).toBe(false);
    expect(canManageRole('developer', 'viewer')).toBe(false);
  });
});
