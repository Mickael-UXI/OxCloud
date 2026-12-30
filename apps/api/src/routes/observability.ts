import { METRIC_RANGES, type MetricRange } from '@oxcloud/contracts';
import { schema } from '@oxcloud/db';
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authorize, environmentAccess } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { decodeCursor, encodeCursor, idParam, page, pageQuery } from '../http.ts';

const {
  metricSamples,
  deployments,
  incidents,
  instances,
  runners,
  configRevisions,
  restartAttempts,
  auditEvents,
  user,
} = schema;

/** Window and bucket width of each selectable range, in seconds. */
export const RANGES: Record<MetricRange, { span: number; bucket: number }> = {
  '15m': { span: 15 * 60, bucket: 10 },
  '1h': { span: 60 * 60, bucket: 30 },
  '24h': { span: 24 * 3600, bucket: 600 },
  '7d': { span: 7 * 24 * 3600, bucket: 3600 },
};
const HEARTBEAT_STALE_MS = 45_000;

interface Bucket {
  bucket: number;
  cpu_percent: number | null;
  cpu_cores: number | null;
  memory_bytes: number | null;
  memory_limit_bytes: number | null;
  writable_bytes: number | null;
  volume_bytes: number | null;
  http_requests: number | null;
  http_errors: number | null;
  http_latency_ms: number | null;
}

