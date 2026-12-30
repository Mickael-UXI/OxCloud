import { rm } from 'node:fs/promises';
import { LIMITS } from '@oxcloud/config';
import {
  type DeploymentStatus,
  type DeployStep,
  isTerminalStatus,
  type StepStatus,
  TERMINAL_DEPLOYMENT_STATUSES,
} from '@oxcloud/contracts';
import {
  type Actor,
  can,
  DomainError,
  getRevision,
  parseSettings,
  RunnerError,
  RunnerUnavailableError,
  releaseCandidate,
  resolveVariables,
  settleReservations,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { createCursorFilter } from './collectors.ts';
import { platformLog, sleep, type WorkerContext, writeLogs } from './context.ts';
import { acquireLease, type Lease } from './lease.ts';
import {
  type Application,
  applyRoute,
  confirmRoute,
  type Environment,
  instanceName,
  isSingleInstance,
  launchInstance,
  liveInstances,
  releaseDetails,
  removeInstances,
  StartupFailure,
  waitUntilReady,
} from './runtime.ts';
import { prepareSource, sourceDirectory } from './source.ts';

const {
  deployments,
  deploymentSteps,
  environments,
  applications,
  artifacts,
  releases,
  instances,
  incidents,
} = schema;

type Deployment = typeof deployments.$inferSelect;

class Superseded extends Error {}
class Canceled extends Error {}

/** Loads the permissions the actor has now, not the ones held when the job was queued. */
async function currentActor(ctx: WorkerContext, userId: string, workspaceId: string, projectId: string) {
  const [membership] = await ctx.db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, workspaceId), eq(schema.memberships.userId, userId)));
  if (!membership) return null;
  const [grant] = await ctx.db
    .select()
    .from(schema.projectGrants)
    .where(and(eq(schema.projectGrants.projectId, projectId), eq(schema.projectGrants.userId, userId)));
  return { userId, role: membership.role as Actor['role'], grant: grant ?? null };
}

async function setStatus(ctx: WorkerContext, id: string, status: DeploymentStatus) {
  await ctx.db.update(deployments).set({ status }).where(eq(deployments.id, id));
}

async function setStep(
  ctx: WorkerContext,
  deploymentId: string,
  name: DeployStep,
  status: StepStatus,
  reason?: string,
) {
  const now = new Date();
  await ctx.db
    .update(deploymentSteps)
    .set({
      status,
      reason: reason ?? null,
      ...(status === 'running' ? { startedAt: now } : { finishedAt: now }),
      ...(status === 'skipped' ? { startedAt: now } : {}),
    })
    .where(and(eq(deploymentSteps.deploymentId, deploymentId), eq(deploymentSteps.name, name)));
}

async function load(ctx: WorkerContext, deploymentId: string) {
  const [row] = await ctx.db
    .select({ deployment: deployments, environment: environments, app: applications })
    .from(deployments)
    .innerJoin(environments, eq(environments.id, deployments.environmentId))
    .innerJoin(applications, eq(applications.id, deployments.applicationId))
    .where(eq(deployments.id, deploymentId));
  return row;
}

async function finish(
  ctx: WorkerContext,
  deployment: Deployment,
  status: 'failed' | 'canceled' | 'superseded',
  error?: { code: string; message: string },
) {
  await ctx.db
    .update(deploymentSteps)
    .set({ status: status === 'failed' ? 'failed' : 'skipped', finishedAt: new Date() })
    .where(and(eq(deploymentSteps.deploymentId, deployment.id), eq(deploymentSteps.status, 'running')));
  await ctx.db
    .update(deploymentSteps)
    .set({ status: 'skipped', reason: 'A publicação terminou antes desta etapa.' })
    .where(and(eq(deploymentSteps.deploymentId, deployment.id), eq(deploymentSteps.status, 'pending')));
  await ctx.db
    .update(deployments)
    .set({ status, errorCode: error?.code, errorMessage: error?.message, finishedAt: new Date() })
    // An outcome already recorded is never rewritten.
    .where(
      and(
        eq(deployments.id, deployment.id),
        notInArray(deployments.status, [...TERMINAL_DEPLOYMENT_STATUSES]),
      ),
    );
}

