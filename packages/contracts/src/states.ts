export const APP_TYPES = ['api', 'site', 'bot'] as const;
export type AppType = (typeof APP_TYPES)[number];

export const RUNTIMES = ['node', 'python', 'static', 'dockerfile'] as const;
export type Runtime = (typeof RUNTIMES)[number];

export const ENVIRONMENT_NAMES = ['production', 'staging'] as const;
export type EnvironmentName = (typeof ENVIRONMENT_NAMES)[number];

export const DEPLOYMENT_STATUSES = [
  'queued',
  'fetching',
  'building',
  'starting',
  'checking',
  'promoting',
  'succeeded',
  'failed',
  'canceled',
  'superseded',
] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];

export const TERMINAL_DEPLOYMENT_STATUSES: readonly DeploymentStatus[] = [
  'succeeded',
  'failed',
  'canceled',
  'superseded',
];

export function isTerminalStatus(status: string): boolean {
  return (TERMINAL_DEPLOYMENT_STATUSES as readonly string[]).includes(status);
}

export const DEPLOY_STEPS = ['fetch', 'build', 'start', 'check', 'promote'] as const;
export type DeployStep = (typeof DEPLOY_STEPS)[number];

export const STEP_STATUSES = ['pending', 'running', 'succeeded', 'failed', 'skipped'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const DEPLOY_TRIGGERS = ['manual', 'push', 'rollback', 'retry', 'config'] as const;
export type DeployTrigger = (typeof DEPLOY_TRIGGERS)[number];

export const DESIRED_STATES = ['running', 'stopped'] as const;
export type DesiredState = (typeof DESIRED_STATES)[number];

export const INSTANCE_STATES = [
  'starting',
  'healthy',
  'degraded',
  'restarting',
  'stopped',
  'crash_loop',
  'unknown',
] as const;
export type InstanceState = (typeof INSTANCE_STATES)[number];

export const ENVIRONMENT_ACTIONS = ['start', 'stop', 'restart'] as const;
export type EnvironmentAction = (typeof ENVIRONMENT_ACTIONS)[number];

export const ROLES = ['owner', 'admin', 'developer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const VARIABLE_SCOPES = ['runtime', 'build', 'both'] as const;
export type VariableScope = (typeof VARIABLE_SCOPES)[number];

export const LOG_SOURCES = ['build', 'runtime', 'platform'] as const;
export type LogSource = (typeof LOG_SOURCES)[number];

export const INCIDENT_KINDS = ['exit', 'oom', 'health', 'crash_loop', 'deploy_failed'] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];

export const METRIC_RANGES = ['15m', '1h', '24h', '7d'] as const;
export type MetricRange = (typeof METRIC_RANGES)[number];
