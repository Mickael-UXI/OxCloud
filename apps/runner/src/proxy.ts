import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HttpStats, ProbeResult } from '@oxcloud/contracts';
import type Docker from 'dockerode';
import { renderCaddyConfig } from './caddy.ts';
import type { RunnerConfig } from './config.ts';
import { ensureImage, execIn, isConflict, isNotFound, isNotModified, LABELS } from './engine.ts';
import type { Networks } from './network.ts';
import { RunnerProblem, type RunnerState } from './state.ts';

/** Probe script run in the prober container. It never follows redirects and reads little. */
const PROBE_SCRIPT = `
const http = require('node:http');
const [host, port, path, hostHeader] = process.argv.slice(1);
const done = (result) => { process.stdout.write(JSON.stringify(result)); process.exit(0); };
const request = http.request({ host, port: Number(port), path, method: 'GET',
  headers: { host: hostHeader, 'user-agent': 'oxcloud-probe', connection: 'close' } }, (response) => {
  response.resume();
  done({ statusCode: response.statusCode, deploymentId: response.headers['x-oxcloud-deployment'] || null, error: null });
});
request.on('error', (error) => done({ statusCode: null, deploymentId: null, error: error.code || error.message }));
setTimeout(() => done({ statusCode: null, deploymentId: null, error: 'TIMEOUT' }), 3000);
request.end();
`;

interface ProbeOutput {
  statusCode: number | null;
  deploymentId: string | null;
  error: string | null;
}