const RECOMMENDATIONS: Record<string, string> = {
  HEALTH_TIMEOUT: 'Confira a porta, o caminho de saúde e os logs de inicialização antes de publicar de novo.',
  EXITED_DURING_START: 'Abra os logs da instância no intervalo da falha e corrija o erro de inicialização.',
  OUT_OF_MEMORY: 'Aumente a memória do serviço ou reduza o consumo na inicialização.',
  BUILD_FAILED: 'Abra os logs de build e corrija a primeira linha de erro.',
};

export async function runDeployment(ctx: WorkerContext, deploymentId: string): Promise<void> {
  let row = await load(ctx, deploymentId);
  if (!row || isTerminalStatus(row.deployment.status)) return;

  let lease: Lease | null = null;
  while (!lease) {
    lease = await acquireLease(ctx.db, row.environment.id, `deploy:${deploymentId}`);
    if (lease) break;
    row = await load(ctx, deploymentId);
    if (!row || isTerminalStatus(row.deployment.status)) return;
    if (row.environment.intentRevision !== row.deployment.revision) {
      await finish(ctx, row.deployment, 'superseded');
      await ctx.db.transaction((tx) => settleReservations(tx, row!.environment.id));
      return;
    }
    await sleep(500);
  }

  try {
    row = (await load(ctx, deploymentId))!;
    if (isTerminalStatus(row.deployment.status)) return;
    await execute(ctx, row, lease);
  } finally {
    await lease.release();
    const environmentId = row!.environment.id;
    await ctx.db.transaction(async (tx) => {
      await releaseCandidate(tx, deploymentId);
      await settleReservations(tx, environmentId);
    });
    await rm(sourceDirectory(ctx, deploymentId), { recursive: true, force: true });
  }
}

