/** Shapes returned by the API, as the panel reads them. */
import type { ServiceSettings } from '@oxcloud/contracts';
import type { DeploymentStatus, Role } from '@oxcloud/contracts/states';
import type { SourceRef } from './format';

export type { ServiceSettings, SourceRef };

export interface Me {
  user: { id: string; name: string; email: string; isOperator: boolean };
  sessionId: string;
  workspaces: { id: string; name: string; role: Role }[];
}

export interface ReleaseSummary {
  id: string;
  deploymentId: string;
  number: number;
  source: SourceRef;
  trigger: string;
  actorName: string | null;
  imageId: string;
  imageSizeBytes: number | null;
  createdAt: string;
}

export interface Urls {
  host: string | null;
  loopback: string | null;
}

export interface RevisionDiff {
  settings: { field: string; from: unknown; to: unknown }[];
  variables: { added: string[]; removed: string[]; changed: string[] };
}

export interface Permissions {
  deploy: boolean;
  control: boolean;
  configure: boolean;
  logs: boolean;
  terminal: boolean;
  secrets: boolean;
  domains: boolean;
  delete: boolean;
  createEnvironment: boolean;
  manageProtection: boolean;
}

export interface Incident {
  id: string;
  kind: string;
  message: string;
  recommendation: string | null;
  evidence: unknown;
  deploymentId: string | null;
  instanceId: string | null;
  openedAt: string;
  resolvedAt: string | null;
}

export interface EnvironmentView {
  id: string;
  name: 'production' | 'staging';
  hostLabel: string;
  desiredState: 'running' | 'stopped';
  observedState: string;
  protected: boolean;
  autoDeploy: boolean;
  branch: string | null;
  nextRestartAt: string | null;
  restartFailures: number;
  urls: Urls;
  domains: { id: string; hostname: string; status: string }[];
  settings: ServiceSettings | null;
  configRevision: number | null;
  activeRelease: ReleaseSummary | null;
  latestDeployment: {
    id: string;
    number: number;
    status: DeploymentStatus;
    trigger: string;
    actorName: string | null;
    queuedAt: string;
    finishedAt: string | null;
    errorMessage: string | null;
  } | null;
  instance: {
    id: string;
    name: string;
    state: string;
    startedAt: string | null;
    restartCount: number;
    lastHealthAt: string | null;
    lastHealthOk: boolean | null;
  } | null;
  openIncidents: Incident[];
  pendingChanges: (RevisionDiff & { requiresBuild: boolean }) | null;
  permissions: Permissions;
}

export interface EnvironmentDetail extends EnvironmentView {
  app: { id: string; name: string; type: 'api' | 'site' | 'bot'; source: SourceRef };
  project: { id: string; name: string; workspaceId: string };
}

export interface ProjectApp {
  id: string;
  name: string;
  type: 'api' | 'site' | 'bot';
  source: SourceRef;
  environments: {
    id: string;
    name: string;
    desiredState: string;
    observedState: string;
    urls: Urls;
    activeRelease: ReleaseSummary | null;
    latestStatus: DeploymentStatus | null;
    changedAt: string;
  }[];
}

export interface DeploymentDetail {
  id: string;
  number: number;
  status: DeploymentStatus;
  trigger: string;
  source: SourceRef;
  actorName: string | null;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequestedAt: string | null;
  steps: {
    name: string;
    status: string;
    reason: string | null;
    durationMs: number | null;
    startedAt: string | null;
    finishedAt: string | null;
  }[];
  artifact: {
    imageId: string;
    sizeBytes: number | null;
    removedAt: string | null;
    removedReason: string | null;
  } | null;
  configNumber: number;
  changes: RevisionDiff;
  previous: ReleaseSummary | null;
  releaseId: string | null;
  isActive: boolean;
  environment: { id: string; name: string; activeReleaseId: string | null };
  app: { id: string; name: string; type: string };
  canCancel: boolean;
  canRetry: boolean;
}

export interface RollbackPreview {
  eligible: boolean;
  reason: string | null;
  from: { releaseId: string; deploymentNumber: number; source: SourceRef; imageId: string } | null;
  to: { releaseId: string; deploymentNumber: number; source: SourceRef; imageId: string; createdAt: string };
  settingsDiff: RevisionDiff['settings'];
  missingKeys: string[];
  impact: string;
  dataRisk: string;
}

export interface DeploymentRow {
  id: string;
  number: number;
  status: DeploymentStatus;
  trigger: string;
  source: SourceRef;
  actorName: string | null;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ReleaseRow {
  id: string;
  deploymentId: string;
  number: number;
  trigger: string;
  source: SourceRef;
  actorName: string | null;
  createdAt: string;
  active: boolean;
  imageId: string;
  imageRemovedReason: string | null;
}

export interface LogEntry {
  id: number;
  ts: string;
  source: string;
  stream: string;
  level: string;
  message: string;
  truncated: boolean;
  deploymentId: string | null;
  instanceId: string | null;
}
