import { LIMITS } from '@oxcloud/config';
import type { LogLine } from '@oxcloud/contracts';
import { getRevision, type NewLog, parseSettings } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, eq, isNull } from 'drizzle-orm';
import { type WorkerContext, writeLogs } from './context.ts';

const { instances, environments, deployments, metricSamples, runners } = schema;

/** Fixed width "seconds.nanoseconds", so log positions compare as strings. */
export function position(ts: string): string {
  const match = /^(.+?)(?:\.(\d+))?Z$/.exec(ts);
  if (!match) return ''.padStart(21, '0');
  const seconds = String(Math.floor(Date.parse(`${match[1]}Z`) / 1000)).padStart(11, '0');
  return `${seconds}.${(match[2] ?? '').padEnd(9, '0').slice(0, 9)}`;
}

/** Skips everything already stored when a stream restarts from the saved cursor. */
export function createCursorFilter(cursor: string | null) {
  const [savedTs, savedOrdinal] = cursor?.split('|') ?? [];
  const saved = savedTs ? position(savedTs) : '';
  let lastPosition = '';
  let ordinal = 0;
  return (ts: string): string | null => {
    const current = position(ts);
    ordinal = current === lastPosition ? ordinal + 1 : 0;
    lastPosition = current;
    if (saved && (current < saved || (current === saved && ordinal <= Number(savedOrdinal)))) return null;
    return `${ts}|${ordinal}`;
  };
}

async function liveWithContext(ctx: WorkerContext) {
  return ctx.db
    .select({ instance: instances, environment: environments, deployment: deployments })
    .from(instances)
    .innerJoin(environments, eq(environments.id, instances.environmentId))
    .innerJoin(deployments, eq(deployments.id, instances.deploymentId))
    .where(and(isNull(instances.removedAt), isNull(environments.deletedAt)));
}

type Live = Awaited<ReturnType<typeof liveWithContext>>[number];

export function createLogCollector(ctx: WorkerContext) {
  const following = new Map<string, AbortController>();

  async function follow(row: Live, abort: AbortController) {
    const { instance, deployment } = row;
    const accept = createCursorFilter(instance.logCursor);
    const since = instance.logCursor?.split('|')[0] ?? null;
    let pending: NewLog[] = [];
    let cursor: string | null = null;
    let windowStart = Date.now();
    let inWindow = 0;
    let dropped = 0;
    let flushing: Promise<void> = Promise.resolve();
    const base = {
      environmentId: instance.environmentId,
      applicationId: deployment.applicationId,
      deploymentId: instance.deploymentId,
      instanceId: instance.id,
      source: 'runtime' as const,
    };

    const flush = () => {
      const batch = pending;
      const saved = cursor;
      pending = [];
      if (batch.length === 0) return flushing;
      flushing = flushing
        .then(async () => {
          await writeLogs(ctx, batch);
          await ctx.db.update(instances).set({ logCursor: saved }).where(eq(instances.id, instance.id));
        })
        .catch((error) => console.error('[worker] gravação de logs', error));
      return flushing;
    };
    const timer = setInterval(() => void flush(), 250);

    const push = (line: LogLine) => {
      const next = accept(line.ts);
      if (!next) return;
      const now = Date.now();
      if (now - windowStart >= 1000) {
        if (dropped > 0) {
          pending.push({
            ...base,
            stream: 'system',
            message: `[${dropped} linhas descartadas pelo limite de ${LIMITS.logs.maxLinesPerSecond} linhas por segundo]`,
          });
          dropped = 0;
        }
        windowStart = now;
        inWindow = 0;
      }
      cursor = next;
      inWindow += 1;
      if (inWindow > LIMITS.logs.maxLinesPerSecond) {
        dropped += 1;
        return;
      }
      pending.push({
        ...base,
        stream: line.stream,
        message: line.line,
        ts: new Date(line.ts),
        truncated: line.truncated,
        sourceCursor: next,
      });
      if (pending.length >= LIMITS.logs.streamBatch) void flush();
    };

    try {
      for await (const line of ctx.runner.logs(instance.name, since, abort.signal)) push(line);
    } catch {
      // The stream ends with the container or the connection; the next pass resumes from the cursor.
    } finally {
      clearInterval(timer);
      await flush();
    }
  }

  return {
    async tick() {
      for (const row of await liveWithContext(ctx)) {
        if (following.has(row.instance.id)) continue;
        const abort = new AbortController();
        following.set(row.instance.id, abort);
        void follow(row, abort).finally(() => {
          // A short pause avoids hammering a stopped container whose row is still live.
          setTimeout(() => following.delete(row.instance.id), 1500).unref();
        });
      }
    },
    stop() {
      for (const abort of following.values()) abort.abort();
    },
  };
}