async function execute(ctx: WorkerContext, row: NonNullable<Awaited<ReturnType<typeof load>>>, lease: Lease) {
  const { deployment, app } = row;
  const environment: Environment = row.environment;
  const fence = { envId: environment.id, token: lease.token };
  const target = { environmentId: environment.id, applicationId: app.id, deploymentId: deployment.id };
  const log = (message: string) => platformLog(ctx, target, message);

  const checkpoint = async () => {
    const fresh = await load(ctx, deployment.id);
    if (!fresh || !lease.held() || fresh.environment.fencingToken !== lease.token) throw new Superseded();
    if (fresh.deployment.cancelRequestedAt) throw new Canceled();
    if (fresh.environment.intentRevision !== deployment.revision || fresh.environment.deletedAt) {
      throw new Superseded();
    }
  };

  const assertAllowed = async () => {
    if (!deployment.actorId) return;
    const actor = await currentActor(ctx, deployment.actorId, environment.workspaceId, app.projectId);
    const action = deployment.trigger === 'rollback' ? 'app.control' : 'app.deploy';
    if (!actor || !can(actor, action, environment)) {
      throw new DomainError('PERMISSION_REVOKED', 'Quem pediu a publicação não tem mais permissão.');
    }
  };

  const previous = deployment.previousReleaseId
    ? await releaseDetails(ctx, deployment.previousReleaseId)
    : null;
  let candidate: string | null = null;
  let stoppedPreviousAt: number | null = null;
  let routeChanged = false;

  try {
    await checkpoint();
    await assertAllowed();
    await ctx.db
      .update(deployments)
      .set({ startedAt: deployment.startedAt ?? new Date() })
      .where(eq(deployments.id, deployment.id));

    const revision = await getRevision(ctx.db, deployment.configRevisionId);
    const settings = parseSettings(revision.settings);
    const singleton = isSingleInstance(app, settings);
    const isHttp = app.type !== 'bot';

    // A worker that died mid promotion leaves the truth in the proxy: read it and decide.
    if (deployment.status === 'promoting') {
      await resumePromotion(ctx, row, fence, settings);
      return;
    }

    let artifact = deployment.artifactId
      ? (await ctx.db.select().from(artifacts).where(eq(artifacts.id, deployment.artifactId)))[0]
      : undefined;

    if (artifact) {
      const reason = 'Reutiliza a imagem já construída.';
      await setStep(ctx, deployment.id, 'fetch', 'skipped', reason);
      await setStep(ctx, deployment.id, 'build', 'skipped', reason);
      await log(`Publicação #${deployment.number} usa a imagem ${artifact.imageId.slice(7, 19)}.`);
    } else {
      await setStatus(ctx, deployment.id, 'fetching');
      await setStep(ctx, deployment.id, 'fetch', 'running');
      await log(`Publicação #${deployment.number}: obtendo o código.`);
      await prepareSource(ctx, deployment.id, deployment.source);
      await setStep(ctx, deployment.id, 'fetch', 'succeeded');
      await checkpoint();

      await setStatus(ctx, deployment.id, 'building');
      await setStep(ctx, deployment.id, 'build', 'running');
      artifact = await build(ctx, row, settings, revision.variables, checkpoint);
      await setStep(ctx, deployment.id, 'build', 'succeeded');
    }

    await checkpoint();
    await setStatus(ctx, deployment.id, 'starting');
    await setStep(ctx, deployment.id, 'start', 'running');
    if (singleton && previous) {
      // Two instances must never consume the same work or write the same volume.
      await log('Encerrando a instância atual antes de iniciar a nova.');
      stoppedPreviousAt = Date.now();
      for (const current of await ctx.runner.list(environment.id)) {
        await ctx.runner.stop(current.name, fence);
        const info = await ctx.runner.inspect(current.name);
        if (info.running) throw new DomainError('STOP_FAILED', 'A instância atual não encerrou.');
      }
      await removeInstances(ctx, fence);
    }
    candidate = instanceName(ctx, environment.id, deployment.number, singleton);
    const instance = await launchInstance(ctx, {
      environment,
      app,
      fence,
      deploymentId: deployment.id,
      deploymentNumber: deployment.number,
      imageId: artifact.imageId,
      settings,
      variables: revision.variables,
    });
    await setStep(ctx, deployment.id, 'start', 'succeeded');

    await setStatus(ctx, deployment.id, 'checking');
    await setStep(ctx, deployment.id, 'check', 'running');
    await log(
      isHttp
        ? `Verificando ${settings.healthPath} por até ${settings.startupTimeoutSec} s.`
        : 'Confirmando que o processo permanece ativo. A conexão com serviços externos não é verificada.',
    );
    await waitUntilReady(ctx, candidate, app, settings, checkpoint);
    await setStep(ctx, deployment.id, 'check', 'succeeded');

    await checkpoint();
    await assertAllowed();
    await setStep(ctx, deployment.id, 'promote', 'running');
    await setStatus(ctx, deployment.id, 'promoting');
    if (isHttp) {
      await applyRoute(ctx, environment, fence, {
        instanceName: candidate,
        port: settings.port!,
        deploymentId: deployment.id,
      });
      routeChanged = true;
      if (!(await confirmRoute(ctx, environment.id, settings.healthPath!, deployment.id))) {
        throw new DomainError('ROUTE_FAILED', 'O proxy não passou a responder com a nova versão.');
      }
    }
    await commit(ctx, deployment, artifact.id, lease, instance.id, stoppedPreviousAt);
    await cleanUpAfterPromotion(ctx, deployment.id, fence, candidate, {
      drainMs: isHttp && previous ? LIMITS.deploy.drainMs : 0,
      announce: () => log(`Publicação #${deployment.number} está no ar.`),
    });
  } catch (error) {
    await abort(ctx, row, lease, {
      error,
      candidate,
      previous,
      stoppedPrevious: stoppedPreviousAt !== null,
      routeChanged,
    });
  }
}

/**
 * The new version is already confirmed. Whatever fails from here on is cleanup, never a
 * reason to undo it: this function does not throw, and the reconciler finishes the rest.
 */
async function cleanUpAfterPromotion(
  ctx: WorkerContext,
  deploymentId: string,
  fence: { envId: string; token: number },
  keep: string,
  options: { drainMs: number; note?: string; announce?: () => Promise<void> },
) {
  try {
    await setStep(ctx, deploymentId, 'promote', 'succeeded', options.note);
    await options.announce?.();
    // Let requests in flight finish on the previous version before removing it.
    if (options.drainMs > 0) await sleep(options.drainMs);
    await removeInstances(ctx, fence, keep);
  } catch (error) {
    console.error('[worker] limpeza após a promoção', error);
  }
}

