import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => at('created_at').notNull().defaultNow();

/* Identity (tables required by the authentication library). */

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  isOperator: boolean('is_operator').notNull().default(false),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: at('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [index('session_user_idx').on(t.userId)],
);

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: at('access_token_expires_at'),
    refreshTokenExpiresAt: at('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
);

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: at('expires_at').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
);

export const rateLimit = pgTable('rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
});

/* Workspaces and access. */

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  createdAt: createdAt(),
});

export const memberships = pgTable(
  'memberships',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index('memberships_user_idx').on(t.userId)],
);

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull(),
    projectIds: jsonb('project_ids').$type<string[]>().notNull().default([]),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: text('invited_by').notNull(),
    expiresAt: at('expires_at').notNull(),
    acceptedAt: at('accepted_at'),
    revokedAt: at('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('invitations_workspace_idx').on(t.workspaceId)],
);

export const projects = pgTable(
  'projects',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: createdAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [uniqueIndex('projects_slug_unique').on(t.workspaceId, t.slug).where(sql`${t.deletedAt} is null`)],
);

export const projectGrants = pgTable(
  'project_grants',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    canDeployProduction: boolean('can_deploy_production').notNull().default(true),
    canViewLogs: boolean('can_view_logs').notNull().default(true),
    canUseTerminal: boolean('can_use_terminal').notNull().default(false),
    canManageSecrets: boolean('can_manage_secrets').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/* Services. */

export interface SourceRef {
  kind: 'example' | 'github';
  exampleId?: string;
  variant?: string;
  installationId?: string;
  repoFullName?: string;
  branch?: string;
  rootDir?: string;
  commitSha?: string;
  commitMessage?: string;
  commitAuthor?: string;
}

export const applications = pgTable(
  'applications',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    type: text('type').notNull(),
    source: jsonb('source').$type<SourceRef>().notNull(),
    createdAt: createdAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    uniqueIndex('applications_slug_unique').on(t.projectId, t.slug).where(sql`${t.deletedAt} is null`),
    index('applications_workspace_idx').on(t.workspaceId),
  ],
);