export function createMetricsCollector(ctx: WorkerContext) {
  const previous = new Map<string, { cpuTotalNs: number; at: number }>();
  const disk = new Map<string, { at: number; writable: number | null; volume: number | null }>();
  const quotas = new Map<string, number>();

  async function cpuQuota(revisionId: string) {
    const cached = quotas.get(revisionId);
    if (cached) return cached;
    const settings = parseSettings((await getRevision(ctx.db, revisionId)).settings);
    quotas.set(revisionId, settings.cpuMillis / 1000);
    return settings.cpuMillis / 1000;
  }

  return {
    async tick() {
      const http = await ctx.runner.drainHttpStats().catch(() => ({}) as Record<string, never>);
      const rows: (typeof metricSamples.$inferInsert)[] = [];
      await Promise.all(
        (await liveWithContext(ctx)).map(async ({ instance, environment, deployment }) => {
          const now = Date.now();
          const lastDisk = disk.get(instance.id);
          const wantDisk = !lastDisk || now - lastDisk.at >= LIMITS.metrics.diskIntervalMs;
          // A failed reading leaves a gap: no value is ever invented.
          const stats = await ctx.runner.stats(instance.name, wantDisk).catch(() => null);
          if (!stats || stats.memoryLimitBytes === 0) return;
          if (wantDisk) {
            disk.set(instance.id, { at: now, writable: stats.writableBytes, volume: stats.volumeBytes });
          }
          const before = previous.get(instance.id);
          previous.set(instance.id, { cpuTotalNs: stats.cpuTotalNs, at: now });
          let cpuCores: number | null = null;
          // A counter that went backwards means the container restarted.
          if (before && stats.cpuTotalNs >= before.cpuTotalNs && now > before.at) {
            cpuCores = (stats.cpuTotalNs - before.cpuTotalNs) / ((now - before.at) * 1e6);
          }
          const quota = await cpuQuota(deployment.configRevisionId);
          rows.push({
            environmentId: environment.id,
            instanceId: instance.id,
            ts: new Date(now),
            cpuCores,
            cpuPercent: cpuCores === null ? null : (cpuCores / quota) * 100,
            memoryBytes: stats.memoryBytes,
            memoryPeakBytes: stats.memoryBytes,
            memoryLimitBytes: stats.memoryLimitBytes,
            writableBytes: disk.get(instance.id)?.writable ?? null,
            volumeBytes: disk.get(instance.id)?.volume ?? null,
          });
        }),
      );
      const routed = new Map(
        (
          await ctx.db
            .select({ id: environments.id, type: schema.applications.type })
            .from(environments)
            .innerJoin(schema.applications, eq(schema.applications.id, environments.applicationId))
            .where(isNull(environments.deletedAt))
        ).map((row) => [row.id, row.type !== 'bot']),
      );
      for (const row of rows) {
        if (!routed.get(row.environmentId)) continue;
        const traffic = http[row.environmentId];
        delete http[row.environmentId];
        row.httpRequests = traffic?.requests ?? 0;
        row.httpErrors = traffic?.errors ?? 0;
        row.httpLatencyMs = traffic?.requests ? traffic.durationMsTotal / traffic.requests : null;
      }
      // Requests can still arrive while nothing is running (stopped page, restart).
      for (const [environmentId, traffic] of Object.entries(http)) {
        if (!routed.has(environmentId)) continue;
        rows.push({
          environmentId,
          ts: new Date(),
          httpRequests: traffic.requests,
          httpErrors: traffic.errors,
          httpLatencyMs: traffic.requests ? traffic.durationMsTotal / traffic.requests : null,
        });
      }
      if (rows.length > 0) await ctx.db.insert(metricSamples).values(rows);
    },
  };
}

export async function heartbeat(ctx: WorkerContext): Promise<void> {
  const health = await ctx.runner.health().catch(() => null);
  if (!health) {
    await ctx.db.insert(runners).values({ id: 'local', url: ctx.config.runnerUrl }).onConflictDoNothing();
    return;
  }
  const values = { url: ctx.config.runnerUrl, info: { ...health }, lastHeartbeatAt: new Date() };
  await ctx.db
    .insert(runners)
    .values({ id: 'local', ...values })
    .onConflictDoUpdate({ target: runners.id, set: values });
}
