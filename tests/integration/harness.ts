/**
 * Real PostgreSQL, Redis and Docker for integration suites. Every run uses its own
 * database, ports, subnet pool and resource prefix, and removes them afterwards.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { keyRingFromEnv } from '@oxcloud/core';
import { createDatabase, type Database, schema } from '@oxcloud/db';
import { runMigrations } from '@oxcloud/db/migrate';
import { type RunnerConfig, startRunner } from '@oxcloud/runner';
import { startWorker, type WorkerConfig } from '@oxcloud/worker';
import { Redis } from 'ioredis';
import postgres from 'postgres';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../..', import.meta.url));
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

export const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
export const REDIS_URL = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? '';

/** Suites are reported as skipped, never as passed, when a dependency is missing. */
export async function probeServices(): Promise<{ data: boolean; docker: boolean }> {
  let data = false;
  if (DATABASE_URL && REDIS_URL) {
    const sql = postgres(DATABASE_URL, { max: 1, connect_timeout: 3 });
    const redis = new Redis(REDIS_URL, { lazyConnect: true, connectTimeout: 3000, maxRetriesPerRequest: 1 });
    redis.on('error', () => {});
    try {
      await sql`select 1`;
      await redis.connect();
      await redis.ping();
      data = true;
    } catch {
      data = false;
    } finally {
      await sql.end({ timeout: 1 });
      redis.disconnect();
    }
  }
  const docker = await run('docker', ['info', '--format', '{{.ServerVersion}}']).then(
    () => true,
    () => false,
  );
  return { data, docker };
}