async function build(
  ctx: WorkerContext,
  row: NonNullable<Awaited<ReturnType<typeof load>>>,
  settings: ReturnType<typeof parseSettings>,
  refs: import('@oxcloud/db').ConfigVariableRef[],
  checkpoint: () => Promise<void>,
) {
  const { deployment, app, environment } = row;
  const abortController = new AbortController();
  let interruption: unknown;
  const watcher = setInterval(() => {
    checkpoint().catch((error) => {
      interruption = error;
      abortController.abort();
    });
  }, 1_000);

  let pending: string[] = [];
  const flush = async () => {
    const batch = pending;
    pending = [];
    if (batch.length === 0) return;
    await writeLogs(
      ctx,
      batch.map((message) => ({
        environmentId: environment.id,
        applicationId: app.id,
        deploymentId: deployment.id,
        source: 'build' as const,
        stream: 'stdout' as const,
        message,
      })),
    );
  };
  let flushedAt = Date.now();

  try {
    const events = ctx.runner.build(
      {
        envId: environment.id,
        deploymentId: deployment.id,
        appType: app.type as Application['type'] & ('api' | 'site' | 'bot'),
        sourceId: deployment.id,
        recipe: {
          runtime: settings.runtime,
          rootDir: deployment.source.rootDir ?? settings.rootDir,
          buildCommand: settings.buildCommand,
          startCommand: settings.startCommand,
          outputDir: settings.outputDir,
          port: settings.port,
        },
        buildSecrets: await resolveVariables(ctx.db, ctx.config.ring, refs, 'build'),
      },
      abortController.signal,
    );
    for await (const event of events) {
      if (event.type === 'log') {
        // The builder separates its steps with blank lines, which add nothing to the history.
        if (!event.line.trim()) continue;
        pending.push(event.line);
        if (pending.length >= 100 || Date.now() - flushedAt > 500) {
          await flush();
          flushedAt = Date.now();
        }
        continue;
      }
      await flush();
      if (event.type === 'error') throw new DomainError(event.code, event.message);
      const [artifact] = await ctx.db
        .insert(artifacts)
        .values({
          environmentId: environment.id,
          deploymentId: deployment.id,
          imageId: event.imageId,
          imageTag: event.imageTag,
          sizeBytes: event.sizeBytes,
        })
        .returning();
      await ctx.db
        .update(deployments)
        .set({ artifactId: artifact!.id })
        .where(eq(deployments.id, deployment.id));
      return artifact!;
    }
    throw new DomainError('BUILD_FAILED', 'O build terminou sem produzir uma imagem.');
  } catch (error) {
    await flush();
    throw interruption ?? error;
  } finally {
    clearInterval(watcher);
  }
}

/** Makes the candidate the active version, only if nothing newer happened meanwhile. */
async function commit(
  ctx: WorkerContext,
  deployment: Deployment,
  artifactId: string,
  lease: Lease,
  instanceId: string | null,
  stoppedPreviousAt: number | null,
) {
  await ctx.db.transaction(async (tx) => {
    const [release] = await tx
      .insert(releases)
      .values({
        environmentId: deployment.environmentId,
        deploymentId: deployment.id,
        artifactId,
        configRevisionId: deployment.configRevisionId,
      })
      .onConflictDoUpdate({ target: releases.deploymentId, set: { artifactId } })
      .returning();
    const updated = await tx
      .update(environments)
      .set({ activeReleaseId: release!.id, observedState: 'healthy' })
      .where(
        and(
          eq(environments.id, deployment.environmentId),
          eq(environments.fencingToken, lease.token),
          eq(environments.intentRevision, deployment.revision),
        ),
      )
      .returning({ id: environments.id });
    if (updated.length === 0) throw new Superseded();
    if (instanceId) {
      await tx
        .update(instances)
        .set({ state: 'healthy', lastHealthOk: true, lastHealthAt: new Date() })
        .where(eq(instances.id, instanceId));
    }
    await tx
      .update(deployments)
      .set({
        status: 'succeeded',
        finishedAt: new Date(),
        downtimeMs: stoppedPreviousAt === null ? null : Date.now() - stoppedPreviousAt,
      })
      .where(eq(deployments.id, deployment.id));
    await tx
      .update(incidents)
      .set({ resolvedAt: new Date() })
      .where(and(eq(incidents.environmentId, deployment.environmentId), isNull(incidents.resolvedAt)));
  });
}

