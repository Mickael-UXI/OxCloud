import {
  appendLogs,
  createRedactor,
  type KeyRing,
  logChannel,
  type NewLog,
  type RunnerClient,
  secretValuesForRedaction,
} from '@oxcloud/core';
import type { Database } from '@oxcloud/db';
import type { Redis } from 'ioredis';

export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  queueName: string;
  runnerUrl: string;
  runnerSecret: string;
  dataDir: string;
  examplesDir: string;
  appsDomain: string;
  resourcePrefix: string;
  ring: KeyRing;
  github?: {
    appId: string;
    privateKey: string;
    apiUrl: string;
  };
  /** How many queued jobs of each kind run at once. */
  jobConcurrency?: { deployments: number; others: number };
  /** How long a queued job may stay unfinished before it is published again. */
  republishAfterMs?: number;
  /** Disable the periodic loops in tests that drive them by hand. */
  loops?: boolean;
}

export interface WorkerContext {
  config: WorkerConfig;
  db: Database;
  runner: RunnerClient;
  publisher: Redis;
}

/** Appends entries with the environment's secrets hidden and wakes open streams. */
export async function writeLogs(ctx: WorkerContext, entries: NewLog[]): Promise<void> {
  const byEnvironment = Map.groupBy(entries, (entry) => entry.environmentId);
  for (const [environmentId, group] of byEnvironment) {
    const secrets = await secretValuesForRedaction(ctx.db, ctx.config.ring, environmentId);
    await appendLogs(ctx.db, group, createRedactor(secrets), (id) => {
      void ctx.publisher.publish(logChannel(id), '1');
    });
  }
}

export function platformLog(
  ctx: WorkerContext,
  target: { environmentId: string; applicationId: string; deploymentId?: string | null },
  message: string,
): Promise<void> {
  return writeLogs(ctx, [{ ...target, source: 'platform', stream: 'system', message }]);
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
