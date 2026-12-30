import { randomUUID } from 'node:crypto';
import {
  DEPLOY_STEPS,
  type DeployTrigger,
  type EnvironmentAction,
  isTerminalStatus,
} from '@oxcloud/contracts';
import { type Executor, type SourceRef, schema, type Transaction } from '@oxcloud/db';
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import {
  createRevision,
  currentVariableRefs,
  diffRevisions,
  getRevision,
  parseSettings,
} from './config-revisions.ts';
import { DomainError, notFound } from './errors.ts';
import { releaseEnvironment, reserveCapacity } from './quota.ts';
import { enqueue } from './records.ts';

const { environments, deployments, deploymentSteps, releases, artifacts, applications } = schema;

export type Deployment = typeof deployments.$inferSelect;
export type Environment = typeof environments.$inferSelect;

export async function lockEnvironment(tx: Transaction, environmentId: string): Promise<Environment> {
  const [environment] = await tx
    .select()
    .from(environments)
    .where(and(eq(environments.id, environmentId), isNull(environments.deletedAt)))
    .for('no key update');
  if (!environment) throw notFound('Ambiente');
  return environment;
}

export async function hasLiveDeployment(db: Executor, environmentId: string): Promise<boolean> {
  const rows = await db
    .select({ status: deployments.status })
    .from(deployments)
    .where(
      and(
        eq(deployments.environmentId, environmentId),
        notInArray(deployments.status, ['succeeded', 'failed', 'canceled', 'superseded']),
      ),
    );
  return rows.length > 0;
}

/** Source of a new attempt: the application's origin plus what is specific to this publication. */
export function platformDeploymentSource(origin: SourceRef, overrides: Partial<SourceRef> = {}): SourceRef {
  return { ...origin, ...overrides };
}

export interface DeploymentRequest {
  environmentId: string;
  actorId: string | null;
  trigger: DeployTrigger;
  source: SourceRef;
  /** Defaults to the environment's current revision. */
  configRevisionId?: string;
  rollbackOfId?: string;
  /** Reuses an already built image: no fetch and no build. */
  artifactId?: string;
}

/** Records the intention to publish. The worker does the rest from the outbox. */
export async function requestDeployment(tx: Transaction, request: DeploymentRequest): Promise<Deployment> {
  const environment = await lockEnvironment(tx, request.environmentId);
  const revisionId = request.configRevisionId ?? environment.currentConfigRevisionId;
  if (!revisionId) throw new DomainError('CONFIG_MISSING', 'O ambiente ainda não tem configuração.');
  const revision = await getRevision(tx, revisionId);
  const settings = parseSettings(revision.settings);

  const id = randomUUID();
  await reserveCapacity(tx, {
    workspaceId: environment.workspaceId,
    environmentId: environment.id,
    deploymentId: id,
    cpuMillis: settings.cpuMillis,
    memoryMb: settings.memoryMb,
  });

  const intentRevision = environment.intentRevision + 1;
  const number = environment.deploymentCounter + 1;
  await tx
    .update(environments)
    .set({
      intentRevision,
      deploymentCounter: number,
      desiredState: 'running',
      restartFailures: 0,
      restartWindowStartedAt: null,
      nextRestartAt: null,
    })
    .where(eq(environments.id, environment.id));

  const [deployment] = await tx
    .insert(deployments)
    .values({
      id,
      environmentId: environment.id,
      applicationId: environment.applicationId,
      workspaceId: environment.workspaceId,
      number,
      revision: intentRevision,
      trigger: request.trigger,
      actorId: request.actorId,
      source: request.source,
      configRevisionId: revision.id,
      rollbackOfId: request.rollbackOfId,
      artifactId: request.artifactId,
      previousReleaseId: environment.activeReleaseId,
    })
    .returning();
  await tx.insert(deploymentSteps).values(DEPLOY_STEPS.map((name) => ({ deploymentId: id, name })));
  await enqueue(tx, 'deployment.run', { deploymentId: id });
  return deployment!;
}