async function resumePromotion(
  ctx: WorkerContext,
  row: NonNullable<Awaited<ReturnType<typeof load>>>,
  fence: { envId: string; token: number },
  settings: ReturnType<typeof parseSettings>,
) {
  const { deployment, app, environment } = row;
  const singleton = isSingleInstance(app, settings);
  const name = instanceName(ctx, environment.id, deployment.number, singleton);
  const info = await ctx.runner.inspect(name);
  const route = app.type === 'bot' ? null : await ctx.runner.getRoute(environment.id);
  const reached = app.type === 'bot' || route?.deploymentId === deployment.id;
  if (!info.running || info.deploymentId !== deployment.id || !reached || !deployment.artifactId) {
    throw new DomainError('INTERRUPTED', 'A publicação foi interrompida antes de a nova versão assumir.');
  }
  const [instance] = await liveInstances(ctx, environment.id).then((list) =>
    list.filter((item) => item.name === name),
  );
  await commit(
    ctx,
    deployment,
    deployment.artifactId,
    { envId: fence.envId, token: fence.token, held: () => true, release: async () => {} },
    instance?.id ?? null,
    null,
  );
  await cleanUpAfterPromotion(ctx, deployment.id, fence, name, {
    drainMs: 0,
    note: 'Concluída após reinício do worker.',
  });
}

interface AbortContext {
  error: unknown;
  candidate: string | null;
  previous: Awaited<ReturnType<typeof releaseDetails>> | null;
  stoppedPrevious: boolean;
  routeChanged: boolean;
}

/** Cleans up what this attempt created and keeps, or restores, the healthy version. */
async function abort(
  ctx: WorkerContext,
  row: NonNullable<Awaited<ReturnType<typeof load>>>,
  lease: Lease,
  context: AbortContext,
) {
  const { deployment, app } = row;
  const { error } = context;
  const fence = { envId: row.environment.id, token: lease.token };
  const stale = error instanceof Superseded || (error instanceof RunnerError && error.code === 'STALE_FENCE');

  if (error instanceof RunnerUnavailableError) {
    // The real state is unknown: record the failure and let reconciliation inspect later.
    await finish(ctx, deployment, 'failed', {
      code: 'RUNNER_UNAVAILABLE',
      message:
        'O agente de execução não respondeu. O estado dos containers será conferido quando ele voltar.',
    });
    await ctx.db
      .update(environments)
      .set({ observedState: 'unknown' })
      .where(eq(environments.id, row.environment.id));
    return;
  }

  const status = stale ? 'superseded' : error instanceof Canceled ? 'canceled' : 'failed';
  const environment = (await load(ctx, deployment.id))!.environment;
  // A newer request only supersedes this attempt. While this worker still holds the
  // environment it must take back what it changed, because the newer one may fail too.
  const mayCleanUp = !stale || (lease.held() && environment.fencingToken === lease.token);

  if (mayCleanUp) {
    if (context.routeChanged && context.previous && !context.stoppedPrevious) {
      const previousName = instanceName(ctx, environment.id, context.previous.deployment.number, false);
      await applyRoute(ctx, environment, fence, {
        instanceName: previousName,
        port: context.previous.settings.port!,
        deploymentId: context.previous.deployment.id,
      }).catch((failure) => console.error('[worker] falha ao restaurar a rota', failure));
    }
    if (context.candidate) {
      // What the process printed explains the failure and leaves with the container.
      await keepCandidateLogs(ctx, row, context.candidate).catch((failure) =>
        console.error('[worker] logs da candidata', failure),
      );
      await ctx.runner.remove(context.candidate, fence).catch(() => {});
      await ctx.db
        .update(instances)
        .set({ state: 'stopped', stoppedAt: new Date(), removedAt: new Date() })
        .where(and(eq(instances.name, context.candidate), isNull(instances.removedAt)));
    }
  }

  let message =
    error instanceof StartupFailure || error instanceof DomainError || error instanceof RunnerError
      ? error.message
      : 'Falha interna da plataforma durante a publicação.';
  const code =
    error instanceof StartupFailure || error instanceof DomainError || error instanceof RunnerError
      ? error.code
      : 'INTERNAL';
  if (code === 'INTERNAL' && !stale && status === 'failed') console.error('[worker] publicação', error);

  if (mayCleanUp && context.stoppedPrevious && context.previous && environment.desiredState === 'running') {
    try {
      await restore(ctx, row, context.previous, fence);
      message += ' A versão anterior foi iniciada novamente após uma breve indisponibilidade.';
    } catch (failure) {
      console.error('[worker] falha ao restaurar a versão anterior', failure);
      message += ' Não foi possível restaurar a versão anterior automaticamente.';
    }
  } else if (status === 'failed') {
    message += context.previous ? ' A versão anterior continua ativa.' : ' Nenhuma versão está no ar.';
  }

  await finish(ctx, deployment, status, status === 'failed' ? { code, message } : undefined);
  await platformLog(
    ctx,
    { environmentId: environment.id, applicationId: app.id, deploymentId: deployment.id },
    status === 'failed'
      ? message
      : status === 'canceled'
        ? `Publicação #${deployment.number} cancelada.`
        : `Publicação #${deployment.number} substituída por uma ação mais recente.`,
  );
  if (status === 'failed') {
    await ctx.db.insert(incidents).values({
      environmentId: environment.id,
      deploymentId: deployment.id,
      kind: 'deploy_failed',
      message,
      recommendation: RECOMMENDATIONS[code] ?? 'Abra os logs da publicação para entender a falha.',
      evidence: { code, ...(error instanceof StartupFailure ? error.evidence : {}) },
      // A rejected candidate does not leave anything broken behind.
      resolvedAt: context.previous ? new Date() : null,
    });
    if (!context.previous) {
      await ctx.db
        .update(environments)
        .set({ observedState: 'stopped' })
        .where(eq(environments.id, environment.id));
    }
  }
}

