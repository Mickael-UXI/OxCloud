import { LIMITS } from '@oxcloud/config';
import { createRunnerClient, type JobType } from '@oxcloud/core';
import { createDatabase, schema } from '@oxcloud/db';
import { Queue, Worker } from 'bullmq';
import { and, asc, eq, gt, isNull, lt, ne } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { applyDomains, applyEnvironment, destroyEnvironment } from './apply.ts';
import { createLogCollector, createMetricsCollector, heartbeat } from './collectors.ts';
import type { WorkerConfig, WorkerContext } from './context.ts';
import { findOrphanDeployments, runDeployment } from './deploy.ts';
import { createReconcileMemory, reconcile } from './reconcile.ts';
import { sweep } from './retention.ts';
import { processWebhook } from './webhooks.ts';

export { workerConfigFromEnv } from './config.ts';
export type { WorkerConfig } from './context.ts';

const OUTBOX_INTERVAL_MS = 300;
const JOB_PREFIX = 'outbox-';
const ORPHAN_AGE_MS = 10_000;

interface Queues {
  deployments: Queue;
  others: Queue;
}

/** Publishes stored intentions to the queue; a repeated publication has the same job id. */
export async function relayOutbox(ctx: WorkerContext, queues: Queues): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    const pending = await tx
      .select()
      .from(schema.outboxEvents)
      .where(isNull(schema.outboxEvents.publishedAt))
      .orderBy(asc(schema.outboxEvents.createdAt))
      .limit(50)
      .for('update', { skipLocked: true });
    for (const event of pending) {
      const queue = event.type === 'deployment.run' ? queues.deployments : queues.others;
      const jobId = `${JOB_PREFIX}${event.id}`;
      // An earlier copy that gave up would otherwise make the queue ignore this one. A job
      // that is running is locked: it stays, and the addition below is ignored.
      await queue.remove(jobId).catch(() => {});
      await queue.add(event.type, event.payload, {
        jobId,
        attempts: LIMITS.jobs.attempts,
        backoff: { type: 'exponential', delay: LIMITS.jobs.backoffMs },
        removeOnComplete: true,
        removeOnFail: 500,
      });
      await tx
        .update(schema.outboxEvents)
        .set({ publishedAt: new Date() })
        .where(eq(schema.outboxEvents.id, event.id));
    }
    return pending.length;
  });
}

/**
 * Puts back every intention that was published but never finished, so a stop, a removal
 * or a push is not lost because something was down while the queue was retrying.
 * Publications have their own check, which looks at who holds the environment.
 */
async function republishUnfinished(ctx: WorkerContext, afterMs: number) {
  const events = schema.outboxEvents;
  await ctx.db
    .update(events)
    .set({ publishedAt: null })
    .where(
      and(
        isNull(events.completedAt),
        ne(events.type, 'deployment.run'),
        lt(events.publishedAt, new Date(Date.now() - afterMs)),
        gt(events.createdAt, new Date(Date.now() - LIMITS.jobs.giveUpAfterMs)),
      ),
    );
}

async function handle(ctx: WorkerContext, type: JobType, payload: Record<string, unknown>) {
  switch (type) {
    case 'deployment.run':
      return runDeployment(ctx, payload.deploymentId as string);
    case 'environment.apply':
      return applyEnvironment(ctx, payload as unknown as Parameters<typeof applyEnvironment>[1]);
    case 'environment.destroy':
      return destroyEnvironment(ctx, payload as unknown as Parameters<typeof destroyEnvironment>[1]);
    case 'webhook.process':
      return processWebhook(ctx, payload.deliveryId as string);
    case 'domain.apply':
      return applyDomains(ctx, payload.environmentId as string);
  }
}

/** Runs a task repeatedly without overlapping itself. */
function every(intervalMs: number, task: () => Promise<unknown>, label: string) {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running: Promise<unknown> = Promise.resolve();
  const tick = () => {
    running = task()
      .catch((error) => console.error(`[worker] ${label}:`, (error as Error).message))
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, intervalMs);
      });
  };
  timer = setTimeout(tick, intervalMs);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}

