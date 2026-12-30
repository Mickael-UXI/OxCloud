import { releaseEnvironment } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { platformLog, sleep, type WorkerContext } from './context.ts';
import { acquireLease, type Lease } from './lease.ts';
import {
  type Application,
  applyRoute,
  type Environment,
  isSingleInstance,
  launchInstance,
  releaseDetails,
  removeInstances,
  waitUntilReady,
} from './runtime.ts';

const { environments, applications, instances, incidents } = schema;

export async function loadEnvironment(ctx: WorkerContext, environmentId: string) {
  const [row] = await ctx.db
    .select({ environment: environments, app: applications })
    .from(environments)
    .innerJoin(applications, eq(applications.id, environments.applicationId))
    .where(eq(environments.id, environmentId));
  return row;
}

/** Recreates the active version from its image and configuration revision. */
export async function startActiveRelease(
  ctx: WorkerContext,
  environment: Environment,
  app: Application,
  lease: Lease,
) {
  const fence = { envId: environment.id, token: lease.token };
  const active = await releaseDetails(ctx, environment.activeReleaseId!);
  if (isSingleInstance(app, active.settings)) await removeInstances(ctx, fence);
  const instance = await launchInstance(ctx, {
    environment,
    app,
    fence,
    deploymentId: active.deployment.id,
    deploymentNumber: active.deployment.number,
    imageId: active.artifact.imageId,
    settings: active.settings,
    variables: active.revision.variables,
  });
  await waitUntilReady(ctx, instance.name, app, active.settings, async () => {
    if (!lease.held()) throw new Error('A vez no ambiente foi perdida.');
  });
  if (app.type !== 'bot') {
    await applyRoute(ctx, environment, fence, {
      instanceName: instance.name,
      port: active.settings.port!,
      deploymentId: active.deployment.id,
    });
  }
  await removeInstances(ctx, fence, instance.name);
  await ctx.db
    .update(instances)
    .set({ state: 'healthy', lastHealthOk: true, lastHealthAt: new Date(), healthFailures: 0 })
    .where(eq(instances.id, instance.id));
  await ctx.db
    .update(environments)
    .set({ observedState: 'healthy' })
    .where(eq(environments.id, environment.id));
  return instance;
}

async function stopEnvironment(ctx: WorkerContext, environment: Environment, app: Application, lease: Lease) {
  const fence = { envId: environment.id, token: lease.token };
  if (app.type !== 'bot' && environment.activeReleaseId) {
    await applyRoute(ctx, environment, fence, 'stopped');
  }
  await removeInstances(ctx, fence);
  await ctx.db.transaction(async (tx) => {
    const [current] = await tx
      .select({ revision: environments.intentRevision })
      .from(environments)
      .where(eq(environments.id, environment.id))
      .for('no key update');
    // Publishing while the process was still leaving reserved capacity of its own.
    if (current!.revision !== environment.intentRevision) return;
    await releaseEnvironment(tx, environment.id);
    await tx
      .update(environments)
      .set({ observedState: 'stopped' })
      .where(eq(environments.id, environment.id));
  });
  await ctx.db
    .update(incidents)
    .set({ resolvedAt: new Date() })
    .where(
      and(
        eq(incidents.environmentId, environment.id),
        isNull(incidents.resolvedAt),
        inArray(incidents.kind, ['exit', 'oom', 'health', 'crash_loop']),
      ),
    );
}

export interface ApplyRequest {
  environmentId: string;
  revision: number;
  recreate?: boolean;
}