export async function createTestDatabase() {
  const name = `oxt_${randomBytes(6).toString('hex')}`;
  const admin = postgres(DATABASE_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const url = new URL(DATABASE_URL);
  url.pathname = `/${name}`;
  await runMigrations(url.href);
  return {
    url: url.href,
    async drop() {
      await admin.unsafe(`drop database ${name} with (force)`);
      await admin.end({ timeout: 2 });
    },
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

export async function waitFor<T>(
  probe: () => Promise<T | undefined | null | false>,
  { timeoutMs = 90_000, intervalMs = 250, label = 'condição' } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Tempo esgotado esperando ${label}. ${lastError ? String(lastError) : ''}`);
}

/** Undoes the egress rules of one run, leaving every other rule untouched. */
export async function removeFirewallRules(chain: string, subnetPool: string) {
  const iptables = (...args: string[]) => run('iptables', ['-w', '5', ...args]).catch(() => {});
  const listed = await run('iptables', ['-w', '5', '-S', 'DOCKER-USER']).catch(() => ({ stdout: '' }));
  for (const rule of listed.stdout.split('\n').filter((line) => line.endsWith(` -j ${chain}`))) {
    await iptables('-D', ...rule.split(' ').slice(1));
  }
  await iptables('-D', 'INPUT', '-s', subnetPool, '-m', 'conntrack', '--ctstate', 'NEW', '-j', 'DROP');
  await iptables('-F', chain);
  await iptables('-X', chain);
}

export async function startPlatform(
  options: { github?: WorkerConfig['github']; jobConcurrency?: WorkerConfig['jobConcurrency'] } = {},
) {
  const prefix = `oxt${randomBytes(3).toString('hex')}`;
  const database = await createTestDatabase();
  const dataDir = await mkdtemp(join(tmpdir(), `${prefix}-`));
  const secret = randomBytes(32).toString('hex');
  const runnerPort = await freePort();
  const proxyPort = await freePort();
  const loopbackStart = 20_000 + Math.floor(Math.random() * 9_000);
  const subnetPool = `10.${220 + Math.floor(Math.random() * 30)}.0.0/16`;
  const masterKey = randomBytes(32).toString('base64');
  const ring = keyRingFromEnv({
    OXCLOUD_MASTER_KEY: masterKey,
    OXCLOUD_MASTER_KEY_VERSION: 1,
    OXCLOUD_PREVIOUS_MASTER_KEYS: undefined,
  });

  const runnerConfig: RunnerConfig = {
    host: '127.0.0.1',
    port: runnerPort,
    secret,
    dataDir,
    prefix,
    proxyHttpPort: proxyPort,
    loopbackStart,
    loopbackEnd: loopbackStart + 7,
    subnetPool,
    builder: process.env.TEST_BUILDER ?? 'default',
    egressFilter: 'auto',
    proxyImage: 'caddy:2-alpine',
    proberImage: 'node:22-alpine',
  };
  let runner = await startRunner(runnerConfig);
  let movedDirectory: string | undefined;
  const workerConfig: WorkerConfig = {
    databaseUrl: database.url,
    redisUrl: REDIS_URL,
    queueName: `${prefix}-jobs`,
    runnerUrl: `http://127.0.0.1:${runnerPort}`,
    runnerSecret: secret,
    dataDir,
    examplesDir: join(root, 'examples'),
    appsDomain: 'apps.localhost',
    resourcePrefix: prefix,
    ring,
    github: options.github,
    jobConcurrency: options.jobConcurrency,
    // Short enough for a test to see a lost job picked up again.
    republishAfterMs: 3_000,
  };
  const { db, close } = createDatabase(database.url);
  let worker = await startWorker(workerConfig);
  let workerRunning = true;

  return {
    db,
    ring,
    masterKey,
    runnerSecret: secret,
    runnerUrl: `http://127.0.0.1:${runnerPort}`,
    databaseUrl: database.url,
    prefix,
    proxyPort,
    portRange: { start: loopbackStart, end: loopbackStart + 7 },
    workerConfig,
    get worker() {
      return worker;
    },
    /** Restarts both agents from a copy of the data folder, as after moving the project. */
    async moveDataDirectory() {
      await this.stopWorker();
      await runner.close();
      movedDirectory = await mkdtemp(join(tmpdir(), `${prefix}-moved-`));
      await cp(dataDir, movedDirectory, { recursive: true });
      runner = await startRunner({ ...runnerConfig, dataDir: movedDirectory });
      workerConfig.dataDir = movedDirectory;
      await this.resumeWorker();
    },
    async stopWorker() {
      await worker.close();
      workerRunning = false;
    },
    async resumeWorker() {
      worker = await startWorker(workerConfig);
      workerRunning = true;
    },
    async restartWorker() {
      await this.stopWorker();
      await this.resumeWorker();
    },
    /** The real worker program in its own process, so a test can kill it without warning. */
    spawnWorker() {
      return spawn(process.execPath, ['--import', 'tsx', join(root, 'apps/worker/src/main.ts')], {
        cwd: root,
        stdio: 'ignore',
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DATABASE_URL: database.url,
          REDIS_URL,
          OXCLOUD_MASTER_KEY: masterKey,
          OXCLOUD_AUTH_SECRET: randomBytes(32).toString('hex'),
          OXCLOUD_RUNNER_SECRET: secret,
          OXCLOUD_SETUP_TOKEN: randomBytes(16).toString('hex'),
          OXCLOUD_RESOURCE_PREFIX: prefix,
          OXCLOUD_DATA_DIR: dataDir,
          RUNNER_URL: `http://127.0.0.1:${runnerPort}`,
          APPS_DOMAIN: 'apps.localhost',
        },
      });
    },
    async destroy() {
      const environments = await db.select().from(schema.environments);
      for (const environment of environments) {
        await worker.ctx.runner
          .destroyEnvironment({ envId: environment.id, token: environment.fencingToken + 1 }, true)
          .catch(() => {});
      }
      for (const artifact of await db.select().from(schema.artifacts)) {
        await worker.ctx.runner.removeImage(artifact.imageId).catch(() => {});
      }
      if (!workerRunning) await this.resumeWorker();
      await worker.obliterate().catch(() => {});
      await worker.close();
      await runner.close();
      await run('docker', ['rm', '-f', `${prefix}-proxy`, `${prefix}-prober`]).catch(() => {});
      await run('docker', ['network', 'rm', `${prefix}-edge`]).catch(() => {});
      await removeFirewallRules(`OXC-${prefix.toUpperCase()}`, subnetPool);
      await close();
      await database.drop();
      await rm(dataDir, { recursive: true, force: true });
      if (movedDirectory) await rm(movedDirectory, { recursive: true, force: true });
    },
  };
}

export type Platform = Awaited<ReturnType<typeof startPlatform>>;

export async function createOwner(db: Database) {
  const userId = randomUUID();
  await db
    .insert(schema.user)
    .values({ id: userId, name: 'Pessoa de teste', email: `${userId}@teste.local` });
  const [workspace] = await db.insert(schema.workspaces).values({ name: 'Arcade Studio' }).returning();
  await db.insert(schema.memberships).values({ workspaceId: workspace!.id, userId, role: 'owner' });
  const [project] = await db
    .insert(schema.projects)
    .values({ workspaceId: workspace!.id, name: 'Arcade', slug: 'arcade' })
    .returning();
  return { userId, workspaceId: workspace!.id, projectId: project!.id };
}

/** Puts a workspace on a paid plan, so a suite can run more than one service. */
export async function subscribe(db: Database, workspaceId: string, planId: 'pro' | 'team') {
  await db.insert(schema.subscriptions).values({ workspaceId, planId, planVersion: 1, status: 'active' });
}
