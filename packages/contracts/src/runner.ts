import { LIMITS } from '@oxcloud/config';
import { z } from 'zod';
import { healthPathSchema, relativePathSchema, volumePathSchema } from './settings.ts';
import { APP_TYPES, RUNTIMES } from './states.ts';

/**
 * Fencing data required by every mutating command. The token grows each time a
 * worker takes the environment lease, so commands from a stale holder are refused.
 */
export const fenceSchema = z.object({
  envId: z.uuid(),
  token: z.number().int().positive(),
});
export type Fence = z.infer<typeof fenceSchema>;

export const instanceNameSchema = z.string().regex(/^[a-z][a-z0-9-]{3,62}$/);
export const imageIdSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const hostnameSchema = z.string().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/);

export const buildRequestSchema = z.object({
  envId: z.uuid(),
  deploymentId: z.uuid(),
  appType: z.enum(APP_TYPES),
  /** Directory name inside the runner's sources folder, prepared by the worker. */
  sourceId: z.string().regex(/^[a-f0-9-]{36}$/),
  recipe: z.object({
    runtime: z.enum(RUNTIMES),
    rootDir: relativePathSchema,
    buildCommand: z.string().max(500).nullable(),
    startCommand: z.string().max(500).nullable(),
    outputDir: relativePathSchema.nullable(),
    port: z.number().int().nullable(),
  }),
  buildSecrets: z.record(z.string(), z.string()).default({}),
});
export type BuildRequest = z.infer<typeof buildRequestSchema>;

export type BuildEvent =
  | { type: 'log'; line: string }
  | { type: 'result'; imageId: string; imageTag: string; sizeBytes: number }
  | { type: 'error'; code: string; message: string };

export const createInstanceSchema = z.object({
  fence: fenceSchema,
  deploymentId: z.uuid(),
  name: instanceNameSchema,
  appType: z.enum(APP_TYPES),
  imageId: imageIdSchema,
  env: z.record(z.string(), z.string()),
  port: z.number().int().min(1024).max(65535).nullable(),
  cpuMillis: z.number().int().min(LIMITS.container.minCpuMillis).max(LIMITS.container.maxCpuMillis),
  memoryMb: z.number().int().min(LIMITS.container.minMemoryMb).max(LIMITS.container.maxMemoryMb),
  /** The runner derives the volume name from the environment; only the flag travels. */
  volumeMountPath: volumePathSchema.nullable(),
});
export type CreateInstance = z.infer<typeof createInstanceSchema>;

export const probeSchema = z.object({
  path: healthPathSchema,
  port: z.number().int().min(1024).max(65535),
});

export interface ProbeResult {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
}

export interface InstanceInfo {
  name: string;
  exists: boolean;
  containerId: string | null;
  envId: string | null;
  deploymentId: string | null;
  running: boolean;
  exitCode: number | null;
  oomKilled: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}

export const stopInstanceSchema = z.object({ fence: fenceSchema });

export const routeSchema = z.object({
  fence: fenceSchema,
  hosts: z.array(hostnameSchema).max(20),
  loopbackPort: z.number().int().min(1024).max(65535).nullable(),
  target: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('instance'),
      instanceName: instanceNameSchema,
      port: z.number().int(),
      deploymentId: z.uuid(),
    }),
    z.object({ kind: z.literal('stopped') }),
    z.object({ kind: z.literal('removed') }),
  ]),
});
export type RouteCommand = z.infer<typeof routeSchema>;

export interface RouteInfo {
  hosts: string[];
  loopbackPort: number | null;
  instanceName: string | null;
  deploymentId: string | null;
}

export const destroyEnvironmentSchema = z.object({ fence: fenceSchema, removeVolumes: z.boolean() });

export interface LogLine {
  /** RFC 3339 timestamp with nanoseconds, as reported by the engine. */
  ts: string;
  stream: 'stdout' | 'stderr';
  line: string;
  truncated: boolean;
}

export interface InstanceStats {
  sampledAt: string;
  cpuTotalNs: number;
  memoryBytes: number;
  memoryLimitBytes: number;
  writableBytes: number | null;
  volumeBytes: number | null;
}

export interface HttpStats {
  requests: number;
  errors: number;
  durationMsTotal: number;
  durationMsMax: number;
}

export interface RunnerHealth {
  ok: boolean;
  engineVersion: string;
  egressFilter: 'enforced' | 'unavailable';
  builder: string;
  managedContainers: number;
}