const number = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export function observabilityRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/v1/environments/:id/metrics',
      {
        schema: {
          summary: 'Métricas do ambiente',
          params: idParam,
          querystring: z.object({ range: z.enum(METRIC_RANGES).default('1h') }),
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment, app: application } = await environmentAccess(check, request.params.id);
        const { span, bucket } = RANGES[request.query.range];
        const end = Math.floor(Date.now() / 1000 / bucket) * bucket;
        const start = end - span;
        const rows = (await ctx.db.execute(sql`
          select (floor(extract(epoch from ts) / ${bucket}) * ${bucket})::bigint as bucket,
            avg(cpu_percent) as cpu_percent, avg(cpu_cores) as cpu_cores,
            max(memory_bytes) as memory_bytes, max(memory_limit_bytes) as memory_limit_bytes,
            max(writable_bytes) as writable_bytes, max(volume_bytes) as volume_bytes,
            sum(http_requests) as http_requests, sum(http_errors) as http_errors,
            sum(http_latency_ms * http_requests) / nullif(sum(http_requests), 0) as http_latency_ms
          from ${metricSamples}
          where environment_id = ${environment.id} and ts >= to_timestamp(${start})
          group by 1 order by 1
        `)) as unknown as Bucket[];
        const byBucket = new Map(rows.map((row) => [Number(row.bucket), row]));
        // Missing buckets stay explicit, so charts draw a gap instead of joining points.
        const points = Array.from({ length: span / bucket + 1 }, (_, index) => {
          const at = start + index * bucket;
          const row = byBucket.get(at);
          return {
            t: new Date(at * 1000).toISOString(),
            cpuPercent: number(row?.cpu_percent),
            cpuCores: number(row?.cpu_cores),
            memoryBytes: number(row?.memory_bytes),
            memoryLimitBytes: number(row?.memory_limit_bytes),
            writableBytes: number(row?.writable_bytes),
            volumeBytes: number(row?.volume_bytes),
            httpRequests: number(row?.http_requests),
            httpErrors: number(row?.http_errors),
            httpLatencyMs: number(row?.http_latency_ms),
          };
        });

        const since = new Date(start * 1000);
        const published = await ctx.db
          .select()
          .from(deployments)
          .where(and(eq(deployments.environmentId, environment.id), gte(deployments.finishedAt, since)))
          .orderBy(asc(deployments.finishedAt));
        const failures = await ctx.db
          .select()
          .from(incidents)
          .where(and(eq(incidents.environmentId, environment.id), gte(incidents.openedAt, since)))
          .orderBy(asc(incidents.openedAt));
        const [runner] = await ctx.db.select().from(runners).where(eq(runners.id, 'local'));
        const [instance] = await ctx.db
          .select()
          .from(instances)
          .where(and(eq(instances.environmentId, environment.id), isNull(instances.removedAt)))
          .orderBy(desc(instances.createdAt))
          .limit(1);
        return {
          range: request.query.range,
          bucketSeconds: bucket,
          points,
          http: application.type !== 'bot',
          collectorOnline: Boolean(
            runner?.lastHeartbeatAt && Date.now() - runner.lastHeartbeatAt.getTime() < HEARTBEAT_STALE_MS,
          ),
          current: instance
            ? {
                state: instance.state,
                startedAt: instance.startedAt,
                restartCount: instance.restartCount,
                lastHealthAt: instance.lastHealthAt,
                lastHealthOk: instance.lastHealthOk,
              }
            : null,
          markers: [
            ...published.map((row) => ({
              at: row.finishedAt!,
              kind: 'deployment' as const,
              label: `#${row.number}`,
              status: row.status,
              id: row.id,
            })),
            ...failures.map((row) => ({
              at: row.openedAt,
              kind: 'incident' as const,
              label: row.kind,
              status: row.resolvedAt ? 'resolved' : 'open',
              id: row.id,
            })),
          ],
        };
      },
    );

    app.get(
      '/v1/environments/:id/incidents',
      { schema: { summary: 'Incidentes', params: idParam, querystring: pageQuery } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment } = await environmentAccess(check, request.params.id);
        const { cursor, limit } = request.query;
        const after = decodeCursor(cursor);
        const rows = await ctx.db
          .select()
          .from(incidents)
          .where(
            and(
              eq(incidents.environmentId, environment.id),
              after
                ? or(
                    lt(incidents.openedAt, after.at),
                    and(eq(incidents.openedAt, after.at), lt(incidents.id, after.id)),
                  )
                : undefined,
            ),
          )
          .orderBy(desc(incidents.openedAt), desc(incidents.id))
          .limit(limit + 1);
        return page(rows, limit, (row) => encodeCursor(row.openedAt, row.id));
      },
    );

    /** Deployments, configuration changes, failures, restarts and actions, in one line of time. */
    app.get(
      '/v1/environments/:id/timeline',
      { schema: { summary: 'Linha do tempo', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment } = await environmentAccess(check, request.params.id);
        const limit = 50;
        const [published, revisions, failures, restarts, actions] = await Promise.all([
          ctx.db
            .select({ deployment: deployments, actorName: user.name })
            .from(deployments)
            .leftJoin(user, eq(user.id, deployments.actorId))
            .where(eq(deployments.environmentId, environment.id))
            .orderBy(desc(deployments.queuedAt))
            .limit(limit),
          ctx.db
            .select({ revision: configRevisions, actorName: user.name })
            .from(configRevisions)
            .leftJoin(user, eq(user.id, configRevisions.createdBy))
            .where(eq(configRevisions.environmentId, environment.id))
            .orderBy(desc(configRevisions.createdAt))
            .limit(limit),
          ctx.db
            .select()
            .from(incidents)
            .where(eq(incidents.environmentId, environment.id))
            .orderBy(desc(incidents.openedAt))
            .limit(limit),
          ctx.db
            .select()
            .from(restartAttempts)
            .where(eq(restartAttempts.environmentId, environment.id))
            .orderBy(desc(restartAttempts.scheduledAt))
            .limit(limit),
          ctx.db
            .select({ event: auditEvents, actorName: user.name })
            .from(auditEvents)
            .leftJoin(user, eq(user.id, auditEvents.actorId))
            .where(
              and(
                eq(auditEvents.targetId, environment.id),
                inArray(auditEvents.action, ['environment.stop', 'environment.start', 'environment.restart']),
              ),
            )
            .orderBy(desc(auditEvents.createdAt))
            .limit(limit),
        ]);
        const events = [
          ...published.map(({ deployment, actorName }) => ({
            at: deployment.queuedAt,
            type: 'deployment' as const,
            id: deployment.id,
            number: deployment.number,
            status: deployment.status,
            trigger: deployment.trigger,
            actorName,
            message: deployment.errorMessage,
          })),
          ...revisions
            .filter(({ revision }) => revision.changedKeys.length > 0)
            .map(({ revision, actorName }) => ({
              at: revision.createdAt,
              type: 'config' as const,
              id: revision.id,
              number: revision.number,
              changedKeys: revision.changedKeys,
              actorName,
            })),
          ...failures.map((incident) => ({
            at: incident.openedAt,
            type: 'incident' as const,
            id: incident.id,
            kind: incident.kind,
            message: incident.message,
            deploymentId: incident.deploymentId,
            instanceId: incident.instanceId,
            resolvedAt: incident.resolvedAt,
            recommendation: incident.recommendation,
            evidence: incident.evidence,
          })),
          ...restarts.map((attempt) => ({
            at: attempt.scheduledAt,
            type: 'restart' as const,
            id: attempt.id,
            attempt: attempt.attempt,
            delayMs: attempt.delayMs,
            outcome: attempt.outcome,
            executedAt: attempt.executedAt,
          })),
          ...actions.map(({ event, actorName }) => ({
            at: event.createdAt,
            type: 'action' as const,
            id: event.id,
            action: event.action.replace('environment.', ''),
            actorName,
          })),
        ].sort((a, b) => b.at.getTime() - a.at.getTime());
        return { events: events.slice(0, limit * 2) };
      },
    );
  };
}