export function createProxy(docker: Docker, config: RunnerConfig, state: RunnerState, networks: Networks) {
  const proxyName = `${config.prefix}-proxy`;
  const proberName = `${config.prefix}-prober`;
  const configDir = join(config.dataDir, 'proxy');
  const ports = Array.from(
    { length: config.loopbackEnd - config.loopbackStart + 1 },
    (_, index) => config.loopbackStart + index,
  );
  let queue: Promise<unknown> = Promise.resolve();
  /** Reloads are serialized so concurrent route changes can never overwrite each other. */
  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  const stats = new Map<string, HttpStats>();

  async function writeConfig() {
    await mkdir(configDir, { recursive: true });
    const file = join(configDir, 'caddy.json');
    await writeFile(`${file}.tmp`, JSON.stringify(renderCaddyConfig(state.routes(), ports)));
    await rename(`${file}.tmp`, file);
  }

  /**
   * A shared container is reused only while it matches what this agent would create
   * today. One left behind by another folder or other ports would never see new routes.
   */
  async function ensureRunning(options: Docker.ContainerCreateOptions & { name: string }) {
    const spec = createHash('sha256').update(JSON.stringify(options)).digest('hex').slice(0, 16);
    const container = docker.getContainer(options.name);
    const current = await container.inspect().catch((error) => {
      if (isNotFound(error)) return null;
      throw error;
    });
    if (current?.Config.Labels?.[LABELS.spec] === spec) {
      if (!current.State.Running) await container.start();
      return;
    }
    if (current) await container.remove({ force: true });
    try {
      await docker.createContainer({ ...options, Labels: { ...options.Labels, [LABELS.spec]: spec } });
    } catch (failure) {
      if (!isConflict(failure)) throw failure;
    }
    await container.start().catch((failure) => {
      if (!isNotModified(failure)) throw failure;
    });
  }

  const edgeNetwork = `${config.prefix}-edge`;

  /**
   * Shared containers are born on a user defined network, so the engine's DNS is in
   * place before they join any environment network.
   */
  async function ensureEdgeNetwork() {
    try {
      await docker.getNetwork(edgeNetwork).inspect();
    } catch (error) {
      if (!isNotFound(error)) throw error;
      await docker
        .createNetwork({ Name: edgeNetwork, Driver: 'bridge', Labels: { [LABELS.prefix]: config.prefix } })
        .catch((failure) => {
          if (!isConflict(failure)) throw failure;
        });
    }
  }

  async function ensureContainers() {
    await ensureEdgeNetwork();
    await ensureImage(docker, config.proxyImage);
    await ensureImage(docker, config.proberImage);
    await writeConfig();
    const published = [80, ...ports];
    await ensureRunning({
      name: proxyName,
      Image: config.proxyImage,
      Cmd: ['caddy', 'run', '--config', '/etc/oxc/caddy.json'],
      Labels: { [LABELS.prefix]: config.prefix, [LABELS.role]: 'proxy' },
      ExposedPorts: Object.fromEntries(published.map((port) => [`${port}/tcp`, {}])),
      HostConfig: {
        NetworkMode: edgeNetwork,
        Binds: [`${configDir}:/etc/oxc:ro`],
        RestartPolicy: { Name: 'unless-stopped' },
        PortBindings: Object.fromEntries(
          published.map((port) => [
            `${port}/tcp`,
            [{ HostIp: '127.0.0.1', HostPort: String(port === 80 ? config.proxyHttpPort : port) }],
          ]),
        ),
        LogConfig: { Type: 'json-file', Config: { 'max-size': '20m', 'max-file': '2' } },
      },
    });
    await ensureRunning({
      name: proberName,
      Image: config.proberImage,
      Cmd: ['node', '-e', 'setInterval(() => {}, 3600000)'],
      User: '1000:1000',
      Labels: { [LABELS.prefix]: config.prefix, [LABELS.role]: 'prober' },
      HostConfig: {
        NetworkMode: edgeNetwork,
        RestartPolicy: { Name: 'unless-stopped' },
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        Memory: 128 * 1024 * 1024,
        Init: true,
      },
    });
  }

  async function attach(envId: string) {
    await networks.ensure(envId);
    await networks.connect(envId, proxyName);
    await networks.connect(envId, proberName);
  }

  async function reload() {
    await writeConfig();
    let lastError = '';
    // A freshly started proxy needs a moment before its admin endpoint answers.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const result = await execIn(docker, proxyName, ['caddy', 'reload', '--config', '/etc/oxc/caddy.json']);
      if (result.exitCode === 0) return;
      lastError = result.stderr.slice(-500);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new RunnerProblem('ROUTE_FAILED', `O proxy recusou a configuração: ${lastError}`, 500);
  }

  async function probe(host: string, port: number, path: string, hostHeader: string): Promise<ProbeOutput> {
    const result = await execIn(docker, proberName, [
      'node',
      '-e',
      PROBE_SCRIPT,
      host,
      String(port),
      path,
      hostHeader,
    ]);
    try {
      return JSON.parse(result.stdout) as ProbeOutput;
    } catch {
      return { statusCode: null, deploymentId: null, error: 'PROBE_FAILED' };
    }
  }

  async function probeInstance(instanceName: string, port: number, path: string): Promise<ProbeResult> {
    const output = await probe(instanceName, port, path, `${instanceName}:${port}`);
    const ok = output.statusCode !== null && output.statusCode >= 200 && output.statusCode < 300;
    return { ok, statusCode: output.statusCode, error: output.error };
  }

  function record(line: string) {
    if (!line.startsWith('{')) return;
    try {
      const entry = JSON.parse(line) as {
        logger?: string;
        status?: number;
        duration?: number;
        request?: { host?: string };
      };
      if (!entry.logger?.startsWith('http.log.access') || !entry.request?.host) return;
      const [host, port] = entry.request.host.split(':');
      const match = Object.entries(state.routes()).find(
        ([, route]) =>
          route.hosts.includes(host!) || (host === '127.0.0.1' && route.loopbackPort === Number(port)),
      );
      if (!match) return;
      const current = stats.get(match[0]) ?? {
        requests: 0,
        errors: 0,
        durationMsTotal: 0,
        durationMsMax: 0,
      };
      const durationMs = (entry.duration ?? 0) * 1000;
      current.requests += 1;
      current.errors += (entry.status ?? 0) >= 500 ? 1 : 0;
      current.durationMsTotal += durationMs;
      current.durationMsMax = Math.max(current.durationMsMax, durationMs);
      stats.set(match[0], current);
    } catch {
      // Lines that are not access records are ignored.
    }
  }

  let logStream: NodeJS.ReadableStream | undefined;
  /** Follows the proxy access log to measure requests, errors and latency per environment. */
  async function followAccessLog() {
    const stream = await docker.getContainer(proxyName).logs({
      follow: true,
      stdout: true,
      stderr: false,
      since: Math.floor(Date.now() / 1000),
    });
    logStream = stream;
    let buffer = '';
    const sink = {
      write(chunk: Buffer) {
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\n');
        buffer = lines.pop()!;
        for (const line of lines) record(line);
        return true;
      },
    } as NodeJS.WritableStream;
    docker.modem.demuxStream(stream, sink, sink);
  }

  return {
    proxyName,
    proberName,
    async start() {
      await ensureContainers();
      for (const envId of Object.keys(state.routes())) await attach(envId);
      await serialize(reload);
      await followAccessLog();
    },
    stop() {
      (logStream as { destroy?: () => void } | undefined)?.destroy?.();
    },
    attach,
    reload: () => serialize(reload),
    probeInstance,
    /** Sends a request through the proxy, as a browser would, and reports who answered. */
    async verify(host: string, path: string) {
      const output = await probe(proxyName, 80, path, host);
      return { statusCode: output.statusCode, deploymentId: output.deploymentId };
    },
    drainStats(): Record<string, HttpStats> {
      const result = Object.fromEntries(stats);
      stats.clear();
      return result;
    },
  };
}

export type Proxy = ReturnType<typeof createProxy>;