async function keepCandidateLogs(
  ctx: WorkerContext,
  row: NonNullable<Awaited<ReturnType<typeof load>>>,
  name: string,
) {
  const [instance] = await ctx.db
    .select()
    .from(instances)
    .where(and(eq(instances.name, name), isNull(instances.removedAt)));
  if (!instance) return;
  // The same positions the collector uses, so lines it already stored are not repeated.
  const position = createCursorFilter(null);
  const lines = await ctx.runner.logTail(name, LIMITS.logs.failureTailLines);
  await writeLogs(
    ctx,
    lines.map((line) => ({
      environmentId: row.environment.id,
      applicationId: row.app.id,
      deploymentId: instance.deploymentId,
      instanceId: instance.id,
      source: 'runtime' as const,
      stream: line.stream,
      message: line.line,
      ts: new Date(line.ts),
      truncated: line.truncated,
      sourceCursor: position(line.ts),
    })),
  );
}

async function restore(
  ctx: WorkerContext,
  row: NonNullable<Awaited<ReturnType<typeof load>>>,
  previous: NonNullable<AbortContext['previous']>,
  fence: { envId: string; token: number },
) {
  const instance = await launchInstance(ctx, {
    environment: row.environment,
    app: row.app,
    fence,
    deploymentId: previous.deployment.id,
    deploymentNumber: previous.deployment.number,
    imageId: previous.artifact.imageId,
    settings: previous.settings,
    variables: previous.revision.variables,
  });
  await waitUntilReady(ctx, instance.name, row.app, previous.settings, async () => {});
  if (row.app.type !== 'bot') {
    await applyRoute(ctx, row.environment, fence, {
      instanceName: instance.name,
      port: previous.settings.port!,
      deploymentId: previous.deployment.id,
    });
  }
  await ctx.db.update(instances).set({ state: 'healthy' }).where(eq(instances.id, instance.id));
}

/** Attempts that lost their worker: no live lease, so they can be picked up again. */
export async function findOrphanDeployments(ctx: WorkerContext, olderThanMs: number) {
  return ctx.db
    .select({ id: deployments.id })
    .from(deployments)
    .innerJoin(environments, eq(environments.id, deployments.environmentId))
    .where(
      and(
        sql`${deployments.status} not in ('succeeded','failed','canceled','superseded')`,
        sql`(${environments.leaseOwner} is null or ${environments.leaseExpiresAt} < now())`,
        sql`${deployments.queuedAt} < now() - ${olderThanMs} * interval '1 millisecond'`,
      ),
    );
}