export const environments = pgTable(
  'environments',
  {
    id: id(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Globally unique DNS label of the generated address. */
    hostLabel: text('host_label').notNull().unique(),
    loopbackPort: integer('loopback_port'),
    desiredState: text('desired_state').notNull().default('running'),
    observedState: text('observed_state').notNull().default('stopped'),
    /** Bumped by every deliberate action. A deployment is current only if it matches. */
    intentRevision: integer('intent_revision').notNull().default(0),
    /** Bumped on every lease acquisition and sent to the runner with each command. */
    fencingToken: integer('fencing_token').notNull().default(0),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: at('lease_expires_at'),
    activeReleaseId: uuid('active_release_id').references((): AnyPgColumn => releases.id, {
      onDelete: 'set null',
    }),
    deploymentCounter: integer('deployment_counter').notNull().default(0),
    autoDeploy: boolean('auto_deploy').notNull().default(false),
    branch: text('branch'),
    /** Only owners and administrators may publish to a protected environment. */
    protected: boolean('protected').notNull().default(false),
    currentConfigRevisionId: uuid('current_config_revision_id'),
    restartFailures: integer('restart_failures').notNull().default(0),
    restartWindowStartedAt: at('restart_window_started_at'),
    nextRestartAt: at('next_restart_at'),
    createdAt: createdAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    uniqueIndex('environments_name_unique').on(t.applicationId, t.name).where(sql`${t.deletedAt} is null`),
    uniqueIndex('environments_port_unique')
      .on(t.loopbackPort)
      .where(sql`${t.deletedAt} is null and ${t.loopbackPort} is not null`),
    index('environments_workspace_idx').on(t.workspaceId),
  ],
);

export interface ConfigVariableRef {
  key: string;
  scope: string;
  secret: boolean;
  versionId: string;
}

export const configRevisions = pgTable(
  'config_revisions',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
    variables: jsonb('variables').$type<ConfigVariableRef[]>().notNull().default([]),
    changedKeys: jsonb('changed_keys').$type<string[]>().notNull().default([]),
    createdBy: text('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('config_revision_number_unique').on(t.environmentId, t.number)],
);

export const variables = pgTable(
  'variables',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    scope: text('scope').notNull(),
    secret: boolean('secret').notNull().default(true),
    currentVersionId: uuid('current_version_id'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('variables_key_unique').on(t.environmentId, t.key)],
);

export const variableVersions = pgTable(
  'variable_versions',
  {
    id: id(),
    variableId: uuid('variable_id')
      .notNull()
      .references(() => variables.id, { onDelete: 'cascade' }),
    /** Ciphertext is erased once the version is revoked and no instance holds it. */
    ciphertext: text('ciphertext'),
    keyVersion: integer('key_version').notNull(),
    revokedAt: at('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('variable_versions_variable_idx').on(t.variableId)],
);

export const domains = pgTable(
  'domains',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    hostname: text('hostname').notNull(),
    verificationToken: text('verification_token').notNull(),
    status: text('status').notNull().default('pending'),
    lastError: text('last_error'),
    verifiedAt: at('verified_at'),
    createdAt: createdAt(),
    removedAt: at('removed_at'),
  },
  (t) => [
    // Several services may claim a name; only the one that proves ownership can activate it.
    uniqueIndex('domains_active_unique')
      .on(t.hostname)
      .where(sql`${t.removedAt} is null and ${t.status} = 'active'`),
    uniqueIndex('domains_claim_unique').on(t.environmentId, t.hostname).where(sql`${t.removedAt} is null`),
  ],
);

/** Records published through the local DNS simulation used in development and tests. */
export const simulatedDnsRecords = pgTable('simulated_dns_records', {
  name: text('name').primaryKey(),
  value: text('value').notNull(),
  createdAt: createdAt(),
});

/* GitHub. */

export const githubInstallations = pgTable(
  'github_installations',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    installationId: bigint('installation_id', { mode: 'number' }).notNull(),
    accountLogin: text('account_login').notNull(),
    suspendedAt: at('suspended_at'),
    removedAt: at('removed_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('github_installation_unique').on(t.installationId).where(sql`${t.removedAt} is null`)],
);

export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: id(),
  deliveryId: text('delivery_id').notNull().unique(),
  event: text('event').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  receivedAt: createdAt(),
  processedAt: at('processed_at'),
});

export const webhookTargets = pgTable(
  'webhook_targets',
  {
    deliveryId: uuid('delivery_id')
      .notNull()
      .references(() => webhookDeliveries.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    deploymentId: uuid('deployment_id'),
  },
  (t) => [primaryKey({ columns: [t.deliveryId, t.environmentId] })],
);

/* Publication. */

export const deployments = pgTable(
  'deployments',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    revision: integer('revision').notNull(),
    status: text('status').notNull().default('queued'),
    trigger: text('trigger').notNull(),
    actorId: text('actor_id'),
    source: jsonb('source').$type<SourceRef>().notNull(),
    configRevisionId: uuid('config_revision_id')
      .notNull()
      .references(() => configRevisions.id),
    rollbackOfId: uuid('rollback_of_id'),
    artifactId: uuid('artifact_id'),
    previousReleaseId: uuid('previous_release_id'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    downtimeMs: integer('downtime_ms'),
    cancelRequestedAt: at('cancel_requested_at'),
    queuedAt: at('queued_at').notNull().defaultNow(),
    startedAt: at('started_at'),
    finishedAt: at('finished_at'),
  },
  (t) => [
    uniqueIndex('deployments_number_unique').on(t.environmentId, t.number),
    index('deployments_env_time_idx').on(t.environmentId, t.queuedAt),
    index('deployments_status_idx').on(t.status),
  ],
);

export const deploymentSteps = pgTable(
  'deployment_steps',
  {
    deploymentId: uuid('deployment_id')
      .notNull()
      .references(() => deployments.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: text('status').notNull().default('pending'),
    reason: text('reason'),
    startedAt: at('started_at'),
    finishedAt: at('finished_at'),
  },
  (t) => [primaryKey({ columns: [t.deploymentId, t.name] })],
);

export const artifacts = pgTable(
  'artifacts',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    deploymentId: uuid('deployment_id').notNull(),
    imageId: text('image_id').notNull(),
    imageTag: text('image_tag').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    removedAt: at('removed_at'),
    removedReason: text('removed_reason'),
    createdAt: createdAt(),
  },
  (t) => [index('artifacts_env_idx').on(t.environmentId)],
);

export const releases = pgTable(
  'releases',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references((): AnyPgColumn => environments.id, { onDelete: 'cascade' }),
    deploymentId: uuid('deployment_id')
      .notNull()
      .references(() => deployments.id, { onDelete: 'cascade' }),
    artifactId: uuid('artifact_id')
      .notNull()
      .references(() => artifacts.id),
    configRevisionId: uuid('config_revision_id')
      .notNull()
      .references(() => configRevisions.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('releases_deployment_unique').on(t.deploymentId),
    index('releases_env_idx').on(t.environmentId, t.createdAt),
  ],
);

/* Runtime. */

export const runners = pgTable('runners', {
  id: text('id').primaryKey(),
  url: text('url').notNull(),
  info: jsonb('info').$type<Record<string, unknown>>().notNull().default({}),
  lastHeartbeatAt: at('last_heartbeat_at'),
});

export const instances = pgTable(
  'instances',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    deploymentId: uuid('deployment_id')
      .notNull()
      .references(() => deployments.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    state: text('state').notNull().default('starting'),
    startedAt: at('started_at'),
    stoppedAt: at('stopped_at'),
    exitCode: integer('exit_code'),
    oomKilled: boolean('oom_killed').notNull().default(false),
    healthFailures: integer('health_failures').notNull().default(0),
    lastHealthAt: at('last_health_at'),
    lastHealthOk: boolean('last_health_ok'),
    restartCount: integer('restart_count').notNull().default(0),
    logCursor: text('log_cursor'),
    createdAt: createdAt(),
    removedAt: at('removed_at'),
  },
  (t) => [
    index('instances_env_idx').on(t.environmentId, t.createdAt),
    uniqueIndex('instances_live_name_unique').on(t.name).where(sql`${t.removedAt} is null`),
  ],
);

export const resourceReservations = pgTable(
  'resource_reservations',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    deploymentId: uuid('deployment_id'),
    /** "service" counts against the plan, "candidate" only against node headroom. */
    kind: text('kind').notNull(),
    cpuMillis: integer('cpu_millis').notNull(),
    memoryMb: integer('memory_mb').notNull(),
    createdAt: createdAt(),
    releasedAt: at('released_at'),
  },
  (t) => [
    uniqueIndex('reservations_service_unique')
      .on(t.environmentId)
      .where(sql`${t.kind} = 'service' and ${t.releasedAt} is null`),
    index('reservations_workspace_idx').on(t.workspaceId),
  ],
);

export const incidents = pgTable(
  'incidents',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    deploymentId: uuid('deployment_id'),
    instanceId: uuid('instance_id'),
    kind: text('kind').notNull(),
    message: text('message').notNull(),
    recommendation: text('recommendation').notNull(),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    openedAt: at('opened_at').notNull().defaultNow(),
    resolvedAt: at('resolved_at'),
  },
  (t) => [index('incidents_env_idx').on(t.environmentId, t.openedAt)],
);

export const restartAttempts = pgTable(
  'restart_attempts',
  {
    id: id(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    incidentId: uuid('incident_id').references(() => incidents.id, { onDelete: 'set null' }),
    attempt: integer('attempt').notNull(),
    delayMs: integer('delay_ms').notNull(),
    scheduledAt: createdAt(),
    executedAt: at('executed_at'),
    outcome: text('outcome'),
  },
  (t) => [index('restart_attempts_env_idx').on(t.environmentId, t.scheduledAt)],
);

/* Observability. */

export const logEntries = pgTable(
  'log_entries',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id').notNull(),
    deploymentId: uuid('deployment_id'),
    instanceId: uuid('instance_id'),
    source: text('source').notNull(),
    stream: text('stream').notNull(),
    level: text('level'),
    ts: at('ts').notNull(),
    message: text('message').notNull(),
    truncated: boolean('truncated').notNull().default(false),
    /** Engine position of a runtime line, so a resumed collector never duplicates it. */
    sourceCursor: text('source_cursor'),
  },
  (t) => [
    index('logs_env_id_idx').on(t.environmentId, t.id),
    index('logs_deployment_idx').on(t.deploymentId, t.id),
    index('logs_ts_idx').on(t.ts),
    uniqueIndex('logs_cursor_unique')
      .on(t.instanceId, t.sourceCursor)
      .where(sql`${t.sourceCursor} is not null`),
  ],
);

export const logRetention = pgTable('log_retention', {
  environmentId: uuid('environment_id')
    .primaryKey()
    .references(() => environments.id, { onDelete: 'cascade' }),
  purgedUpToId: bigint('purged_up_to_id', { mode: 'number' }).notNull().default(0),
});

export const metricSamples = pgTable(
  'metric_samples',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    instanceId: uuid('instance_id'),
    ts: at('ts').notNull(),
    /** Seconds covered by the row: 0 for raw samples, the bucket size for rollups. */
    resolution: integer('resolution').notNull().default(0),
    cpuCores: doublePrecision('cpu_cores'),
    cpuPercent: doublePrecision('cpu_percent'),
    memoryBytes: bigint('memory_bytes', { mode: 'number' }),
    memoryPeakBytes: bigint('memory_peak_bytes', { mode: 'number' }),
    memoryLimitBytes: bigint('memory_limit_bytes', { mode: 'number' }),
    writableBytes: bigint('writable_bytes', { mode: 'number' }),
    volumeBytes: bigint('volume_bytes', { mode: 'number' }),
    httpRequests: integer('http_requests'),
    httpErrors: integer('http_errors'),
    httpLatencyMs: doublePrecision('http_latency_ms'),
  },
  (t) => [index('metrics_env_ts_idx').on(t.environmentId, t.resolution, t.ts)],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    result: text('result').notNull(),
    requestId: text('request_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('audit_workspace_idx').on(t.workspaceId, t.createdAt)],
);

export const terminalSessions = pgTable('terminal_sessions', {
  id: id(),
  environmentId: uuid('environment_id')
    .notNull()
    .references(() => environments.id, { onDelete: 'cascade' }),
  instanceId: uuid('instance_id')
    .notNull()
    .references(() => instances.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  authSessionId: text('auth_session_id').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: at('expires_at').notNull(),
  usedAt: at('used_at'),
  closedAt: at('closed_at'),
  closeReason: text('close_reason'),
  createdAt: createdAt(),
});

/* Billing. */

export const subscriptions = pgTable('subscriptions', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  planId: text('plan_id').notNull().default('free'),
  planVersion: integer('plan_version').notNull(),
  status: text('status').notNull().default('active'),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  currentPeriodEnd: at('current_period_end'),
  graceUntil: at('grace_until'),
  provider: text('provider').notNull().default('simulation'),
  providerCustomerId: text('provider_customer_id'),
  providerSubscriptionId: text('provider_subscription_id'),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

/** State held by the billing simulation, standing in for the remote provider. */
export const simulatedSubscriptions = pgTable('simulated_subscriptions', {
  id: text('id').primaryKey(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  planId: text('plan_id').notNull(),
  status: text('status').notNull(),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  currentPeriodEnd: at('current_period_end').notNull(),
});

export const billingEvents = pgTable(
  'billing_events',
  {
    id: id(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    type: text('type').notNull(),
    receivedAt: createdAt(),
    processedAt: at('processed_at'),
  },
  (t) => [uniqueIndex('billing_events_unique').on(t.provider, t.eventId)],
);

export const invoices = pgTable(
  'invoices',
  {
    id: id(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerInvoiceId: text('provider_invoice_id').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    status: text('status').notNull(),
    url: text('url'),
    issuedAt: at('issued_at').notNull(),
  },
  (t) => [uniqueIndex('invoices_provider_unique').on(t.provider, t.providerInvoiceId)],
);

/* Coordination. */

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: id(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
    publishedAt: at('published_at'),
    /** Set by the worker; a published event without it is picked up again. */
    completedAt: at('completed_at'),
  },
  (t) => [index('outbox_pending_idx').on(t.publishedAt, t.createdAt)],
);

export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    actorId: text('actor_id').notNull(),
    operation: text('operation').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    status: integer('status'),
    response: jsonb('response').$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.actorId, t.operation, t.key] })],
);

/** Messages captured instead of being sent while running in local mode. */
export const devEmails = pgTable('dev_emails', {
  id: id(),
  recipient: text('recipient').notNull(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  createdAt: createdAt(),
});