export async function requestEnvironmentAction(
  tx: Transaction,
  environmentId: string,
  action: EnvironmentAction,
): Promise<{ revision: number }> {
  const environment = await lockEnvironment(tx, environmentId);
  const revision = environment.intentRevision + 1;

  if (action === 'stop') {
    // A stop wins over everything already in flight: older attempts see a newer intent.
    await tx
      .update(deployments)
      .set({ status: 'superseded', finishedAt: new Date(), errorMessage: 'Aplicação parada manualmente.' })
      .where(and(eq(deployments.environmentId, environmentId), eq(deployments.status, 'queued')));
    await tx
      .update(environments)
      .set({ intentRevision: revision, desiredState: 'stopped', nextRestartAt: null })
      .where(eq(environments.id, environmentId));
  } else {
    if (!environment.activeReleaseId) {
      throw new DomainError('NO_RELEASE', 'Publique uma versão antes de iniciar ou reiniciar.');
    }
    if (await hasLiveDeployment(tx, environmentId)) {
      throw new DomainError(
        'DEPLOYMENT_IN_PROGRESS',
        'Há uma publicação em andamento. Aguarde ou cancele antes de reiniciar.',
      );
    }
    const [release] = await tx.select().from(releases).where(eq(releases.id, environment.activeReleaseId));
    const settings = parseSettings((await getRevision(tx, release!.configRevisionId)).settings);
    if (environment.desiredState === 'stopped') {
      await reserveCapacity(tx, {
        workspaceId: environment.workspaceId,
        environmentId,
        deploymentId: null,
        cpuMillis: settings.cpuMillis,
        memoryMb: settings.memoryMb,
      });
    }
    await tx
      .update(environments)
      .set({
        intentRevision: revision,
        desiredState: 'running',
        restartFailures: 0,
        restartWindowStartedAt: null,
        nextRestartAt: null,
      })
      .where(eq(environments.id, environmentId));
  }
  await enqueue(tx, 'environment.apply', { environmentId, revision, recreate: action === 'restart' });
  return { revision };
}

/** Returns the plan reservation to what is really running after an attempt ends. */
export async function settleReservations(tx: Transaction, environmentId: string): Promise<void> {
  const [environment] = await tx.select().from(environments).where(eq(environments.id, environmentId));
  if (!environment || (await hasLiveDeployment(tx, environmentId))) return;
  if (environment.desiredState === 'stopped' || !environment.activeReleaseId || environment.deletedAt) {
    await releaseEnvironment(tx, environmentId);
    return;
  }
  const [release] = await tx.select().from(releases).where(eq(releases.id, environment.activeReleaseId));
  const settings = parseSettings((await getRevision(tx, release!.configRevisionId)).settings);
  const reservations = schema.resourceReservations;
  await tx
    .update(reservations)
    .set({ cpuMillis: settings.cpuMillis, memoryMb: settings.memoryMb })
    .where(
      and(
        eq(reservations.environmentId, environmentId),
        eq(reservations.kind, 'service'),
        isNull(reservations.releasedAt),
      ),
    );
  await tx
    .update(reservations)
    .set({ releasedAt: new Date() })
    .where(
      and(
        eq(reservations.environmentId, environmentId),
        eq(reservations.kind, 'candidate'),
        isNull(reservations.releasedAt),
      ),
    );
}

export interface RollbackPreview {
  eligible: boolean;
  reason: string | null;
  from: { releaseId: string; deploymentNumber: number; source: SourceRef; imageId: string } | null;
  to: { releaseId: string; deploymentNumber: number; source: SourceRef; imageId: string; createdAt: Date };
  settingsDiff: { field: string; from: unknown; to: unknown }[];
  missingKeys: string[];
  impact: string;
  dataRisk: string;
}

async function describeRelease(db: Executor, releaseId: string) {
  const [row] = await db
    .select({ release: releases, deployment: deployments, artifact: artifacts, app: applications })
    .from(releases)
    .innerJoin(deployments, eq(deployments.id, releases.deploymentId))
    .innerJoin(artifacts, eq(artifacts.id, releases.artifactId))
    .innerJoin(applications, eq(applications.id, deployments.applicationId))
    .where(eq(releases.id, releaseId));
  return row;
}

