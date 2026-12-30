import { LIMITS } from '@oxcloud/config';
import type { InstanceInfo } from '@oxcloud/contracts';
import {
  hasLiveDeployment,
  RunnerUnavailableError,
  registerFailure,
  shouldResetFailures,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, desc, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { applyEnvironment, loadEnvironment, startActiveRelease } from './apply.ts';
import { platformLog, type WorkerContext } from './context.ts';
import { acquireLease } from './lease.ts';
import {
  type Application,
  applyRoute,
  type Environment,
  type Instance,
  liveInstances,
  releaseDetails,
  removeInstances,
} from './runtime.ts';

const { environments, instances, incidents, restartAttempts, releases } = schema;

export interface ReconcileMemory {
  lastLivenessAt: Map<string, number>;
  healthySince: Map<string, number>;
  busy: Set<string>;
}

export const createReconcileMemory = (): ReconcileMemory => ({
  lastLivenessAt: new Map(),
  healthySince: new Map(),
  busy: new Set(),
});

async function openIncident(
  ctx: WorkerContext,
  environment: Environment,
  instance: Instance | undefined,
  values: { kind: string; message: string; recommendation: string; evidence: Record<string, unknown> },
) {
  const [existing] = await ctx.db
    .select()
    .from(incidents)
    .where(
      and(
        eq(incidents.environmentId, environment.id),
        eq(incidents.kind, values.kind),
        isNull(incidents.resolvedAt),
      ),
    )
    .orderBy(desc(incidents.openedAt))
    .limit(1);
  if (existing) return existing;
  const [created] = await ctx.db
    .insert(incidents)
    .values({
      environmentId: environment.id,
      instanceId: instance?.id,
      deploymentId: instance?.deploymentId,
      ...values,
    })
    .returning();
  return created!;
}

/** Records one failure and schedules the next attempt, or gives up with an alert. */
async function handleFailure(
  ctx: WorkerContext,
  environment: Environment,
  app: Application,
  instance: Instance | undefined,
  info: InstanceInfo | null,
  cause?: { kind: 'health'; detail: string },
) {
  const kind = cause ? 'health' : info?.oomKilled ? 'oom' : 'exit';
  const message = cause
    ? `A verificação de saúde falhou ${LIMITS.recovery.livenessFailures} vezes seguidas. ${cause.detail}`
    : info?.oomKilled
      ? 'O runtime encerrou o processo por falta de memória.'
      : info?.exists
        ? `O processo encerrou inesperadamente com código ${info.exitCode}.`
        : 'A instância não foi encontrada no nó.';
  const incident = await openIncident(ctx, environment, instance, {
    kind,
    message,
    recommendation: info?.oomKilled
      ? 'Aumente a memória do serviço ou reduza o consumo antes de publicar de novo.'
      : 'Abra os logs da instância no intervalo da falha. Se começou em uma publicação recente, reverta.',
    evidence: {
      exitCode: info?.exitCode ?? null,
      oomKilled: info?.oomKilled ?? false,
      finishedAt: info?.finishedAt ?? null,
    },
  });
  if (instance) {
    await ctx.db
      .update(instances)
      .set({
        state: 'restarting',
        exitCode: info?.exitCode ?? null,
        oomKilled: info?.oomKilled ?? false,
        stoppedAt: info?.finishedAt ? new Date(info.finishedAt) : new Date(),
      })
      .where(eq(instances.id, instance.id));
  }

  const now = new Date();
  const decision = registerFailure(
    { failures: environment.restartFailures, windowStartedAt: environment.restartWindowStartedAt },
    now,
  );
  const target = { environmentId: environment.id, applicationId: app.id };
  if (decision.kind === 'crash_loop') {
    await ctx.db
      .update(environments)
      .set({ observedState: 'crash_loop', restartFailures: decision.state.failures, nextRestartAt: null })
      .where(eq(environments.id, environment.id));
    await openIncident(ctx, environment, instance, {
      kind: 'crash_loop',
      message: `Falha repetida: ${LIMITS.recovery.maxAttempts} tentativas malsucedidas em ${LIMITS.recovery.windowMs / 60_000} minutos. As tentativas automáticas foram suspensas.`,
      recommendation:
        'Use "Tentar novamente" depois de corrigir a causa, ou reverta para uma versão saudável.',
      evidence: { failures: decision.state.failures },
    });
    await platformLog(ctx, target, `${message} Falha repetida: tentativas automáticas suspensas.`);
    return;
  }
  await ctx.db
    .update(environments)
    .set({
      observedState: 'restarting',
      restartFailures: decision.state.failures,
      restartWindowStartedAt: decision.state.windowStartedAt,
      nextRestartAt: new Date(now.getTime() + decision.delayMs),
    })
    .where(eq(environments.id, environment.id));
  await ctx.db.insert(restartAttempts).values({
    environmentId: environment.id,
    incidentId: incident.id,
    attempt: decision.attempt,
    delayMs: decision.delayMs,
  });
  await platformLog(
    ctx,
    target,
    `${message} Nova tentativa ${decision.attempt}/${LIMITS.recovery.maxAttempts} em ${Math.round(decision.delayMs / 1000)} s.`,
  );
}

async function restart(ctx: WorkerContext, environment: Environment, app: Application, previous?: Instance) {
  const lease = await acquireLease(ctx.db, environment.id, 'recovery');
  if (!lease) return;
  try {
    // Re-read under the lease: a manual stop after the failure must win.
    const row = await loadEnvironment(ctx, environment.id);
    if (row?.environment.desiredState !== 'running' || row.environment.deletedAt) return;
    if (row.environment.intentRevision !== environment.intentRevision) return;
    const [attempt] = await ctx.db
      .select()
      .from(restartAttempts)
      .where(and(eq(restartAttempts.environmentId, environment.id), isNull(restartAttempts.executedAt)))
      .orderBy(desc(restartAttempts.scheduledAt))
      .limit(1);
    const finishAttempt = async (outcome: string) => {
      if (!attempt) return;
      await ctx.db
        .update(restartAttempts)
        .set({ executedAt: new Date(), outcome })
        .where(eq(restartAttempts.id, attempt.id));
    };
    await ctx.db
      .update(environments)
      .set({ nextRestartAt: null, observedState: 'restarting' })
      .where(eq(environments.id, environment.id));
    await ctx.runner
      .remove(previous?.name ?? '', { envId: environment.id, token: lease.token })
      .catch(() => {});
    try {
      const instance = await startActiveRelease(ctx, row.environment, app, lease);
      await ctx.db
        .update(instances)
        .set({ restartCount: (previous?.restartCount ?? 0) + 1 })
        .where(eq(instances.id, instance.id));
      await finishAttempt('succeeded');
      await ctx.db
        .update(incidents)
        .set({ resolvedAt: new Date() })
        .where(and(eq(incidents.environmentId, environment.id), isNull(incidents.resolvedAt)));
      await platformLog(
        ctx,
        { environmentId: environment.id, applicationId: app.id },
        'A aplicação foi recuperada automaticamente.',
      );
    } catch (error) {
      if (error instanceof RunnerUnavailableError) throw error;
      await finishAttempt('failed');
      const fresh = (await loadEnvironment(ctx, environment.id))!.environment;
      const [instance] = await liveInstances(ctx, environment.id);
      const info = instance ? await ctx.runner.inspect(instance.name) : null;
      await handleFailure(ctx, fresh, app, instance, info);
    }
  } finally {
    await lease.release();
  }
}

/**
 * With nothing being published, only the confirmed version may hold the address and
 * stay on the node. An interrupted attempt can leave either of those behind.
 */
async function repair(
  ctx: WorkerContext,
  environment: Environment,
  app: Application,
  active: Instance,
  live: Instance[],
) {
  if (await hasLiveDeployment(ctx.db, environment.id)) return;
  const route = app.type === 'bot' ? null : await ctx.runner.getRoute(environment.id);
  const misrouted = app.type !== 'bot' && route?.deploymentId !== active.deploymentId;
  const strays = live.some((item) => item.id !== active.id);
  if (!misrouted && !strays) return;

  const lease = await acquireLease(ctx.db, environment.id, 'repair');
  if (!lease) return;
  try {
    const row = await loadEnvironment(ctx, environment.id);
    const unchanged =
      row?.environment.intentRevision === environment.intentRevision &&
      row.environment.activeReleaseId === environment.activeReleaseId &&
      !row.environment.deletedAt;
    if (!unchanged || (await hasLiveDeployment(ctx.db, environment.id))) return;
    const fence = { envId: environment.id, token: lease.token };
    if (misrouted) {
      const { settings } = await releaseDetails(ctx, environment.activeReleaseId!);
      await applyRoute(ctx, row!.environment, fence, {
        instanceName: active.name,
        port: settings.port!,
        deploymentId: active.deploymentId,
      });
      await platformLog(
        ctx,
        { environmentId: environment.id, applicationId: app.id },
        'O endereço voltou a apontar para a versão ativa.',
      );
    }
    await removeInstances(ctx, fence, active.name);
  } finally {
    await lease.release();
  }
}

async function reconcileOne(
  ctx: WorkerContext,
  memory: ReconcileMemory,
  environment: Environment,
  app: Application,
) {
  const live = await liveInstances(ctx, environment.id);
  if (environment.desiredState === 'stopped') {
    if (live.length > 0) {
      await applyEnvironment(ctx, { environmentId: environment.id, revision: environment.intentRevision });
    }
    return;
  }
  if (!environment.activeReleaseId || environment.observedState === 'crash_loop') return;

  const [release] = await ctx.db.select().from(releases).where(eq(releases.id, environment.activeReleaseId));
  const instance = live.find((item) => item.deploymentId === release!.deploymentId);
  const info = instance ? await ctx.runner.inspect(instance.name) : null;

  // A scheduled attempt is carried out whether the process left or only stopped answering.
  if (environment.nextRestartAt) {
    memory.healthySince.delete(environment.id);
    if (environment.nextRestartAt.getTime() <= Date.now()) await restart(ctx, environment, app, instance);
    return;
  }
  if (!instance || !info?.running) {
    memory.healthySince.delete(environment.id);
    await handleFailure(ctx, environment, app, instance, info);
    return;
  }
  await repair(ctx, environment, app, instance, live);

  const now = Date.now();
  const lastProbe = memory.lastLivenessAt.get(environment.id) ?? 0;
  let healthy = true;
  if (app.type !== 'bot' && now - lastProbe >= LIMITS.recovery.livenessIntervalMs) {
    memory.lastLivenessAt.set(environment.id, now);
    const { settings } = await releaseDetails(ctx, environment.activeReleaseId);
    const probe = await ctx.runner.probe(instance.name, settings.healthPath!, settings.port!);
    const failures = probe.ok ? 0 : instance.healthFailures + 1;
    await ctx.db
      .update(instances)
      .set({
        healthFailures: failures,
        lastHealthAt: new Date(),
        lastHealthOk: probe.ok,
        state: probe.ok ? 'healthy' : 'degraded',
      })
      .where(eq(instances.id, instance.id));
    healthy = probe.ok;
    if (failures >= LIMITS.recovery.livenessFailures) {
      await handleFailure(ctx, environment, app, instance, info, {
        kind: 'health',
        detail: probe.statusCode ? `Última resposta: HTTP ${probe.statusCode}.` : 'Sem resposta.',
      });
      return;
    }
  } else if (app.type !== 'bot') {
    healthy = instance.lastHealthOk !== false;
  }

  const observed = healthy ? 'healthy' : 'degraded';
  if (environment.observedState !== observed) {
    await ctx.db
      .update(environments)
      .set({ observedState: observed })
      .where(eq(environments.id, environment.id));
  }
  if (!healthy) {
    memory.healthySince.delete(environment.id);
    return;
  }
  const since = memory.healthySince.get(environment.id) ?? now;
  memory.healthySince.set(environment.id, since);
  if (environment.restartFailures > 0 && shouldResetFailures(new Date(since), new Date(now))) {
    await ctx.db
      .update(environments)
      .set({ restartFailures: 0, restartWindowStartedAt: null })
      .where(eq(environments.id, environment.id));
  }
}

/** Compares what was asked with what the node reports, one environment at a time. */
export async function reconcile(ctx: WorkerContext, memory: ReconcileMemory): Promise<void> {
  const rows = await ctx.db
    .select({ environment: environments, app: schema.applications })
    .from(environments)
    .innerJoin(schema.applications, eq(schema.applications.id, environments.applicationId))
    .where(
      and(
        isNull(environments.deletedAt),
        isNotNull(environments.activeReleaseId),
        or(isNull(environments.leaseOwner), lt(environments.leaseExpiresAt, sql`now()`)),
      ),
    );
  await Promise.all(
    rows.map(async ({ environment, app }) => {
      if (memory.busy.has(environment.id)) return;
      memory.busy.add(environment.id);
      try {
        await reconcileOne(ctx, memory, environment, app);
      } catch (error) {
        if (error instanceof RunnerUnavailableError) {
          // Without the agent the truth is unknown: never start a second copy on a guess.
          await ctx.db
            .update(environments)
            .set({ observedState: 'unknown' })
            .where(and(eq(environments.id, environment.id), eq(environments.desiredState, 'running')));
          await ctx.db
            .update(instances)
            .set({ state: 'unknown' })
            .where(and(eq(instances.environmentId, environment.id), isNull(instances.removedAt)));
        } else {
          console.error(`[worker] reconciliação de ${environment.id}`, error);
        }
      } finally {
        memory.busy.delete(environment.id);
      }
    }),
  );
}
