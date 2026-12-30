import { LIMITS } from '@oxcloud/config';
import type { Fence, InstanceInfo, ServiceSettings } from '@oxcloud/contracts';
import { getRevision, parseSettings, resolveVariables } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { sleep, type WorkerContext } from './context.ts';

const { applications, environments, releases, artifacts, deployments, instances, domains } = schema;

export type Environment = typeof environments.$inferSelect;
export type Application = typeof applications.$inferSelect;
export type Instance = typeof instances.$inferSelect;

export class StartupFailure extends Error {
  constructor(
    readonly code: 'HEALTH_TIMEOUT' | 'EXITED_DURING_START' | 'OUT_OF_MEMORY',
    message: string,
    readonly evidence: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'StartupFailure';
  }
}

/** A volume or a bot means only one consumer may exist at any moment. */
export const isSingleInstance = (app: Application, settings: ServiceSettings) =>
  app.type === 'bot' || settings.volumeMountPath !== null;

export function instanceName(
  ctx: WorkerContext,
  environmentId: string,
  deploymentNumber: number,
  singleton: boolean,
) {
  const short = environmentId.replaceAll('-', '').slice(0, 16);
  // A fixed name for single instance services makes the engine refuse a second copy.
  return `${ctx.config.resourcePrefix}-app-${short}-${singleton ? 'single' : deploymentNumber}`;
}

export async function routeHosts(ctx: WorkerContext, environment: Environment): Promise<string[]> {
  const verified = await ctx.db
    .select({ hostname: domains.hostname })
    .from(domains)
    .where(
      and(eq(domains.environmentId, environment.id), eq(domains.status, 'active'), isNull(domains.removedAt)),
    );
  return [`${environment.hostLabel}.${ctx.config.appsDomain}`, ...verified.map((d) => d.hostname)];
}

export async function applyRoute(
  ctx: WorkerContext,
  environment: Environment,
  fence: Fence,
  target: { instanceName: string; port: number; deploymentId: string } | 'stopped',
) {
  await ctx.runner.route({
    fence,
    hosts: await routeHosts(ctx, environment),
    loopbackPort: environment.loopbackPort,
    target: target === 'stopped' ? { kind: 'stopped' } : { kind: 'instance', ...target },
  });
}

export async function releaseDetails(ctx: WorkerContext, releaseId: string) {
  const [row] = await ctx.db
    .select({ release: releases, artifact: artifacts, deployment: deployments })
    .from(releases)
    .innerJoin(artifacts, eq(artifacts.id, releases.artifactId))
    .innerJoin(deployments, eq(deployments.id, releases.deploymentId))
    .where(eq(releases.id, releaseId));
  if (!row) throw new Error(`Versão ${releaseId} inexistente.`);
  const revision = await getRevision(ctx.db, row.release.configRevisionId);
  return { ...row, revision, settings: parseSettings(revision.settings) };
}

export async function markInstanceRemoved(ctx: WorkerContext, instanceId: string) {
  await ctx.db
    .update(instances)
    .set({ state: 'stopped', stoppedAt: new Date(), removedAt: new Date() })
    .where(eq(instances.id, instanceId));
}

export function liveInstances(ctx: WorkerContext, environmentId: string) {
  return ctx.db
    .select()
    .from(instances)
    .where(and(eq(instances.environmentId, environmentId), isNull(instances.removedAt)));
}

/** Removes every container of the environment except the one to keep. */
export async function removeInstances(ctx: WorkerContext, fence: Fence, keepName?: string) {
  const present = await ctx.runner.list(fence.envId);
  for (const info of present) {
    if (info.name !== keepName) await ctx.runner.remove(info.name, fence);
  }
  const rows = await ctx.db
    .select()
    .from(instances)
    .where(
      and(
        eq(instances.environmentId, fence.envId),
        isNull(instances.removedAt),
        keepName ? ne(instances.name, keepName) : undefined,
      ),
    );
  for (const row of rows) await markInstanceRemoved(ctx, row.id);
}

export interface LaunchPlan {
  environment: Environment;
  app: Application;
  fence: Fence;
  deploymentId: string;
  deploymentNumber: number;
  imageId: string;
  settings: ServiceSettings;
  variables: import('@oxcloud/db').ConfigVariableRef[];
}

