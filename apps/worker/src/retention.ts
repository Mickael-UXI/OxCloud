import { LIMITS } from '@oxcloud/config';
import { effectivePlan } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { WorkerContext } from './context.ts';

const {
  environments,
  subscriptions,
  logEntries,
  logRetention,
  metricSamples,
  releases,
  artifacts,
  deployments,
  instances,
  configRevisions,
  variableVersions,
} = schema;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

async function environmentsWithPlan(ctx: WorkerContext) {
  const rows = await ctx.db
    .select({ environment: environments, subscription: subscriptions })
    .from(environments)
    .leftJoin(subscriptions, eq(subscriptions.workspaceId, environments.workspaceId));
  return rows.map((row) => ({
    environment: row.environment,
    plan: effectivePlan(row.subscription ?? undefined),
  }));
}

export async function sweepLogs(ctx: WorkerContext): Promise<void> {
  for (const { environment, plan } of await environmentsWithPlan(ctx)) {
    const removed = await ctx.db
      .delete(logEntries)
      .where(
        and(
          eq(logEntries.environmentId, environment.id),
          lt(logEntries.ts, hoursAgo(plan.logRetentionHours)),
        ),
      )
      .returning({ id: logEntries.id });
    if (removed.length === 0) continue;
    const purgedUpToId = removed.reduce((max, row) => Math.max(max, row.id), 0);
    // Readers use this mark to say that older history is gone instead of showing a silent hole.
    await ctx.db
      .insert(logRetention)
      .values({ environmentId: environment.id, purgedUpToId })
      .onConflictDoUpdate({
        target: logRetention.environmentId,
        set: { purgedUpToId: sql`greatest(${logRetention.purgedUpToId}, ${purgedUpToId})` },
      });
  }
}

export async function sweepMetrics(ctx: WorkerContext): Promise<void> {
  const bucket = LIMITS.metrics.rollupSeconds;
  const cutoff = hoursAgo(LIMITS.metrics.rawRetentionHours).toISOString();
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into metric_samples (environment_id, ts, resolution, cpu_cores, cpu_percent, memory_bytes,
        memory_peak_bytes, memory_limit_bytes, writable_bytes, volume_bytes, http_requests, http_errors, http_latency_ms)
      select environment_id, to_timestamp(floor(extract(epoch from ts) / ${bucket}) * ${bucket}), ${bucket},
        avg(cpu_cores), avg(cpu_percent), avg(memory_bytes)::bigint, max(memory_peak_bytes),
        max(memory_limit_bytes), max(writable_bytes), max(volume_bytes), sum(http_requests)::int,
        sum(http_errors)::int, sum(http_latency_ms * http_requests) / nullif(sum(http_requests), 0)
      from metric_samples where resolution = 0 and ts < ${cutoff}::timestamptz
      group by 1, 2`);
    await tx
      .delete(metricSamples)
      .where(and(eq(metricSamples.resolution, 0), lt(metricSamples.ts, new Date(cutoff))));
  });
  for (const { environment, plan } of await environmentsWithPlan(ctx)) {
    await ctx.db
      .delete(metricSamples)
      .where(
        and(
          eq(metricSamples.environmentId, environment.id),
          lt(metricSamples.ts, hoursAgo(plan.metricRetentionHours)),
        ),
      );
  }
}

/** Keeps the active image and the previous healthy ones; everything else is removed. */
export async function sweepImages(ctx: WorkerContext): Promise<void> {
  const protectedImages = new Set<string>();
  const present = await ctx.db.select().from(artifacts).where(isNull(artifacts.removedAt));
  const protectedArtifacts = new Set<string>();

  for (const environment of await ctx.db.select().from(environments).where(isNull(environments.deletedAt))) {
    const history = await ctx.db
      .select()
      .from(releases)
      .where(eq(releases.environmentId, environment.id))
      .orderBy(desc(releases.createdAt));
    const kept = new Set<string>();
    const active = history.find((release) => release.id === environment.activeReleaseId);
    if (active) kept.add(active.artifactId);
    for (const release of history) {
      if (kept.size > LIMITS.retention.previousReleases) break;
      kept.add(release.artifactId);
    }
    for (const id of kept) protectedArtifacts.add(id);
  }
  const busy = await ctx.db
    .select({ artifactId: deployments.artifactId })
    .from(deployments)
    .where(sql`${deployments.status} not in ('succeeded','failed','canceled','superseded')`);
  for (const row of busy) if (row.artifactId) protectedArtifacts.add(row.artifactId);

  // Identical builds share an image identifier, so protection is by image.
  for (const artifact of present) {
    if (protectedArtifacts.has(artifact.id)) protectedImages.add(artifact.imageId);
  }
  for (const artifact of present) {
    if (protectedImages.has(artifact.imageId)) continue;
    if (artifact.createdAt > hoursAgo(1)) continue;
    const removed = await ctx.runner.removeImage(artifact.imageId).then(
      () => true,
      () => false,
    );
    if (removed) {
      await ctx.db
        .update(artifacts)
        .set({
          removedAt: new Date(),
          removedReason: `retenção: são mantidas a versão ativa e as ${LIMITS.retention.previousReleases} anteriores`,
        })
        .where(eq(artifacts.id, artifact.id));
    }
  }
}

/** Erases revoked secret material once no running instance still depends on it. */
export async function sweepSecrets(ctx: WorkerContext): Promise<void> {
  const inUse = await ctx.db
    .select({ variables: configRevisions.variables })
    .from(instances)
    .innerJoin(deployments, eq(deployments.id, instances.deploymentId))
    .innerJoin(configRevisions, eq(configRevisions.id, deployments.configRevisionId))
    .where(isNull(instances.removedAt));
  const referenced = new Set(inUse.flatMap((row) => row.variables.map((ref) => ref.versionId)));
  const revoked = await ctx.db
    .select({ id: variableVersions.id })
    .from(variableVersions)
    .where(and(isNotNull(variableVersions.revokedAt), isNotNull(variableVersions.ciphertext)));
  const erase = revoked.map((row) => row.id).filter((id) => !referenced.has(id));
  if (erase.length > 0) {
    await ctx.db
      .update(variableVersions)
      .set({ ciphertext: null })
      .where(inArray(variableVersions.id, erase));
  }
}

export async function sweepRecords(ctx: WorkerContext): Promise<void> {
  await ctx.db.delete(schema.idempotencyRecords).where(lt(schema.idempotencyRecords.createdAt, hoursAgo(24)));
  await ctx.db.delete(schema.devEmails).where(lt(schema.devEmails.createdAt, hoursAgo(24 * 7)));
  await ctx.db
    .delete(schema.terminalSessions)
    .where(lt(schema.terminalSessions.createdAt, hoursAgo(24 * 30)));
  await ctx.db
    .delete(schema.auditEvents)
    .where(lt(schema.auditEvents.createdAt, hoursAgo(24 * LIMITS.retention.auditDays)));
  await ctx.db.delete(schema.outboxEvents).where(lt(schema.outboxEvents.publishedAt, hoursAgo(24)));
}

export async function sweep(ctx: WorkerContext): Promise<void> {
  for (const step of [sweepLogs, sweepMetrics, sweepImages, sweepSecrets, sweepRecords]) {
    await step(ctx).catch((error) => console.error(`[worker] ${step.name}`, error));
  }
}
