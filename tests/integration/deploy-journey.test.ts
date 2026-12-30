import { get } from 'node:http';
import { findExample, serviceSettingsSchema } from '@oxcloud/contracts';
import {
  createApplication,
  requestDeployment,
  requestEnvironmentAction,
  requestRollback,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOwner, type Platform, probeServices, startPlatform, waitFor } from './harness.ts';

const services = await probeServices();
const example = findExample('api-placar')!;
const TERMINAL = ['succeeded', 'failed', 'canceled', 'superseded'];

describe.skipIf(!services.data || !services.docker)('jornada da API de placar com Docker real', () => {
  let platform: Platform;
  let owner: Awaited<ReturnType<typeof createOwner>>;
  let environmentId = '';
  let applicationId = '';
  let loopbackPort = 0;
  let hostLabel = '';

  beforeAll(async () => {
    platform = await startPlatform();
    owner = await createOwner(platform.db);
    const created = await platform.db.transaction((tx) =>
      createApplication(tx, {
        ...owner,
        actorId: owner.userId,
        name: 'API de placar',
        type: 'api',
        source: { kind: 'example', exampleId: example.id, variant: 'v1' },
        settings: serviceSettingsSchema.parse({ ...example.settings, startupTimeoutSec: 10 }),
        ring: platform.ring,
        portRange: platform.portRange,
      }),
    );
    environmentId = created.environment.id;
    applicationId = created.application.id;
    loopbackPort = created.environment.loopbackPort!;
    hostLabel = created.environment.hostLabel;
  });

  afterAll(async () => {
    await platform?.destroy();
  });

  const environment = async () =>
    (
      await platform.db.select().from(schema.environments).where(eq(schema.environments.id, environmentId))
    )[0]!;

  const version = async () => (await fetch(`http://127.0.0.1:${loopbackPort}/versao`)).text();

  const viaHost = (path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      get(
        {
          host: '127.0.0.1',
          port: platform.proxyPort,
          path,
          headers: { host: `${hostLabel}.apps.localhost` },
        },
        (response) => {
          let body = '';
          response.on('data', (chunk) => (body += chunk));
          response.on('end', () => resolve({ status: response.statusCode!, body }));
        },
      ).on('error', reject);
    });

  async function publish(variant: string) {
    const deployment = await platform.db.transaction((tx) =>
      requestDeployment(tx, {
        environmentId,
        actorId: owner.userId,
        trigger: 'manual',
        source: { kind: 'example', exampleId: example.id, variant },
      }),
    );
    return finished(deployment.id);
  }

  const finished = (id: string) =>
    waitFor(
      async () => {
        const [row] = await platform.db
          .select()
          .from(schema.deployments)
          .where(eq(schema.deployments.id, id));
        return row && TERMINAL.includes(row.status) ? row : null;
      },
      { label: `publicação ${id}` },
    );

  const steps = (deploymentId: string) =>
    platform.db
      .select()
      .from(schema.deploymentSteps)
      .where(eq(schema.deploymentSteps.deploymentId, deploymentId));

  it('publica a v1 e responde pelos dois endereços', async () => {
    const deployment = await publish('v1');
    expect(deployment.errorMessage).toBeNull();
    expect(deployment.status).toBe('succeeded');
    expect(await version()).toBe('v1');
    expect(await viaHost('/versao')).toEqual({ status: 200, body: 'v1' });
    for (const step of await steps(deployment.id)) {
      expect(step.status, step.name).toBe('succeeded');
      expect(step.finishedAt!.getTime()).toBeGreaterThanOrEqual(step.startedAt!.getTime());
    }
  });

  it('mantém a v1 no ar quando a candidata falha na verificação de saúde', async () => {
    const deployment = await publish('falha-saude');
    expect(deployment.status).toBe('failed');
    expect(deployment.errorCode).toBe('HEALTH_TIMEOUT');
    expect(deployment.errorMessage).toContain('503');
    expect(deployment.errorMessage).toContain('A versão anterior continua ativa.');
    expect(await version()).toBe('v1');
    const containers = await platform.worker.ctx.runner.list(environmentId);
    expect(containers).toHaveLength(1);
    const [incident] = await platform.db
      .select()
      .from(schema.incidents)
      .where(eq(schema.incidents.deploymentId, deployment.id));
    expect(incident?.kind).toBe('deploy_failed');
  });

  it('publica a v2 e reverte para a v1 reutilizando a imagem', async () => {
    const v2 = await publish('v2');
    expect(v2.status).toBe('succeeded');
    expect(await version()).toBe('v2');

    const releases = await platform.db
      .select()
      .from(schema.releases)
      .where(eq(schema.releases.environmentId, environmentId))
      .orderBy(asc(schema.releases.createdAt));
    const first = releases[0]!;
    const rollback = await platform.db.transaction((tx) =>
      requestRollback(tx, { environmentId, releaseId: first.id, actorId: owner.userId }),
    );
    const result = await finished(rollback.id);
    expect(result.errorMessage).toBeNull();
    expect(result.status).toBe('succeeded');
    expect(result.rollbackOfId).toBe(first.deploymentId);
    expect(result.artifactId).toBe(first.artifactId);
    expect(await version()).toBe('v1');
    const skipped = (await steps(result.id)).filter((step) => step.status === 'skipped').map((s) => s.name);
    expect(skipped.sort()).toEqual(['build', 'fetch']);
  });

  it('guarda logs de build e da execução com o identificador da requisição', async () => {
    const response = await fetch(`http://127.0.0.1:${loopbackPort}/placar`, {
      headers: { 'x-request-id': 'teste-jornada-0001' },
    });
    expect(response.headers.get('x-request-id')).toBe('teste-jornada-0001');
    const entry = await waitFor(async () => {
      const rows = await platform.db
        .select()
        .from(schema.logEntries)
        .where(
          and(eq(schema.logEntries.environmentId, environmentId), eq(schema.logEntries.source, 'runtime')),
        );
      return rows.find((row) => row.message.includes('teste-jornada-0001'));
    });
    expect(entry.instanceId).not.toBeNull();
    const build = await platform.db
      .select()
      .from(schema.logEntries)
      .where(and(eq(schema.logEntries.environmentId, environmentId), eq(schema.logEntries.source, 'build')));
    expect(build.length).toBeGreaterThan(0);
  });

  it('recupera o processo encerrado e registra o incidente', async () => {
    const current = await environment();
    const [release] = await platform.db
      .select()
      .from(schema.releases)
      .where(eq(schema.releases.id, current.activeReleaseId!));
    // The previous container may still be draining, so target the one serving the active release.
    const [instance] = await platform.db
      .select()
      .from(schema.instances)
      .where(
        and(eq(schema.instances.deploymentId, release!.deploymentId), isNull(schema.instances.removedAt)),
      );
    await platform.worker.ctx.runner.kill(instance!.name, {
      envId: environmentId,
      token: current.fencingToken,
    });
    const incident = await waitFor(async () => {
      const [row] = await platform.db
        .select()
        .from(schema.incidents)
        .where(and(eq(schema.incidents.environmentId, environmentId), eq(schema.incidents.kind, 'exit')))
        .orderBy(desc(schema.incidents.openedAt));
      return row?.resolvedAt ? row : null;
    });
    expect(incident.message).toContain('encerrou');
    expect(await version()).toBe('v1');
    const attempts = await platform.db
      .select()
      .from(schema.restartAttempts)
      .where(eq(schema.restartAttempts.environmentId, environmentId));
    expect(attempts.map((a) => a.outcome)).toContain('succeeded');
  });

  it('respeita a parada manual mesmo depois de reiniciar o worker', async () => {
    await platform.db.transaction((tx) => requestEnvironmentAction(tx, environmentId, 'stop'));
    await waitFor(async () => (await environment()).observedState === 'stopped');
    expect(await platform.worker.ctx.runner.list(environmentId)).toHaveLength(0);
    await platform.restartWorker();
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    expect(await platform.worker.ctx.runner.list(environmentId)).toHaveLength(0);
    expect((await viaHost('/versao')).status).toBe(503);
    const live = await platform.db
      .select()
      .from(schema.resourceReservations)
      .where(
        and(
          eq(schema.resourceReservations.environmentId, environmentId),
          isNull(schema.resourceReservations.releasedAt),
        ),
      );
    expect(live).toHaveLength(0);
    expect(applicationId).not.toBe('');
  });
});
