/**
 * The outbound filter of application networks, with two installations on one host.
 * It needs Linux, Docker and root, because it writes real firewall rules.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunnerConfig } from '../../apps/runner/src/config.ts';
import { createEngine } from '../../apps/runner/src/engine.ts';
import { createNetworks } from '../../apps/runner/src/network.ts';
import { freePort, probeServices, removeFirewallRules } from './harness.ts';

const run = promisify(execFile);
const IMAGE = 'node:22-alpine';
const ENV = 'env';
const services = await probeServices();
const canFilter = services.docker && process.platform === 'linux' && process.getuid?.() === 0;

/** Prints the body of the page, or "bloqueado" when nothing answers in time. */
const FETCH = `fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
  .then((response) => response.text())
  .then((body) => process.stdout.write(body))
  .catch(() => process.stdout.write('bloqueado'));`;
const SERVE = `require('node:http').createServer((_, response) => response.end('ok')).listen(80);`;

async function fetchFrom(container: string, url: string): Promise<string> {
  const { stdout } = await run('docker', ['exec', container, 'node', '-e', FETCH, url]);
  return stdout;
}

/** Loopback is never filtered, so this only waits for the server to start. */
async function listening(container: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await fetchFrom(container, 'http://127.0.0.1')) === 'ok') return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`O servidor de ${container} não respondeu.`);
}

describe.skipIf(!canFilter)('filtro de saída com duas instalações no mesmo computador', () => {
  const tag = randomBytes(3).toString('hex');
  // Outside the pools of the other suites and of the default installation.
  const pool = `10.${190 + Math.floor(Math.random() * 10)}.0.0/16`;
  const docker = createEngine();
  const installation = (letter: string, egressFilter: RunnerConfig['egressFilter']) => {
    const prefix = `oxt${tag}${letter}`;
    const config = { prefix, subnetPool: pool, egressFilter } as RunnerConfig;
    return {
      prefix,
      chain: `OXC-${prefix.toUpperCase()}`,
      client: `${prefix}-client`,
      server: `${prefix}-server`,
      gateway: '',
      networks: createNetworks(docker, config),
    };
  };
  const filtered = [installation('a', 'auto'), installation('b', 'auto')] as const;
  const unfiltered = installation('c', 'off');
  const all = [...filtered, unfiltered];
  const host = createServer((_, response) => response.end('computador'));
  const neighbour = `oxt${tag}-vizinho`;
  let hostPort = 0;
  let publishedPort = '';

  beforeAll(async () => {
    hostPort = await freePort();
    await new Promise<void>((resolve) => host.listen(hostPort, '0.0.0.0', resolve));
    // A container outside every installation, reachable only through a published port.
    await run('docker', ['run', '-d', '--name', neighbour, '-p', '0:80', IMAGE, 'node', '-e', SERVE]);
    const { stdout: mapping } = await run('docker', ['port', neighbour, '80/tcp']);
    publishedPort = mapping.split('\n')[0]!.split(':').at(-1)!;

    for (const item of all) {
      await item.networks.installEgressFilter();
      const network = await item.networks.ensure(ENV);
      const shared = ['run', '-d', '--network', network];
      await run('docker', [...shared, '--name', item.server, IMAGE, 'node', '-e', SERVE]);
      await run('docker', [...shared, '--name', item.client, IMAGE, 'sleep', '600']);
      const { stdout } = await run('docker', [
        'exec',
        item.client,
        'sh',
        '-c',
        "ip route | awk '/^default/ { print $3 }'",
      ]);
      item.gateway = stdout.trim();
    }
    for (const item of all) await listening(item.server);
  });

  afterAll(async () => {
    host.close();
    await run('docker', ['rm', '-f', neighbour]).catch(() => {});
    for (const item of all) {
      await run('docker', ['rm', '-f', item.client, item.server]).catch(() => {});
      await item.networks.remove(ENV, []).catch(() => {});
      await removeFirewallRules(item.chain, pool);
    }
  });

  it('mantém o tráfego dentro da rede de cada instalação', async () => {
    for (const item of filtered) {
      expect(await fetchFrom(item.client, `http://${item.server}`), item.prefix).toBe('ok');
    }
  });

  it('bloqueia o computador e endereços privados a partir das aplicações', async () => {
    for (const item of filtered) {
      expect(await fetchFrom(item.client, `http://${item.gateway}:${hostPort}`)).toBe('bloqueado');
      expect(await fetchFrom(item.client, `http://${item.gateway}:${publishedPort}`)).toBe('bloqueado');
    }
  });

  it('não aplica o filtro de uma instalação às redes de outra', async () => {
    const url = `http://${unfiltered.gateway}:${publishedPort}`;
    expect(await fetchFrom(unfiltered.client, url)).toBe('ok');
  });
});
