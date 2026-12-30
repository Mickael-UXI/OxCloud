import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type Docker from 'dockerode';
import type { RunnerConfig } from './config.ts';
import { isConflict, isNotFound, LABELS } from './engine.ts';
import { RunnerProblem } from './state.ts';

const run = promisify(execFile);
const PRIVATE_RANGES = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  '169.254.0.0/16',
  '127.0.0.0/8',
];
/** Each environment gets a /28: the gateway, the proxy, the prober and the instances. */
const SUBNET_SIZE = 16;

export function subnetAt(pool: string, index: number): string {
  const second = pool.split('.')[1];
  const offset = index * SUBNET_SIZE;
  return `10.${second}.${Math.floor(offset / 256)}.${offset % 256}/28`;
}

export function createNetworks(docker: Docker, config: RunnerConfig) {
  const chain = `OXC-${config.prefix.toUpperCase()}`.slice(0, 28);
  let egress: 'enforced' | 'unavailable' = 'unavailable';

  const iptables = (args: string[]) => run('iptables', ['-w', '5', ...args]);
  const ensureRule = async (table: string, rule: string[], position: 'insert' | 'append' = 'insert') => {
    try {
      await iptables(['-C', table, ...rule]);
    } catch {
      await iptables([position === 'insert' ? '-I' : '-A', table, ...rule]);
    }
  };

  /** Blocks new connections from application networks to private, link-local and host addresses. */
  async function installEgressFilter(): Promise<void> {
    if (config.egressFilter === 'off' || process.platform !== 'linux' || process.getuid?.() !== 0) return;
    try {
      await iptables(['-N', chain]).catch(() => {});
      await ensureRule(chain, ['-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'RETURN']);
      // Name resolution stays possible when the host's resolver has a private address.
      for (const protocol of ['udp', 'tcp']) {
        await ensureRule(chain, ['-p', protocol, '--dport', '53', '-j', 'RETURN'], 'append');
      }
      for (const range of PRIVATE_RANGES) {
        await ensureRule(chain, ['-d', range, '-j', 'DROP'], 'append');
      }
      await ensureRule('INPUT', [
        '-s',
        config.subnetPool,
        '-m',
        'conntrack',
        '--ctstate',
        'NEW',
        '-j',
        'DROP',
      ]);
      egress = 'enforced';
      // Firewall rules do not survive a reboot: cover the networks that already exist.
      const own = await docker.listNetworks({ filters: { label: [`${LABELS.prefix}=${config.prefix}`] } });
      for (const network of own) {
        const subnet = network.IPAM?.Config?.[0]?.Subnet;
        if (network.Labels?.[LABELS.env] && subnet) await filterNetwork(subnet);
      }
    } catch (error) {
      console.warn('[runner] filtro de saída indisponível:', (error as Error).message);
    }
  }

  const inside = (subnet: string) => ['-s', subnet, '-d', subnet, '-j', 'RETURN'];
  const jump = (subnet: string) => ['-s', subnet, '-j', chain];

  /**
   * Sends one network of this installation through the filter, keeping its own traffic
   * (proxy to instance) allowed. Matching the whole address pool instead would also drop
   * the traffic of another installation on the same computer.
   */
  async function filterNetwork(subnet: string) {
    if (egress !== 'enforced') return;
    await ensureRule(chain, inside(subnet));
    await ensureRule('DOCKER-USER', jump(subnet));
  }

  async function unfilterNetwork(subnet: string) {
    if (egress !== 'enforced') return;
    await iptables(['-D', 'DOCKER-USER', ...jump(subnet)]).catch(() => {});
    await iptables(['-D', chain, ...inside(subnet)]).catch(() => {});
  }

  const name = (envId: string) => `${config.prefix}-net-${envId}`;

  async function ensure(envId: string): Promise<string> {
    const networkName = name(envId);
    try {
      const existing = await docker.getNetwork(networkName).inspect();
      await filterNetwork(existing.IPAM!.Config![0]!.Subnet!);
      return networkName;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const taken = new Set(
      (await docker.listNetworks()).flatMap((n) => n.IPAM?.Config?.map((c) => c.Subnet) ?? []),
    );
    for (let index = 0; index < 4096; index += 1) {
      const subnet = subnetAt(config.subnetPool, index);
      if (taken.has(subnet)) continue;
      try {
        await docker.createNetwork({
          Name: networkName,
          Driver: 'bridge',
          CheckDuplicate: true,
          IPAM: { Config: [{ Subnet: subnet }] },
          Labels: { [LABELS.prefix]: config.prefix, [LABELS.env]: envId },
        });
        await filterNetwork(subnet);
        return networkName;
      } catch (error) {
        if (isConflict(error)) return ensure(envId);
        if (!/overlap/i.test((error as Error).message)) throw error;
      }
    }
    throw new RunnerProblem('NO_SUBNET', 'Não há sub-redes livres para novos ambientes.', 503);
  }

  async function connect(envId: string, containerName: string): Promise<void> {
    try {
      await docker.getNetwork(name(envId)).connect({ Container: containerName });
    } catch (error) {
      if (!/already exists|already attached/i.test((error as Error).message)) throw error;
    }
  }

  async function remove(envId: string, sharedContainers: string[]): Promise<void> {
    const network = docker.getNetwork(name(envId));
    // Rules go first: once the network is gone, a new one may take the same addresses.
    const subnet = await network.inspect().then(
      (info) => info.IPAM?.Config?.[0]?.Subnet,
      () => undefined,
    );
    if (subnet) await unfilterNetwork(subnet);
    for (const container of sharedContainers) {
      await network.disconnect({ Container: container, Force: true }).catch(() => {});
    }
    await network.remove().catch((error) => {
      if (!isNotFound(error)) throw error;
    });
  }

  return { installEgressFilter, ensure, connect, remove, name, egressStatus: () => egress };
}

export type Networks = ReturnType<typeof createNetworks>;