export async function startWorker(config: WorkerConfig) {
  const { db, close: closeDatabase } = createDatabase(config.databaseUrl, 20);
  const connection = () => new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const publisher = connection();
  const queueConnection = connection();
  const deploymentConnection = connection();
  const otherConnection = connection();
  const ctx: WorkerContext = {
    config,
    db,
    publisher,
    runner: createRunnerClient(config.runnerUrl, config.runnerSecret),
  };

  const deploymentQueueName = `${config.queueName}-deployments`;
  const queues: Queues = {
    deployments: new Queue(deploymentQueueName, { connection: queueConnection }),
    others: new Queue(config.queueName, { connection: queueConnection }),
  };
  const concurrency = config.jobConcurrency ?? {
    deployments: LIMITS.jobs.deploymentConcurrency,
    others: LIMITS.jobs.concurrency,
  };
  const consume = (queueName: string, redis: Redis, slots: number) => {
    const worker = new Worker(
      queueName,
      async (job) => {
        await handle(ctx, job.name as JobType, job.data as Record<string, unknown>);
        await db
          .update(schema.outboxEvents)
          .set({ completedAt: new Date() })
          .where(eq(schema.outboxEvents.id, job.id!.slice(JOB_PREFIX.length)));
      },
      { connection: redis, concurrency: slots },
    );
    worker.on('failed', (job, error) => console.error(`[worker] tarefa ${job?.name} falhou:`, error.message));
    worker.on('error', (error) => console.error('[worker] fila:', error.message));
    return worker;
  };
  const workers = [
    consume(deploymentQueueName, deploymentConnection, concurrency.deployments),
    consume(config.queueName, otherConnection, concurrency.others),
  ];

  const stops: (() => Promise<void>)[] = [];
  const republishAfterMs = config.republishAfterMs ?? LIMITS.jobs.republishAfterMs;
  const logs = createLogCollector(ctx);
  if (config.loops !== false) {
    const metrics = createMetricsCollector(ctx);
    const memory = createReconcileMemory();
    const requeued = new Map<string, number>();
    stops.push(
      every(OUTBOX_INTERVAL_MS, () => relayOutbox(ctx, queues), 'caixa de saída'),
      every(
        Math.min(republishAfterMs, 30_000),
        () => republishUnfinished(ctx, republishAfterMs),
        'tarefas inacabadas',
      ),
      every(LIMITS.recovery.reconcileIntervalMs, () => reconcile(ctx, memory), 'reconciliação'),
      every(1_000, () => logs.tick(), 'logs'),
      every(LIMITS.metrics.sampleIntervalMs, () => metrics.tick(), 'métricas'),
      every(LIMITS.metrics.sampleIntervalMs, () => heartbeat(ctx), 'agente'),
      every(LIMITS.retention.sweepIntervalMs, () => sweep(ctx), 'retenção'),
      every(
        5_000,
        async () => {
          for (const { id } of await findOrphanDeployments(ctx, ORPHAN_AGE_MS)) {
            if (Date.now() - (requeued.get(id) ?? 0) < 60_000) continue;
            requeued.set(id, Date.now());
            await db
              .insert(schema.outboxEvents)
              .values({ type: 'deployment.run', payload: { deploymentId: id } });
          }
        },
        'publicações órfãs',
      ),
    );
    await heartbeat(ctx);
  }

  return {
    ctx,
    /** Removes every queued job; only tests use it, on their own queue names. */
    async obliterate() {
      await Promise.all(Object.values(queues).map((queue) => queue.obliterate({ force: true })));
    },
    async close() {
      await Promise.all(stops.map((stop) => stop()));
      logs.stop();
      await Promise.all(workers.map((worker) => worker.close(true)));
      await Promise.all(Object.values(queues).map((queue) => queue.close()));
      const connections = [publisher, queueConnection, deploymentConnection, otherConnection];
      await Promise.all(connections.map((redis) => redis.quit()));
      await closeDatabase();
    },
  };
}