export async function previewRollback(
  db: Executor,
  environment: Environment,
  releaseId: string,
): Promise<RollbackPreview> {
  const target = await describeRelease(db, releaseId);
  if (!target || target.release.environmentId !== environment.id) throw notFound('Versão');
  const current = environment.activeReleaseId
    ? await describeRelease(db, environment.activeReleaseId)
    : undefined;

  const targetRevision = await getRevision(db, target.release.configRevisionId);
  const currentRevision = current ? await getRevision(db, current.release.configRevisionId) : null;
  const currentRefs = await currentVariableRefs(db, environment.id);
  const available = new Set(currentRefs.map((ref) => ref.key));
  const missingKeys = targetRevision.variables.map((ref) => ref.key).filter((key) => !available.has(key));

  let reason: string | null = null;
  if (environment.activeReleaseId === releaseId) reason = 'Esta já é a versão ativa.';
  else if (target.artifact.removedAt) {
    reason = `A imagem desta versão foi removida: ${target.artifact.removedReason ?? 'política de retenção'}.`;
  } else if (missingKeys.length > 0) {
    reason = `Recrie as variáveis que a versão exige antes de reverter: ${missingKeys.join(', ')}.`;
  }

  const settings = parseSettings(targetRevision.settings);
  const singleInstance = target.app.type === 'bot' || settings.volumeMountPath !== null;
  return {
    eligible: reason === null,
    reason,
    from: current
      ? {
          releaseId: current.release.id,
          deploymentNumber: current.deployment.number,
          source: current.deployment.source,
          imageId: current.artifact.imageId,
        }
      : null,
    to: {
      releaseId: target.release.id,
      deploymentNumber: target.deployment.number,
      source: target.deployment.source,
      imageId: target.artifact.imageId,
      createdAt: target.release.createdAt,
    },
    settingsDiff: diffRevisions(currentRevision, { ...targetRevision, variables: currentRefs }).settings,
    missingKeys,
    impact: singleInstance
      ? 'A instância atual será encerrada antes da anterior iniciar. Haverá um intervalo de indisponibilidade.'
      : 'A versão escolhida inicia em paralelo e só recebe tráfego depois de passar na verificação de saúde.',
    dataRisk: settings.volumeMountPath
      ? 'O volume não é revertido. Dados gravados pela versão atual continuam lá e podem ser incompatíveis.'
      : 'Bancos de dados e serviços externos não são revertidos. Migrations já aplicadas continuam valendo.',
  };
}

/** Publishes an earlier image again with today's variables. Nothing is rebuilt. */
export async function requestRollback(
  tx: Transaction,
  input: { environmentId: string; releaseId: string; actorId: string },
): Promise<Deployment> {
  const environment = await lockEnvironment(tx, input.environmentId);
  const preview = await previewRollback(tx, environment, input.releaseId);
  if (!preview.eligible) throw new DomainError('ROLLBACK_NOT_ELIGIBLE', preview.reason!);
  const [target] = await tx.select().from(releases).where(eq(releases.id, input.releaseId));
  const [original] = await tx.select().from(deployments).where(eq(deployments.id, target!.deploymentId));
  const targetRevision = await getRevision(tx, target!.configRevisionId);
  const revision = await createRevision(tx, environment.id, {
    settings: parseSettings(targetRevision.settings),
    changedKeys: preview.settingsDiff.map((change) => change.field),
    createdBy: input.actorId,
  });
  return requestDeployment(tx, {
    environmentId: environment.id,
    actorId: input.actorId,
    trigger: 'rollback',
    source: original!.source,
    configRevisionId: revision.id,
    rollbackOfId: original!.id,
    artifactId: target!.artifactId,
  });
}

export async function cancelDeployment(tx: Transaction, deploymentId: string): Promise<Deployment> {
  const [deployment] = await tx
    .select()
    .from(deployments)
    .where(eq(deployments.id, deploymentId))
    .for('no key update');
  if (!deployment) throw notFound('Publicação');
  if (isTerminalStatus(deployment.status) || deployment.status === 'promoting') {
    throw new DomainError('NOT_CANCELABLE', 'Esta publicação não pode mais ser cancelada.');
  }
  const [updated] = await tx
    .update(deployments)
    .set({ cancelRequestedAt: new Date() })
    .where(
      and(
        eq(deployments.id, deploymentId),
        inArray(deployments.status, ['queued', 'fetching', 'building', 'starting', 'checking']),
      ),
    )
    .returning();
  return updated ?? deployment;
}
