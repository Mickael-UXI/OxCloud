/** Failures injected at the worst moments of a publication, a stop or a restart. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findExample, serviceSettingsSchema } from '@oxcloud/contracts';
import {
  createApplication,
  createRevision,
  deleteApplication,
  requestDeployment,
  requestEnvironmentAction,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOwner, type Platform, probeServices, startPlatform, waitFor } from './harness.ts';

const services = await probeServices();
const example = findExample('api-placar')!;
const TERMINAL = ['succeeded', 'failed', 'canceled', 'superseded'];
const run = promisify(execFile);
const settings = serviceSettingsSchema.parse({ ...example.settings, startupTimeoutSec: 10 });

describe.skipIf(!services.data || !services.docker)('falhas nos piores momentos, com Docker real', () => {
  let platform: Platform;
  let owner: Awaited<ReturnType<typeof createOwner>>;
  let environmentId = '';
  let applicationId = '';
  let loopbackPort = 0;
  let hostLabel = '';

  beforeAll(async () => {
    // One slot for each kind of job shows whether a long publication blocks everything else.
    platform = await startPlatform({ jobConcurrency: { deployments: 1, others: 1 } });
    owner = await createOwner(platform.db);
    const created = await platform.db.transaction((tx) =>
      createApplication(tx, {
        ...owner,
        actorId: owner.userId,
        name: 'API de placar',
        type: 'api',
        source: { kind: 'example', exampleId: example.id, variant: 'v1' },
        settings,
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

  const version = () =>
    fetch(`http://127.0.0.1:${loopbackPort}/versao`, { signal: AbortSignal.timeout(2000) }).then(
      (response) => response.text(),
      () => 'sem resposta',
    );

  const request = (variant: string) =>
    platform.db.transaction((tx) =>
      requestDeployment(tx, {
        environmentId,
        actorId: owner.userId,
        trigger: 'manual',
        source: { kind: 'example', exampleId: example.id, variant },
      }),
    );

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

  const publish = async (variant: string) => finished((await request(variant)).id);

  const activeDeploymentId = async () => {
    const { activeReleaseId } = await environment();
    const [release] = await platform.db
      .select()
      .from(schema.releases)
      .where(eq(schema.releases.id, activeReleaseId!));
    return release!.deploymentId;
  };

  const act = (action: 'stop' | 'start') =>
    platform.db.transaction((tx) => requestEnvironmentAction(tx, environmentId, action));

  const containers = async () =>
    (await platform.worker.ctx.runner.list(environmentId)).map((info) => info.name);

  it('não desfaz a versão promovida quando a limpeza seguinte falha', async () => {
    expect((await publish('v1')).status).toBe('succeeded');
    const [previous] = await containers();
    const { runner } = platform.worker.ctx;
    const remove = runner.remove;
    runner.remove = async (name, fence) => {
      if (name === previous) throw new Error('o motor não respondeu na limpeza');
      return remove(name, fence);
    };
    try {
      const deployment = await publish('v2');
      // The cleanup runs after the promotion, while the worker still holds the environment.
      await waitFor(async () => (await environment()).leaseOwner === null, { label: 'fim da limpeza' });
      expect((await finished(deployment.id)).status).toBe('succeeded');
      expect(await activeDeploymentId()).toBe(deployment.id);
      expect(await version()).toBe('v2');
    } finally {
      runner.remove = remove;
    }
  });

  it('não deixa o tráfego numa versão que não chegou a ser confirmada', async () => {
    const { runner } = platform.worker.ctx;
    const verify = runner.verifyRoute;
    let newer = '';
    runner.verifyRoute = async (envId, path) => {
      const seen = await verify(envId, path);
      // The route already points at the candidate; a newer publication arrives now.
      if (!newer) newer = (await request('falha-saude')).id;
      return seen;
    };
    try {
      const older = await publish('v1');
      expect(older.status).toBe('superseded');
      expect((await finished(newer)).status).toBe('failed');
    } finally {
      runner.verifyRoute = verify;
    }
    expect(await version()).toBe('v2');
  });

  it('devolve a rota à versão ativa quando ela aponta para outro lugar', async () => {
    const { runner } = platform.worker.ctx;
    const current = await environment();
    await runner.route({
      fence: { envId: environmentId, token: current.fencingToken },
      hosts: [`${hostLabel}.apps.localhost`],
      loopbackPort,
      target: { kind: 'stopped' },
    });
    expect(await version()).not.toBe('v2');
    await waitFor(async () => (await version()) === 'v2', {
      label: 'rota devolvida à versão ativa',
      timeoutMs: 30_000,
    });
  });

  it('reinicia a aplicação que está viva mas parou de responder', async () => {
    const [hung] = await containers();
    await run('docker', ['pause', hung!]);
    await waitFor(
      async () => {
        const attempts = await platform.db
          .select()
          .from(schema.restartAttempts)
          .where(eq(schema.restartAttempts.environmentId, environmentId));
        return attempts.some((attempt) => attempt.outcome === 'succeeded');
      },
      { label: 'reinício por falha de saúde', timeoutMs: 90_000 },
    );
    await waitFor(async () => (await version()) === 'v2', { label: 'aplicação de volta' });
  });

  it('para uma aplicação mesmo com outra publicação ocupando a fila', async () => {
    const { runner } = platform.worker.ctx;
    const build = runner.build;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runner.build = async function* (body, signal) {
      await gate;
      yield* build(body, signal);
    };
    try {
      const held = await request('v1');
      await waitFor(
        async () => {
          const [row] = await platform.db
            .select()
            .from(schema.deployments)
            .where(eq(schema.deployments.id, held.id));
          return row!.status === 'building';
        },
        { label: 'publicação presa no build' },
      );
      await act('stop');
      await waitFor(async () => (await environment()).observedState === 'stopped', {
        label: 'parada com a fila de publicações ocupada',
        timeoutMs: 20_000,
      });
      release();
      expect((await finished(held.id)).status).toBe('superseded');
    } finally {
      release();
      runner.build = build;
    }
  });

  it('mantém a reserva de quem publica logo depois de parar', async () => {
    expect((await publish('v1')).status).toBe('succeeded');
    const { runner } = platform.worker.ctx;
    const remove = runner.remove;
    let next = '';
    runner.remove = async (name, fence) => {
      // Published while the stop is still waiting for the process to leave.
      if (!next) next = (await request('v2')).id;
      return remove(name, fence);
    };
    try {
      await act('stop');
      await waitFor(async () => next, { label: 'publicação pedida durante a parada' });
      expect((await finished(next)).status).toBe('succeeded');
    } finally {
      runner.remove = remove;
    }
    const reservations = await platform.db
      .select()
      .from(schema.resourceReservations)
      .where(
        and(
          eq(schema.resourceReservations.environmentId, environmentId),
          eq(schema.resourceReservations.kind, 'service'),
          isNull(schema.resourceReservations.releasedAt),
        ),
      );
    expect(reservations).toHaveLength(1);
  });

  it('guarda o que o processo disse antes de falhar na inicialização', async () => {
    const current = await environment();
    await platform.db.transaction((tx) =>
      createRevision(tx, environmentId, {
        settings: {
          ...settings,
          startCommand: `node -e "console.log('parou-na-inicializacao'); process.exit(3)"`,
        },
        changedKeys: ['startCommand'],
        createdBy: owner.userId,
      }),
    );
    const { runner } = platform.worker.ctx;
    const logs = runner.logs;
    // The process dies before the collector reaches it, as happens with a fast crash.
    runner.logs = async function* () {};
    try {
      const deployment = await publish('v1');
      expect(deployment.status).toBe('failed');
      const lines = await platform.db
        .select()
        .from(schema.logEntries)
        .where(eq(schema.logEntries.deploymentId, deployment.id));
      expect(lines.map((line) => line.message)).toContain('parou-na-inicializacao');
    } finally {
      runner.logs = logs;
      await platform.db.transaction((tx) =>
        createRevision(tx, environmentId, {
          settings,
          changedKeys: ['startCommand'],
          createdBy: owner.userId,
        }),
      );
    }
    expect((await environment()).activeReleaseId).toBe(current.activeReleaseId);
  });

  it('termina a remoção mesmo depois de a tarefa esgotar as tentativas', async () => {
    expect((await containers()).length).toBeGreaterThan(0);
    const { runner } = platform.worker.ctx;
    const destroy = runner.destroyEnvironment;
    let failures = 0;
    runner.destroyEnvironment = async (fence, removeVolumes) => {
      if (failures < 5) {
        failures += 1;
        throw new Error('o agente está fora do ar');
      }
      return destroy(fence, removeVolumes);
    };
    try {
      await platform.db.transaction((tx) => deleteApplication(tx, applicationId, { removeVolumes: true }));
      await waitFor(async () => (await containers()).length === 0, {
        label: 'containers da aplicação removida',
        timeoutMs: 60_000,
      });
      expect(failures).toBe(5);
    } finally {
      runner.destroyEnvironment = destroy;
    }
  });
});
