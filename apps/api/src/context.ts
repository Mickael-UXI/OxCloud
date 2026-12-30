import { type Env, githubAppConfigured, stripeConfigured } from '@oxcloud/config';
import { createRunnerClient, type KeyRing, keyRingFromEnv, type RunnerClient } from '@oxcloud/core';
import { createDatabase, type Database } from '@oxcloud/db';
import { Redis } from 'ioredis';
import { type Auth, createAuth } from './auth.ts';

export interface ApiContext {
  env: Env;
  db: Database;
  ring: KeyRing;
  runner: RunnerClient;
  redis: Redis;
  /** Dedicated connection for pub/sub, which cannot run other commands. */
  subscriber: Redis;
  auth: Auth;
  production: boolean;
  githubReady: boolean;
  stripeReady: boolean;
  close(): Promise<void>;
}

export function createContext(env: Env): ApiContext {
  const { db, close } = createDatabase(env.DATABASE_URL, 20);
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
  const subscriber = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  return {
    env,
    db,
    ring: keyRingFromEnv(env),
    runner: createRunnerClient(env.RUNNER_URL, env.OXCLOUD_RUNNER_SECRET),
    redis,
    subscriber,
    auth: createAuth(env, db),
    production: env.OXCLOUD_MODE === 'production',
    githubReady: githubAppConfigured(env),
    stripeReady: stripeConfigured(env),
    async close() {
      await Promise.all([redis.quit(), subscriber.quit()]);
      await close();
    },
  };
}
