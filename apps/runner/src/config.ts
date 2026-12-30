import { resolve } from 'node:path';
import type { Env } from '@oxcloud/config';

export interface RunnerConfig {
  host: string;
  port: number;
  secret: string;
  dataDir: string;
  /** Namespace of every Docker object this agent is allowed to touch. */
  prefix: string;
  proxyHttpPort: number;
  loopbackStart: number;
  loopbackEnd: number;
  subnetPool: string;
  builder: string;
  egressFilter: 'auto' | 'off';
  proxyImage: string;
  proberImage: string;
}

export function runnerConfigFromEnv(env: Env): RunnerConfig {
  const url = new URL(env.RUNNER_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 80),
    secret: env.OXCLOUD_RUNNER_SECRET,
    dataDir: resolve(env.OXCLOUD_DATA_DIR),
    prefix: env.OXCLOUD_RESOURCE_PREFIX,
    proxyHttpPort: env.APPS_HTTP_PORT,
    loopbackStart: env.APPS_LOOPBACK_PORT_START,
    loopbackEnd: env.APPS_LOOPBACK_PORT_END,
    subnetPool: env.OXCLOUD_SUBNET_POOL,
    builder: env.OXCLOUD_BUILDER,
    egressFilter: env.OXCLOUD_EGRESS_FILTER,
    proxyImage: 'caddy:2-alpine',
    proberImage: 'node:22-alpine',
  };
}
