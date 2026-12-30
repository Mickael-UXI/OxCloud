import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import websocket from '@fastify/websocket';
import { LIMITS } from '@oxcloud/config';
import {
  type BuildEvent,
  buildRequestSchema,
  createInstanceSchema,
  destroyEnvironmentSchema,
  type LogLine,
  probeSchema,
  type RunnerHealth,
  routeSchema,
  stopInstanceSchema,
} from '@oxcloud/contracts';
import { createVerifier } from '@oxcloud/contracts/signing';
import Fastify, { type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { buildImage } from './build.ts';
import type { RunnerConfig } from './config.ts';
import { createEngine, LABELS } from './engine.ts';
import { createInstances } from './instances.ts';
import { createLogParser, engineSince } from './logs.ts';
import { createNetworks } from './network.ts';
import { createProxy } from './proxy.ts';
import { openState, RunnerProblem, type StoredRoute } from './state.ts';
import { openTerminal } from './terminal.ts';

export { type RunnerConfig, runnerConfigFromEnv } from './config.ts';

const nameParam = z.object({ name: z.string().max(63) });
const envParam = z.object({ envId: z.uuid() });

/**
 * The only component allowed to talk to Docker. Every request is signed, typed and
 * checked against this agent's own policy before anything runs.
 */
export async function startRunner(config: RunnerConfig) {
  await mkdir(join(config.dataDir, 'sources'), { recursive: true });
  const docker = createEngine();
  const version = await docker.version();
  const state = await openState(join(config.dataDir, 'runner-state.json'));
  const networks = createNetworks(docker, config);
  await networks.installEgressFilter();
  const proxy = createProxy(docker, config, state, networks);
  await proxy.start();
  const instances = createInstances(docker, config, networks);
  const verify = createVerifier(config.secret);

  const app = Fastify({ bodyLimit: 1024 * 1024, logger: false, forceCloseConnections: true });
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    (request as FastifyRequest & { rawBody?: string }).rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch {
      done(new RunnerProblem('BAD_REQUEST', 'JSON inválido.'), undefined);
    }
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook('preHandler', async (request) => {
    const body = (request as FastifyRequest & { rawBody?: string }).rawBody ?? '';
    if (!verify(request.headers, request.method, request.url, body)) {
      throw new RunnerProblem('UNAUTHORIZED', 'Assinatura do comando inválida.', 401);
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof RunnerProblem) {
      return reply.status(error.status).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof z.ZodError) {
      return reply.status(422).send({
        error: { code: 'POLICY', message: `Parâmetros recusados: ${z.prettifyError(error)}` },
      });
    }
    console.error('[runner]', error);
    return reply.status(500).send({ error: { code: 'RUNNER_ERROR', message: (error as Error).message } });
  });

  app.get(
    '/v1/health',
    async (): Promise<RunnerHealth> => ({
      ok: true,
      engineVersion: version.Version,
      egressFilter: networks.egressStatus(),
      builder: config.builder,
      managedContainers: await instances.managedCount(),
    }),
  );

  app.post('/v1/builds', async (request, reply) => {
    const body = buildRequestSchema.parse(request.body);
    const abort = new AbortController();
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'application/x-ndjson' });
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) abort.abort();
    });
    const emit = (event: BuildEvent) => {
      if (reply.raw.writable) reply.raw.write(`${JSON.stringify(event)}\n`);
    };
    try {
      await buildImage(docker, config, body, emit, abort.signal);
    } catch (error) {
      const known = error instanceof RunnerProblem;
      if (!known) console.error('[runner] build', error);
      emit({
        type: 'error',
        code: known ? error.code : 'BUILD_FAILED',
        message: known ? error.message : 'Falha interna durante o build.',
      });
    }
    reply.raw.end();
  });

  app.post('/v1/instances', async (request) => {
    const body = createInstanceSchema.parse(request.body);
    await state.checkFence(body.fence.envId, body.fence.token);
    await proxy.attach(body.fence.envId);
    return instances.create(body);
  });

  app.get('/v1/instances', async (request) => {
    const { envId } = z.object({ envId: z.uuid() }).parse(request.query);
    return instances.list(envId);
  });

  app.get('/v1/instances/:name', async (request) => instances.inspect(nameParam.parse(request.params).name));

  app.post('/v1/instances/:name/probe', async (request) => {
    const { name } = nameParam.parse(request.params);
    const { path, port } = probeSchema.parse(request.body);
    const info = await instances.inspect(name);
    if (!info.running) return { ok: false, statusCode: null, error: 'NOT_RUNNING' };
    return proxy.probeInstance(name, port, path);
  });

  for (const action of ['stop', 'remove', 'kill'] as const) {
    app.post(`/v1/instances/:name/${action}`, async (request) => {
      const { name } = nameParam.parse(request.params);
      const { fence } = stopInstanceSchema.parse(request.body);
      await state.checkFence(fence.envId, fence.token);
      await instances[action](name, fence.envId);
      return { ok: true };
    });
  }

  app.get('/v1/instances/:name/stats', async (request) => {
    const { name } = nameParam.parse(request.params);
    const { disk } = z.object({ disk: z.enum(['0', '1']).default('0') }).parse(request.query);
    return instances.stats(name, disk === '1');
  });

  app.get('/v1/instances/:name/log-tail', async (request) => {
    const { name } = nameParam.parse(request.params);
    const { lines } = z
      .object({ lines: z.coerce.number().int().min(1).max(LIMITS.logs.failureTailLines) })
      .parse(request.query);
    const info = await instances.inspect(name);
    if (!info.exists) throw new RunnerProblem('NOT_FOUND', 'Instância inexistente.', 404);
    const frames = (await docker.getContainer(name).logs({
      follow: false,
      stdout: true,
      stderr: true,
      timestamps: true,
      tail: lines,
    })) as unknown as Buffer;
    const collected: LogLine[] = [];
    createLogParser((line: LogLine) => collected.push(line))(frames);
    return collected;
  });

  app.get('/v1/instances/:name/logs', async (request, reply) => {
    const { name } = nameParam.parse(request.params);
    const { since } = z.object({ since: z.string().max(40).optional() }).parse(request.query);
    const info = await instances.inspect(name);
    if (!info.exists) throw new RunnerProblem('NOT_FOUND', 'Instância inexistente.', 404);
    const stream = (await docker.getContainer(name).logs({
      follow: true,
      stdout: true,
      stderr: true,
      timestamps: true,
      ...(since ? { since: engineSince(since) as unknown as number } : {}),
    })) as NodeJS.ReadableStream & { destroy(): void };
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'application/x-ndjson' });
    reply.raw.flushHeaders();
    const parse = createLogParser((line: LogLine) => {
      if (reply.raw.writable) reply.raw.write(`${JSON.stringify(line)}\n`);
    });
    stream.on('data', parse);
    stream.on('end', () => reply.raw.end());
    stream.on('error', () => reply.raw.destroy());
    reply.raw.on('close', () => stream.destroy());
  });

  app.put('/v1/routes/:envId', async (request) => {
    const { envId } = envParam.parse(request.params);
    const body = routeSchema.parse(request.body);
    if (body.fence.envId !== envId) throw new RunnerProblem('BAD_REQUEST', 'Ambiente divergente.');
    // Fencing is checked at the exact point that changes where traffic goes.
    await state.checkFence(envId, body.fence.token);
    if (body.loopbackPort !== null) {
      const taken = Object.entries(state.routes()).some(
        ([other, route]) => other !== envId && route.loopbackPort === body.loopbackPort,
      );
      if (taken || body.loopbackPort < config.loopbackStart || body.loopbackPort > config.loopbackEnd) {
        throw new RunnerProblem('POLICY', 'Porta local indisponível.');
      }
    }
    const conflicting = Object.entries(state.routes()).find(
      ([other, route]) => other !== envId && route.hosts.some((host) => body.hosts.includes(host)),
    );
    if (conflicting) throw new RunnerProblem('HOST_TAKEN', 'O endereço já pertence a outro ambiente.', 409);

    let route: StoredRoute | null = null;
    if (body.target.kind === 'instance') {
      await instances.ofEnvironment(body.target.instanceName, envId);
      await proxy.attach(envId);
      route = {
        hosts: body.hosts,
        loopbackPort: body.loopbackPort,
        instanceName: body.target.instanceName,
        port: body.target.port,
        deploymentId: body.target.deploymentId,
        stopped: false,
      };
    } else if (body.target.kind === 'stopped') {
      route = {
        hosts: body.hosts,
        loopbackPort: body.loopbackPort,
        instanceName: null,
        port: null,
        deploymentId: null,
        stopped: true,
      };
    }
    const previous = state.routes()[envId] ?? null;
    await state.setRoute(envId, route);
    try {
      await proxy.reload();
    } catch (error) {
      await state.setRoute(envId, previous);
      await proxy.reload().catch(() => {});
      throw error;
    }
    return describeRoute(envId);
  });

  const describeRoute = (envId: string) => {
    const route = state.routes()[envId];
    return route
      ? {
          hosts: route.hosts,
          loopbackPort: route.loopbackPort,
          instanceName: route.instanceName,
          deploymentId: route.deploymentId,
        }
      : null;
  };

  app.get('/v1/routes/:envId', async (request, reply) => {
    const route = describeRoute(envParam.parse(request.params).envId);
    return reply.send(JSON.stringify(route));
  });

  app.post('/v1/routes/:envId/verify', async (request) => {
    const { envId } = envParam.parse(request.params);
    const { path } = z.object({ path: probeSchema.shape.path }).parse(request.body);
    const host = state.routes()[envId]?.hosts[0];
    if (!host) return { statusCode: null, deploymentId: null };
    return proxy.verify(host, path);
  });

  app.post('/v1/http-stats/drain', async () => proxy.drainStats());

  app.post('/v1/environments/:envId/destroy', async (request) => {
    const { envId } = envParam.parse(request.params);
    const { fence, removeVolumes } = destroyEnvironmentSchema.parse(request.body);
    if (fence.envId !== envId) throw new RunnerProblem('BAD_REQUEST', 'Ambiente divergente.');
    await state.checkFence(envId, fence.token);
    await state.setRoute(envId, null);
    await proxy.reload();
    await instances.destroyEnvironment(envId, removeVolumes);
    await networks.remove(envId, [proxy.proxyName, proxy.proberName]);
    return { ok: true };
  });

  app.post('/v1/images/remove', async (request) => {
    const { imageId } = z.object({ imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).parse(request.body);
    await instances.removeImage(imageId);
    return { ok: true };
  });

  app.get('/v1/instances/:name/exec', { websocket: true }, async (socket, request) => {
    try {
      const { name } = nameParam.parse(request.params);
      const { envId, cols, rows } = z
        .object({ envId: z.uuid(), cols: z.string().optional(), rows: z.string().optional() })
        .parse(request.query);
      const info = await instances.ofEnvironment(name, envId);
      if (!info.running) throw new RunnerProblem('NOT_RUNNING', 'A instância não está em execução.');
      await openTerminal(docker, socket, { containerName: name, cols, rows });
    } catch (error) {
      const message = error instanceof RunnerProblem ? error.message : 'Não foi possível abrir o terminal.';
      socket.send(JSON.stringify({ type: 'unavailable', message }));
      socket.close(1011);
    }
  });

  await app.listen({ host: config.host, port: config.port });

  return {
    async close() {
      proxy.stop();
      await app.close();
    },
    labels: LABELS,
  };
}
