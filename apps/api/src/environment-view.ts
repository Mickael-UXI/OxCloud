import type { ServiceSettings } from '@oxcloud/contracts';
import {
  type Action,
  type Actor,
  can,
  currentVariableRefs,
  diffRevisions,
  getRevision,
  parseSettings,
  type RevisionDiff,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { ApiContext } from './context.ts';

const { releases, artifacts, deployments, instances, incidents, domains, user } = schema;

export type EnvironmentRow = typeof schema.environments.$inferSelect;
export type ApplicationRow = typeof schema.applications.$inferSelect;

export function publicUrls(ctx: ApiContext, environment: EnvironmentRow, app: ApplicationRow) {
  if (app.type === 'bot') return { host: null, loopback: null };
  return {
    host: `http://${environment.hostLabel}.${ctx.env.APPS_DOMAIN}:${ctx.env.APPS_HTTP_PORT}`,
    loopback: environment.loopbackPort ? `http://127.0.0.1:${environment.loopbackPort}` : null,
  };
}

/** Settings baked into the image by the recipes; changing them needs a new build. */
const BUILD_FIELDS: (keyof ServiceSettings)[] = [
  'runtime',
  'rootDir',
  'buildCommand',
  'startCommand',
  'outputDir',
];

export function requiresBuild(diff: RevisionDiff, buildScoped: Set<string>, runtime: string): boolean {
  const fields = new Set(diff.settings.map((change) => change.field));
  if (BUILD_FIELDS.some((field) => fields.has(field))) return true;
  if (runtime === 'static' && fields.has('port')) return true;
  const { added, removed, changed } = diff.variables;
  return [...added, ...removed, ...changed].some((key) => buildScoped.has(key));
}

/** What would change if the current configuration were published now. */
export async function pendingChanges(ctx: ApiContext, environment: EnvironmentRow) {
  if (!environment.activeReleaseId || !environment.currentConfigRevisionId) return null;
  const [release] = await ctx.db.select().from(releases).where(eq(releases.id, environment.activeReleaseId));
  const active = await getRevision(ctx.db, release!.configRevisionId);
  const current = await getRevision(ctx.db, environment.currentConfigRevisionId);
  const refs = await currentVariableRefs(ctx.db, environment.id);
  const diff = diffRevisions(active, { settings: current.settings, variables: refs });
  const { added, removed, changed } = diff.variables;
  if (diff.settings.length + added.length + removed.length + changed.length === 0) return null;
  const buildScoped = new Set(
    [...refs, ...active.variables].filter((ref) => ref.scope !== 'runtime').map((ref) => ref.key),
  );
  return {
    ...diff,
    requiresBuild: requiresBuild(diff, buildScoped, parseSettings(current.settings).runtime),
  };
}

export async function releaseSummary(ctx: ApiContext, releaseId: string | null) {
  if (!releaseId) return null;
  const [row] = await ctx.db
    .select({ release: releases, deployment: deployments, artifact: artifacts, actor: user.name })
    .from(releases)
    .innerJoin(deployments, eq(deployments.id, releases.deploymentId))
    .innerJoin(artifacts, eq(artifacts.id, releases.artifactId))
    .leftJoin(user, eq(user.id, deployments.actorId))
    .where(eq(releases.id, releaseId));
  if (!row) return null;
  return {
    id: row.release.id,
    deploymentId: row.deployment.id,
    number: row.deployment.number,
    source: row.deployment.source,
    trigger: row.deployment.trigger,
    actorName: row.actor,
    imageId: row.artifact.imageId,
    imageSizeBytes: row.artifact.sizeBytes,
    createdAt: row.release.createdAt,
  };
}

export function permissionsFor(actor: Actor, environment: EnvironmentRow) {
  const scope = { name: environment.name, protected: environment.protected };
  const allowed = (action: Action) => can(actor, action, scope);
  return {
    deploy: allowed('app.deploy'),
    control: allowed('app.control'),
    configure: allowed('app.configure'),
    logs: allowed('app.logs'),
    terminal: allowed('app.terminal'),
    secrets: allowed('app.secrets'),
    domains: allowed('app.domains'),
    delete: allowed('app.delete'),
    // A new environment is separate from production, so it is not limited by this one.
    createEnvironment: can(actor, 'app.configure'),
    manageProtection: actor.role === 'owner' || actor.role === 'admin',
  };
}

/** The questions the service page answers: what is live, is it healthy, what changed. */
export async function environmentView(
  ctx: ApiContext,
  environment: EnvironmentRow,
  app: ApplicationRow,
  actor: Actor,
) {
  const [latest] = await ctx.db
    .select({ deployment: deployments, actor: user.name })
    .from(deployments)
    .leftJoin(user, eq(user.id, deployments.actorId))
    .where(eq(deployments.environmentId, environment.id))
    .orderBy(desc(deployments.number))
    .limit(1);
  const active = await releaseSummary(ctx, environment.activeReleaseId);
  const live = await ctx.db
    .select()
    .from(instances)
    .where(and(eq(instances.environmentId, environment.id), isNull(instances.removedAt)))
    .orderBy(desc(instances.createdAt));
  const instance = live.find((row) => row.deploymentId === active?.deploymentId) ?? live[0];
  const open = await ctx.db
    .select()
    .from(incidents)
    .where(and(eq(incidents.environmentId, environment.id), isNull(incidents.resolvedAt)))
    .orderBy(desc(incidents.openedAt))
    .limit(5);
  const domainRows = await ctx.db
    .select()
    .from(domains)
    .where(and(eq(domains.environmentId, environment.id), isNull(domains.removedAt)));
  const current = environment.currentConfigRevisionId
    ? await getRevision(ctx.db, environment.currentConfigRevisionId)
    : null;

  return {
    id: environment.id,
    name: environment.name,
    hostLabel: environment.hostLabel,
    desiredState: environment.desiredState,
    observedState: environment.observedState,
    protected: environment.protected,
    autoDeploy: environment.autoDeploy,
    branch: environment.branch,
    nextRestartAt: environment.nextRestartAt,
    restartFailures: environment.restartFailures,
    urls: publicUrls(ctx, environment, app),
    domains: domainRows.map((row) => ({ id: row.id, hostname: row.hostname, status: row.status })),
    settings: current ? parseSettings(current.settings) : null,
    configRevision: current?.number ?? null,
    activeRelease: active,
    latestDeployment: latest
      ? {
          id: latest.deployment.id,
          number: latest.deployment.number,
          status: latest.deployment.status,
          trigger: latest.deployment.trigger,
          actorName: latest.actor,
          queuedAt: latest.deployment.queuedAt,
          finishedAt: latest.deployment.finishedAt,
          errorMessage: latest.deployment.errorMessage,
        }
      : null,
    instance: instance
      ? {
          id: instance.id,
          name: instance.name,
          state: instance.state,
          startedAt: instance.startedAt,
          restartCount: instance.restartCount,
          lastHealthAt: instance.lastHealthAt,
          lastHealthOk: instance.lastHealthOk,
        }
      : null,
    openIncidents: open,
    pendingChanges: await pendingChanges(ctx, environment),
    permissions: permissionsFor(actor, environment),
  };
}
