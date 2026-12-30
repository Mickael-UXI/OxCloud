import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { findExample, serviceSettingsSchema } from '@oxcloud/contracts';
import {
  applyVariablesPatch,
  createApplication,
  createEnvironment,
  createRevision,
  currentVariableRefs,
  requestDeployment,
  requestEnvironmentAction,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from '../../apps/runner/src/engine.ts';
import { openTerminal } from '../../apps/runner/src/terminal.ts';
import { visit } from './api-client.ts';
import { createOwner, type Platform, probeServices, startPlatform, subscribe, waitFor } from './harness.ts';

const run = promisify(execFile);
const services = await probeServices();
const TERMINAL = ['succeeded', 'failed', 'canceled', 'superseded'];

describe.skipIf(!services.data || !services.docker)('bot, site e recuperação com Docker real', () => {
  let platform: Platform;
  let owner: Awaited<ReturnType<typeof createOwner>>;
  let bot: Awaited<ReturnType<typeof create>>;
  let site: Awaited<ReturnType<typeof create>>;

  async function create(exampleId: string, name: string) {
    const example = findExample(exampleId)!;
    return platform.db.transaction((tx) =>
      createApplication(tx, {
        ...owner,
        actorId: owner.userId,
        name,
        type: example.type,
        source: { kind: 'example', exampleId, variant: example.defaultVariant },
        settings: serviceSettingsSchema.parse(example.settings),
        ring: platform.ring,
        portRange: platform.portRange,
      }),
    );
  }

  const environment = async (id: string) =>
    (await platform.db.select().from(schema.environments).where(eq(schema.environments.id, id)))[0]!;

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

  async function publish(environmentId: string, exampleId: string) {
    const example = findExample(exampleId)!;
    const deployment = await platform.db.transaction((tx) =>
      requestDeployment(tx, {
        environmentId,
        actorId: owner.userId,
        trigger: 'manual',
        source: { kind: 'example', exampleId, variant: example.defaultVariant },
      }),
    );
    return finished(deployment.id);
  }

  const messages = async (environmentId: string) =>
    (
      await platform.db
        .select({ message: schema.logEntries.message })
        .from(schema.logEntries)
        .where(
          and(eq(schema.logEntries.environmentId, environmentId), eq(schema.logEntries.source, 'runtime')),
        )
    ).map((row) => row.message);

  const logged = (environmentId: string, text: string, timeoutMs = 40_000) =>
    waitFor(async () => (await messages(environmentId)).some((message) => message.includes(text)), {
      label: `log "${text}"`,
      timeoutMs,
    });

  const containers = (environmentId: string) => platform.worker.ctx.runner.list(environmentId);

  const inspect = async (name: string, format: string) =>
    (await run('docker', ['inspect', '--format', format, name])).stdout.trim();

  beforeAll(async () => {
    platform = await startPlatform();
    owner = await createOwner(platform.db);
    await subscribe(platform.db, owner.workspaceId, 'team');
    bot = await create('bot-ping', 'Bot de ping');
    site = await create('site-arcade', 'Site Arcade');
  });

  afterAll(async () => {
    await platform?.destroy();
  });

  it('publica o bot sem porta pública, sem privilégios, e responde ping com pong', async () => {
    const id = bot.environment.id;
    const deployment = await publish(id, 'bot-ping');
    expect(deployment.errorMessage).toBeNull();
    expect(deployment.status).toBe('succeeded');
    await logged(id, 'evento ping recebido -> pong');
    await logged(id, 'sinal de vida');

    const [instance] = await containers(id);
    expect(await inspect(instance!.name, '{{json .NetworkSettings.Ports}}')).toBe('{}');
    expect(await inspect(instance!.name, '{{.Config.User}}')).not.toMatch(/^(|0|root)(:|$)/);
    expect(
      (await visit(platform.proxyPort, `${bot.environment.hostLabel}.apps.localhost`, '/')).status,
    ).not.toBe(200);

    await run('docker', ['exec', instance!.name, 'sh', '-c', 'echo evento-de-teste > /tmp/eventos']);
    await logged(id, 'evento ignorado: evento-de-teste');
  });

  it('atualiza o bot sem manter dois consumidores ao mesmo tempo', async () => {
    const id = bot.environment.id;
    let highest = 0;
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const { stdout } = await run('docker', ['ps', '-q', '--filter', `label=io.oxcloud.env=${id}`]);
        highest = Math.max(highest, stdout.split('\n').filter(Boolean).length);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    })();
    const deployment = await publish(id, 'bot-ping');
    watching = false;
    await watch;
    expect(deployment.status).toBe('succeeded');
    expect(highest).toBe(1);

    const [previous, next] = (
      await platform.db
        .select()
        .from(schema.instances)
        .where(eq(schema.instances.environmentId, id))
        .orderBy(asc(schema.instances.createdAt))
    ).slice(-2);
    expect(previous!.removedAt!.getTime()).toBeLessThanOrEqual(next!.createdAt.getTime());
  });

  it('mede a CPU usada e o tamanho do arquivo gravado pela instância', { timeout: 240_000 }, async () => {
    const id = bot.environment.id;
    const [instance] = await containers(id);
    const written = 32 * 1024 * 1024;
    await run('docker', ['exec', instance!.name, 'dd', 'if=/dev/zero', 'of=/tmp/carga', 'bs=1M', 'count=32']);
    // A busy loop for long enough to span two samples, capped by the container quota.
    const load = run('docker', [
      'exec',
      instance!.name,
      'sh',
      '-c',
      'timeout 35 sh -c "while :; do :; done"; true',
    ]);

    const measured = await waitFor(
      async () => {
        const rows = await platform.db
          .select()
          .from(schema.metricSamples)
          .where(eq(schema.metricSamples.environmentId, id));
        const disk = rows.find((row) => (row.writableBytes ?? 0) >= written);
        const busy = rows.find((row) => (row.cpuPercent ?? 0) > 50);
        return disk && busy ? { disk, busy } : null;
      },
      { label: 'amostras de CPU e disco', timeoutMs: 180_000, intervalMs: 2_000 },
    );
    await load;
    expect(measured.disk.writableBytes).toBeLessThan(written * 1.5);
    expect(measured.busy.cpuCores).toBeLessThan(0.2);
    expect(measured.busy.memoryBytes).toBeGreaterThan(0);
  });

  it('explica quando a imagem não oferece um shell', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sem-shell-'));
    const name = `${platform.prefix}-sem-shell`;
    await writeFile(
      join(directory, 'Dockerfile'),
      [
        'FROM caddy:2-alpine AS base',
        'FROM scratch',
        'COPY --from=base /usr/bin/caddy /caddy',
        'CMD ["/caddy", "file-server", "--listen", ":8080"]',
      ].join('\n'),
    );
    try {
      await run('docker', ['build', '--quiet', '--tag', name, directory]);
      await run('docker', ['run', '--detach', '--name', name, '--network', 'none', name]);
      const sent: string[] = [];
      let closed = false;
      const socket = {
        OPEN: 1,
        readyState: 1,
        send: (message: string) => sent.push(message),
        close: () => {
          closed = true;
        },
        on: () => {},
      } as unknown as Parameters<typeof openTerminal>[1];

      await openTerminal(createEngine(), socket, { containerName: name, cols: 80, rows: 24 });
      expect(sent.map((message) => JSON.parse(message))).toEqual([
        { type: 'unavailable', message: 'Esta imagem não inclui um shell.' },
      ]);
      expect(closed).toBe(true);
    } finally {
      await run('docker', ['rm', '--force', name]).catch(() => {});
      await run('docker', ['rmi', '--force', name]).catch(() => {});
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('publica o site estático, servido por um processo sem privilégios', async () => {
    const id = site.environment.id;
    const deployment = await publish(id, 'site-arcade');
    expect(deployment.errorMessage).toBeNull();
    const answer = await visit(platform.proxyPort, `${site.environment.hostLabel}.apps.localhost`, '/');
    expect(answer.status).toBe(200);
    expect(answer.body).toContain('<html');
    const [instance] = await containers(id);
    expect(await inspect(instance!.name, '{{.Config.User}}')).not.toMatch(/^(|0|root)(:|$)/);
  });

  it('mantém variáveis e publicação de staging fora de produção', async () => {
    const production = await environment(site.environment.id);
    const staging = await platform.db.transaction((tx) =>
      createEnvironment(tx, {
        application: site.application,
        name: 'staging',
        settings: serviceSettingsSchema.parse(findExample('site-arcade')!.settings),
        ring: platform.ring,
        actorId: owner.userId,
        portRange: platform.portRange,
      }),
    );
    await platform.db.transaction(async (tx) => {
      await applyVariablesPatch(tx, platform.ring, staging.id, {
        set: [{ key: 'SOMENTE_STAGING', value: 'valor', secret: false, scope: 'runtime' }],
        remove: [],
      });
      await createRevision(tx, staging.id, {
        settings: serviceSettingsSchema.parse(findExample('site-arcade')!.settings),
        changedKeys: ['SOMENTE_STAGING'],
        createdBy: owner.userId,
      });
    });
    expect((await publish(staging.id, 'site-arcade')).status).toBe('succeeded');

    const after = await environment(production.id);
    expect(after.currentConfigRevisionId).toBe(production.currentConfigRevisionId);
    expect(after.activeReleaseId).toBe(production.activeReleaseId);
    expect(await currentVariableRefs(platform.db, production.id)).toEqual([]);
    const [live] = await containers(production.id);
    expect(await inspect(live!.name, '{{json .Config.Env}}')).not.toContain('SOMENTE_STAGING');
  });

  it('encerra o bot de forma limpa quando é parado', async () => {
    const id = bot.environment.id;
    await platform.db.transaction((tx) => requestEnvironmentAction(tx, id, 'stop'));
    await waitFor(async () => (await environment(id)).observedState === 'stopped');
    expect(await containers(id)).toHaveLength(0);
    await logged(id, 'encerrando de forma limpa', 15_000);
  });

  it('suspende as tentativas depois de falhas repetidas e volta quando pedem', {
    timeout: 300_000,
  }, async () => {
    const id = bot.environment.id;
    await platform.db.transaction((tx) => requestEnvironmentAction(tx, id, 'start'));
    await waitFor(async () => (await environment(id)).observedState === 'healthy');

    await waitFor(
      async () => {
        const current = await environment(id);
        if (current.observedState === 'crash_loop') return true;
        for (const instance of await containers(id)) {
          await platform.worker.ctx.runner
            .kill(instance.name, { envId: id, token: current.fencingToken })
            .catch(() => {});
        }
        return false;
      },
      { label: 'falha repetida', timeoutMs: 240_000, intervalMs: 1_000 },
    );

    const attempts = await platform.db
      .select()
      .from(schema.restartAttempts)
      .where(eq(schema.restartAttempts.environmentId, id));
    expect(attempts.map((attempt) => attempt.attempt).sort()).toEqual([1, 2, 3, 4, 5]);
    const open = await platform.db
      .select()
      .from(schema.incidents)
      .where(and(eq(schema.incidents.environmentId, id), isNull(schema.incidents.resolvedAt)));
    expect(open.map((incident) => incident.kind)).toContain('crash_loop');

    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const running = await Promise.all(
      (await containers(id)).map((item) => platform.worker.ctx.runner.inspect(item.name)),
    );
    expect(running.filter((info) => info.running)).toHaveLength(0);

    await platform.db.transaction((tx) => requestEnvironmentAction(tx, id, 'restart'));
    await waitFor(async () => (await environment(id)).observedState === 'healthy');
    expect((await environment(id)).restartFailures).toBe(0);
  });

  it('volta a atender quando a pasta de dados muda de lugar', async () => {
    const host = `${site.environment.hostLabel}.apps.localhost`;
    await platform.moveDataDirectory();
    const mounted = await inspect(`${platform.prefix}-proxy`, '{{json .Mounts}}');
    expect(mounted).toContain(`${platform.prefix}-moved-`);
    await waitFor(async () => (await visit(platform.proxyPort, host, '/')).status === 200, {
      label: 'site atendendo pelo proxy recriado',
      timeoutMs: 30_000,
    });
  });

  it('frees the disk even when two publications produced the same image', async () => {
    const id = site.environment.id;
    await publish(id, 'site-arcade');
    await publish(id, 'site-arcade');
    const built = await platform.db
      .select()
      .from(schema.artifacts)
      .where(eq(schema.artifacts.environmentId, id));
    const shared = built.filter((artifact) =>
      built.some((o) => o.id !== artifact.id && o.imageId === artifact.imageId),
    );
    expect(shared.length).toBeGreaterThan(1);

    const { runner } = platform.worker.ctx;
    const current = await environment(id);
    await runner.destroyEnvironment({ envId: id, token: current.fencingToken + 1 }, true);
    for (const artifact of built) await runner.removeImage(artifact.imageId);
    for (const artifact of built) {
      await expect(run('docker', ['image', 'inspect', artifact.imageTag])).rejects.toThrow();
    }
  });
});