/** Creates a fresh container. Stopped containers are never restarted with old variables. */
export async function launchInstance(ctx: WorkerContext, plan: LaunchPlan): Promise<Instance> {
  const singleton = isSingleInstance(plan.app, plan.settings);
  const name = instanceName(ctx, plan.environment.id, plan.deploymentNumber, singleton);
  const existing = await ctx.runner.inspect(name);
  if (existing.exists && !(existing.running && existing.deploymentId === plan.deploymentId)) {
    await ctx.runner.remove(name, plan.fence);
  }
  if (!existing.running || existing.deploymentId !== plan.deploymentId) {
    await ctx.db
      .update(instances)
      .set({ state: 'stopped', stoppedAt: new Date(), removedAt: new Date() })
      .where(and(eq(instances.name, name), isNull(instances.removedAt)));
  }
  const env = await resolveVariables(ctx.db, ctx.config.ring, plan.variables, 'runtime');
  const [row] = await ctx.db
    .insert(instances)
    .values({
      environmentId: plan.environment.id,
      deploymentId: plan.deploymentId,
      name,
      startedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning();
  await ctx.runner.createInstance({
    fence: plan.fence,
    deploymentId: plan.deploymentId,
    name,
    appType: plan.app.type as 'api' | 'site' | 'bot',
    imageId: plan.imageId,
    env,
    port: plan.settings.port,
    cpuMillis: plan.settings.cpuMillis,
    memoryMb: plan.settings.memoryMb,
    volumeMountPath: plan.settings.volumeMountPath,
  });
  if (row) return row;
  const [current] = await ctx.db
    .select()
    .from(instances)
    .where(and(eq(instances.name, name), isNull(instances.removedAt)));
  return current!;
}

function exitFailure(info: InstanceInfo, settings: ServiceSettings): StartupFailure {
  if (info.oomKilled) {
    return new StartupFailure(
      'OUT_OF_MEMORY',
      `O runtime encerrou o container por falta de memória (limite de ${settings.memoryMb} MiB).`,
      { oomKilled: true, exitCode: info.exitCode, memoryLimitMb: settings.memoryMb },
    );
  }
  return new StartupFailure(
    'EXITED_DURING_START',
    `O processo encerrou com código ${info.exitCode} durante a inicialização. Confira os logs de inicialização.`,
    { exitCode: info.exitCode },
  );
}

/**
 * Waits until the instance can serve. HTTP services must answer the health path;
 * a worker only has to stay alive, which says nothing about external connections.
 */
export async function waitUntilReady(
  ctx: WorkerContext,
  name: string,
  app: Application,
  settings: ServiceSettings,
  checkpoint: () => Promise<void>,
): Promise<void> {
  const started = Date.now();
  const deadline = started + settings.startupTimeoutSec * 1000;
  let lastStatus: number | null = null;
  let lastError: string | null = null;
  for (;;) {
    await checkpoint();
    const info = await ctx.runner.inspect(name);
    if (!info.running) throw exitFailure(info, settings);
    if (app.type === 'bot') {
      if (Date.now() - started >= LIMITS.deploy.workerGraceMs) return;
    } else {
      const probe = await ctx.runner.probe(name, settings.healthPath!, settings.port!);
      if (probe.ok) return;
      lastStatus = probe.statusCode;
      lastError = probe.error;
    }
    if (Date.now() >= deadline) {
      const detail = lastStatus
        ? ` Última resposta: HTTP ${lastStatus}.`
        : lastError === 'ECONNREFUSED'
          ? ` Nada escutava na porta ${settings.port}.`
          : '';
      throw new StartupFailure(
        'HEALTH_TIMEOUT',
        `A nova versão não respondeu em ${settings.healthPath} dentro de ${settings.startupTimeoutSec} s.${detail} Confira a porta configurada e os logs de inicialização.`,
        { healthPath: settings.healthPath, port: settings.port, lastStatus, lastError },
      );
    }
    await sleep(LIMITS.deploy.probeIntervalMs);
  }
}

/** Confirms through the proxy that traffic reaches the intended deployment. */
export async function confirmRoute(ctx: WorkerContext, envId: string, path: string, deploymentId: string) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const seen = await ctx.runner.verifyRoute(envId, path);
    if (seen.deploymentId === deploymentId) return true;
    await sleep(250);
  }
  return false;
}
