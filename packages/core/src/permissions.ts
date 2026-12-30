import type { Role } from '@oxcloud/contracts';

export type Action =
  | 'workspace.read'
  | 'workspace.manage'
  | 'billing.read'
  | 'billing.manage'
  | 'members.manage'
  | 'audit.read'
  | 'project.create'
  | 'project.manage'
  | 'app.read'
  | 'app.create'
  | 'app.configure'
  | 'app.deploy'
  | 'app.control'
  | 'app.delete'
  | 'app.logs'
  | 'app.terminal'
  | 'app.secrets'
  | 'app.domains';

export interface ProjectGrant {
  canDeployProduction: boolean;
  canViewLogs: boolean;
  canUseTerminal: boolean;
  canManageSecrets: boolean;
}

export interface Actor {
  userId: string;
  role: Role;
  /** Grant for the project being accessed. Only developers and viewers need one. */
  grant: ProjectGrant | null;
}

export interface EnvironmentScope {
  name: string;
  protected: boolean;
}

const WORKSPACE_ACTIONS: Partial<Record<Action, readonly Role[]>> = {
  'workspace.read': ['owner', 'admin', 'developer', 'viewer'],
  'workspace.manage': ['owner'],
  'billing.read': ['owner', 'admin'],
  'billing.manage': ['owner'],
  'members.manage': ['owner', 'admin'],
  'audit.read': ['owner', 'admin'],
  'project.create': ['owner', 'admin'],
};

/** Single authorization rule used by HTTP handlers, streams and queued work. */
export function can(actor: Actor, action: Action, environment?: EnvironmentScope): boolean {
  const workspaceRoles = WORKSPACE_ACTIONS[action];
  if (workspaceRoles) return workspaceRoles.includes(actor.role);
  if (actor.role === 'owner' || actor.role === 'admin') return true;

  const grant = actor.grant;
  if (!grant) return false;
  if (action === 'app.read') return true;
  if (actor.role === 'viewer') return false;

  // Changing what an environment runs counts as publishing to it: settings, branch and
  // variables all end up in the next version.
  const mayChange =
    !environment ||
    (!environment.protected && (environment.name !== 'production' || grant.canDeployProduction));

  switch (action) {
    case 'app.create':
      return true;
    case 'app.configure':
    case 'app.deploy':
    case 'app.control':
      return mayChange;
    case 'app.secrets':
      return grant.canManageSecrets && mayChange;
    case 'app.logs':
      return grant.canViewLogs;
    case 'app.terminal':
      return grant.canUseTerminal;
    default:
      return false;
  }
}

/** Administrators manage only roles below their own; ownership never changes hands here. */
export function canManageRole(actorRole: Role, targetRole: Role): boolean {
  if (actorRole === 'owner') return true;
  if (actorRole === 'admin') return targetRole === 'developer' || targetRole === 'viewer';
  return false;
}
