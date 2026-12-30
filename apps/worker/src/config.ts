import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Env, githubAppConfigured } from '@oxcloud/config';
import { keyRingFromEnv } from '@oxcloud/core';
import type { WorkerConfig } from './context.ts';

export function workerConfigFromEnv(env: Env): WorkerConfig {
  return {
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    queueName: `${env.OXCLOUD_RESOURCE_PREFIX}-jobs`,
    runnerUrl: env.RUNNER_URL,
    runnerSecret: env.OXCLOUD_RUNNER_SECRET,
    dataDir: resolve(env.OXCLOUD_DATA_DIR),
    examplesDir: fileURLToPath(new URL('../../../examples', import.meta.url)),
    appsDomain: env.APPS_DOMAIN,
    resourcePrefix: env.OXCLOUD_RESOURCE_PREFIX,
    ring: keyRingFromEnv(env),
    github: githubAppConfigured(env)
      ? {
          appId: env.GITHUB_APP_ID!,
          privateKey: Buffer.from(env.GITHUB_APP_PRIVATE_KEY_BASE64!, 'base64').toString('utf8'),
          apiUrl: env.GITHUB_API_URL,
        }
      : undefined,
  };
}