/** Carries out start, stop and restart, unless a newer intent has replaced this one. */
export async function applyEnvironment(ctx: WorkerContext, request: ApplyRequest): Promise<void> {
  let lease: Lease | null = null;
  let row = await loadEnvironment(ctx, request.environmentId);
  while (!lease) {
    if (!row || row.environment.deletedAt || row.environment.intentRevision !== request.revision) return;
    // A stop takes the environment at once; whoever held it can no longer act on the runner.
    lease = await acquireLease(ctx.db, request.environmentId, `apply:${request.revision}`, {
      steal: row.environment.desiredState === 'stopped',
    });
    if (!lease) await sleep(500);
    row = await loadEnvironment(ctx, request.environmentId);
  }
  try {
    if (!row || row.environment.deletedAt || row.environment.intentRevision !== request.revision) return;
    const { environment, app } = row;
    const target = { environmentId: environment.id, applicationId: app.id };
    if (environment.desiredState === 'stopped') {
      await stopEnvironment(ctx, environment, app, lease);
      await platformLog(ctx, target, 'Aplicação parada manualmente. Ela não será religada automaticamente.');
      return;
    }
    if (!environment.activeReleaseId) return;
    await ctx.db
      .update(environments)
      .set({ observedState: request.recreate ? 'restarting' : 'starting' })
      .where(eq(environments.id, environment.id));
    if (request.recreate) {
      await removeInstances(ctx, { envId: environment.id, token: lease.token });
    }
    try {
      await startActiveRelease(ctx, environment, app, lease);
      await platformLog(ctx, target, request.recreate ? 'Aplicação reiniciada.' : 'Aplicação iniciada.');
    } catch (error) {
      // Leave it to the reconciler, which applies the restart policy and records the incident.
      await platformLog(ctx, target, `Falha ao iniciar: ${(error as Error).message}`);
      await ctx.db
        .update(environments)
        .set({ observedState: 'degraded' })
        .where(eq(environments.id, environment.id));
    }
  } finally {
    await lease.release();
  }
}

/** Re-applies addresses after a domain is verified or removed. */
export async function applyDomains(ctx: WorkerContext, environmentId: string): Promise<void> {
  let lease: Lease | null = null;
  for (let attempt = 0; !lease && attempt < 600; attempt += 1) {
    lease = await acquireLease(ctx.db, environmentId, 'domains');
    if (!lease) await sleep(1000);
  }
  if (!lease) throw new Error('Ambiente ocupado; o domínio será aplicado em nova tentativa.');
  try {
    const row = await loadEnvironment(ctx, environmentId);
    if (!row?.environment.activeReleaseId || row.environment.deletedAt || row.app.type === 'bot') return;
    const fence = { envId: environmentId, token: lease.token };
    if (row.environment.desiredState === 'stopped') {
      await applyRoute(ctx, row.environment, fence, 'stopped');
      return;
    }
    const route = await ctx.runner.getRoute(environmentId);
    const active = await releaseDetails(ctx, row.environment.activeReleaseId);
    if (!route?.instanceName) return;
    await applyRoute(ctx, row.environment, fence, {
      instanceName: route.instanceName,
      port: active.settings.port!,
      deploymentId: route.deploymentId!,
    });
  } finally {
    await lease.release();
  }
}

export interface DestroyRequest {
  environmentId: string;
  removeVolumes: boolean;
}

/** Removes only the objects that belong to the deleted environment. */
export async function destroyEnvironment(ctx: WorkerContext, request: DestroyRequest): Promise<void> {
  const lease = (await acquireLease(ctx.db, request.environmentId, 'destroy', { steal: true }))!;
  try {
    const row = await loadEnvironment(ctx, request.environmentId);
    if (!row?.environment.deletedAt) return;
    await ctx.runner.destroyEnvironment(
      { envId: request.environmentId, token: lease.token },
      request.removeVolumes,
    );
    await releaseEnvironment(ctx.db, request.environmentId);
    await ctx.db
      .update(instances)
      .set({ state: 'stopped', removedAt: new Date(), stoppedAt: new Date() })
      .where(and(eq(instances.environmentId, request.environmentId), isNull(instances.removedAt)));
    const images = await ctx.db
      .select()
      .from(schema.artifacts)
      .where(
        and(eq(schema.artifacts.environmentId, request.environmentId), isNull(schema.artifacts.removedAt)),
      );
    for (const artifact of images) {
      await ctx.runner.removeImage(artifact.imageId).catch(() => {});
      await ctx.db
        .update(schema.artifacts)
        .set({ removedAt: new Date(), removedReason: 'aplicação removida' })
        .where(eq(schema.artifacts.id, artifact.id));
    }
    await ctx.db
      .update(environments)
      .set({ observedState: 'stopped', loopbackPort: null })
      .where(eq(environments.id, request.environmentId));
  } finally {
    await lease.release();
  }
}
