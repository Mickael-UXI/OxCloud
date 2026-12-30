import { createDeploymentSchema, environmentActionSchema, rollbackSchema } from '@oxcloud/contracts';
import {
  audit,
  cancelDeployment,
  createRevision,
  DomainError,
  diffRevisions,
  getRevision,
  invalid,
  lockEnvironment,
  notFound,
  parseSettings,
  previewRollback,
  requestDeployment,
  requestEnvironmentAction,
  requestRollback,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, asc, avg, desc, eq, gt, gte, lt, max } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authorize, deploymentAccess, environmentAccess } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { pendingChanges, releaseSummary } from '../environment-view.ts';
import { decodeCursor, encodeCursor, idempotent, idParam, page, pageQuery } from '../http.ts';
import { pinSource } from '../sources.ts';

const { deployments, deploymentSteps, releases, artifacts, metricSamples, user } = schema;
const stepOrder = ['fetch', 'build', 'start', 'check', 'promote'];

/** What a version used while it was the one serving: from its promotion to the next one. */
async function usageWhileLive(ctx: ApiContext, deployment: typeof deployments.$inferSelect) {
  if (deployment.status !== 'succeeded' || !deployment.finishedAt) return null;
  const [next] = await ctx.db
    .select({ finishedAt: deployments.finishedAt })
    .from(deployments)
    .where(
      and(
        eq(deployments.environmentId, deployment.environmentId),
        eq(deployments.status, 'succeeded'),
        gt(deployments.finishedAt, deployment.finishedAt),
      ),
    )
    .orderBy(asc(deployments.finishedAt))
    .limit(1);
  const window = [
    eq(metricSamples.environmentId, deployment.environmentId),
    gte(metricSamples.ts, deployment.finishedAt),
  ];
  if (next?.finishedAt) window.push(lt(metricSamples.ts, next.finishedAt));
  const [used] = await ctx.db
    .select({ cpu: avg(metricSamples.cpuPercent), memory: max(metricSamples.memoryPeakBytes) })
    .from(metricSamples)
    .where(and(...window));
  if (!used || (used.cpu === null && used.memory === null)) return null;
  return {
    cpuPercentAvg: used.cpu === null ? null : Number(used.cpu),
    memoryPeakBytes: used.memory === null ? null : Number(used.memory),
  };
}

export function deploymentRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.post(
      '/v1/environments/:id/deployments',
      { schema: { summary: 'Publicar', params: idParam, body: createDeploymentSchema } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.deploy');
        const { environment, app: application, project } = await environmentAccess(check, request.params.id);
        return idempotent(ctx, request, reply, check.user.id, async () => {
          const source = await pinSource(ctx, project.workspaceId, application.source, {
            variant: request.body.variant,
            branch: environment.branch,
          });
          const deployment = await ctx.db.transaction(async (tx) => {
            const created = await requestDeployment(tx, {
              environmentId: environment.id,
              actorId: check.user.id,
              trigger: 'manual',
              source,
            });
            await audit(tx, {
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              action: 'deployment.create',
              targetType: 'deployment',
              targetId: created.id,
              requestId: request.id,
            });
            return created;
          });
          return { status: 202, body: { id: deployment.id, number: deployment.number } };
        });
      },
    );

    app.get(
      '/v1/environments/:id/deployments',
      { schema: { summary: 'Histórico de publicações', params: idParam, querystring: pageQuery } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment } = await environmentAccess(check, request.params.id);
        const { cursor, limit } = request.query;
        const after = decodeCursor(cursor);
        const rows = await ctx.db
          .select({ deployment: deployments, actorName: user.name })
          .from(deployments)
          .leftJoin(user, eq(user.id, deployments.actorId))
          .where(
            and(
              eq(deployments.environmentId, environment.id),
              after ? lt(deployments.number, Number(after.id)) : undefined,
            ),
          )
          .orderBy(desc(deployments.number))
          .limit(limit + 1);
        const result = page(rows, limit, (row) =>
          encodeCursor(row.deployment.queuedAt, row.deployment.number),
        );
        return {
          items: result.items.map((row) => ({ ...row.deployment, actorName: row.actorName })),
          nextCursor: result.nextCursor,
        };
      },
    );

    app.get(
      '/v1/deployments/:id',
      { schema: { summary: 'Publicação', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const {
          deployment,
          environment,
          app: application,
          actor,
        } = await deploymentAccess(check, request.params.id);
        const steps = await ctx.db
          .select()
          .from(deploymentSteps)
          .where(eq(deploymentSteps.deploymentId, deployment.id));
        const [artifact] = deployment.artifactId
          ? await ctx.db.select().from(artifacts).where(eq(artifacts.id, deployment.artifactId))
          : [];
        const revision = await getRevision(ctx.db, deployment.configRevisionId);
        const previous = await releaseSummary(ctx, deployment.previousReleaseId);
        const previousRevision = deployment.previousReleaseId
          ? await getRevision(
              ctx.db,
              (await ctx.db.select().from(releases).where(eq(releases.id, deployment.previousReleaseId)))[0]!
                .configRevisionId,
            )
          : null;
        const [actorRow] = deployment.actorId
          ? await ctx.db.select({ name: user.name }).from(user).where(eq(user.id, deployment.actorId))
          : [];
        const [release] = await ctx.db
          .select()
          .from(releases)
          .where(eq(releases.deploymentId, deployment.id));
        const running = !['succeeded', 'failed', 'canceled', 'superseded'].includes(deployment.status);
        return {
          ...deployment,
          actorName: actorRow?.name ?? null,
          steps: steps
            .sort((a, b) => stepOrder.indexOf(a.name) - stepOrder.indexOf(b.name))
            .map((step) => ({
              name: step.name,
              status: step.status,
              reason: step.reason,
              startedAt: step.startedAt,
              finishedAt: step.finishedAt,
              durationMs:
                step.startedAt && step.finishedAt
                  ? step.finishedAt.getTime() - step.startedAt.getTime()
                  : null,
            })),
          artifact: artifact
            ? {
                imageId: artifact.imageId,
                sizeBytes: artifact.sizeBytes,
                removedAt: artifact.removedAt,
                removedReason: artifact.removedReason,
              }
            : null,
          configNumber: revision.number,
          changes: diffRevisions(previousRevision, revision),
          previous,
          releaseId: release?.id ?? null,
          isActive: release ? release.id === environment.activeReleaseId : false,
          environment: {
            id: environment.id,
            name: environment.name,
            activeReleaseId: environment.activeReleaseId,
          },
          app: { id: application.id, name: application.name, type: application.type },
          canCancel:
            running &&
            deployment.status !== 'promoting' &&
            !deployment.cancelRequestedAt &&
            actor.role !== 'viewer',
          canRetry:
            ['failed', 'canceled', 'superseded'].includes(deployment.status) && actor.role !== 'viewer',
        };
      },
    );

    app.post(
      '/v1/deployments/:id/cancel',
      { schema: { summary: 'Cancelar publicação', params: idParam } },
      async (request, reply) => {
        const read = await authorize(ctx, request, 'app.read');
        const { deployment } = await deploymentAccess(read, request.params.id);
        const check = await authorize(ctx, request, 'app.deploy');
        const { project } = await environmentAccess(check, deployment.environmentId);
        await ctx.db.transaction(async (tx) => {
          await cancelDeployment(tx, deployment.id);
          await audit(tx, {
            workspaceId: project.workspaceId,
            actorId: check.user.id,
            action: 'deployment.cancel',
            targetType: 'deployment',
            targetId: deployment.id,
            requestId: request.id,
          });
        });
        return reply.status(202).send({ id: deployment.id });
      },
    );

    app.post(
      '/v1/deployments/:id/retry',
      { schema: { summary: 'Tentar novamente', params: idParam } },
      async (request, reply) => {
        const read = await authorize(ctx, request, 'app.read');
        const { deployment } = await deploymentAccess(read, request.params.id);
        const check = await authorize(ctx, request, 'app.deploy');
        const { project } = await environmentAccess(check, deployment.environmentId);
        return idempotent(ctx, request, reply, check.user.id, async () => {
          if (!['failed', 'canceled', 'superseded'].includes(deployment.status)) {
            throw new DomainError(
              'NOT_RETRYABLE',
              'Só publicações que não terminaram bem podem ser repetidas.',
            );
          }
          const created = await ctx.db.transaction(async (tx) => {
            const row = await requestDeployment(tx, {
              environmentId: deployment.environmentId,
              actorId: check.user.id,
              trigger: 'retry',
              source: deployment.source,
            });
            await audit(tx, {
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              action: 'deployment.retry',
              targetType: 'deployment',
              targetId: row.id,
              requestId: request.id,
              metadata: { of: deployment.id },
            });
            return row;
          });
          return { status: 202, body: { id: created.id, number: created.number } };
        });
      },
    );

    app.get(
      '/v1/environments/:id/releases',
      { schema: { summary: 'Versões publicadas', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment } = await environmentAccess(check, request.params.id);
        const rows = await ctx.db
          .select({ release: releases, deployment: deployments, artifact: artifacts, actorName: user.name })
          .from(releases)
          .innerJoin(deployments, eq(deployments.id, releases.deploymentId))
          .innerJoin(artifacts, eq(artifacts.id, releases.artifactId))
          .leftJoin(user, eq(user.id, deployments.actorId))
          .where(eq(releases.environmentId, environment.id))
          .orderBy(desc(releases.createdAt))
          .limit(50);
        return {
          items: rows.map((row) => ({
            id: row.release.id,
            deploymentId: row.deployment.id,
            number: row.deployment.number,
            trigger: row.deployment.trigger,
            source: row.deployment.source,
            actorName: row.actorName,
            createdAt: row.release.createdAt,
            active: row.release.id === environment.activeReleaseId,
            imageId: row.artifact.imageId,
            imageRemovedReason: row.artifact.removedReason,
          })),
        };
      },
    );

    app.get(
      '/v1/environments/:id/rollbacks/preview',
      { schema: { summary: 'Prévia de reversão', params: idParam, querystring: rollbackSchema } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment } = await environmentAccess(check, request.params.id);
        return previewRollback(ctx.db, environment, request.query.releaseId);
      },
    );

    app.post(
      '/v1/environments/:id/rollbacks',
      { schema: { summary: 'Reverter', params: idParam, body: rollbackSchema } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.control');
        const { environment, project } = await environmentAccess(check, request.params.id);
        return idempotent(ctx, request, reply, check.user.id, async () => {
          const created = await ctx.db.transaction(async (tx) => {
            const row = await requestRollback(tx, {
              environmentId: environment.id,
              releaseId: request.body.releaseId,
              actorId: check.user.id,
            });
            await audit(tx, {
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              action: 'deployment.rollback',
              targetType: 'deployment',
              targetId: row.id,
              requestId: request.id,
              metadata: { releaseId: request.body.releaseId },
            });
            return row;
          });
          return { status: 202, body: { id: created.id, number: created.number } };
        });
      },
    );

    app.post(
      '/v1/environments/:id/actions',
      { schema: { summary: 'Iniciar, parar ou reiniciar', params: idParam, body: environmentActionSchema } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.control');
        const { environment, project } = await environmentAccess(check, request.params.id);
        return idempotent(ctx, request, reply, check.user.id, async () => {
          const result = await ctx.db.transaction(async (tx) => {
            const outcome = await requestEnvironmentAction(tx, environment.id, request.body.action);
            await audit(tx, {
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              action: `environment.${request.body.action}`,
              targetType: 'environment',
              targetId: environment.id,
              requestId: request.id,
            });
            return outcome;
          });
          return { status: 202, body: { id: environment.id, revision: result.revision } };
        });
      },
    );

    app.post(
      '/v1/environments/:id/apply',
      { schema: { summary: 'Aplicar alterações pendentes', params: idParam } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.deploy');
        const { environment, app: application, project } = await environmentAccess(check, request.params.id);
        return idempotent(ctx, request, reply, check.user.id, async () => {
          const pending = await pendingChanges(ctx, environment);
          if (!pending) throw invalid('Não há alterações pendentes.');
          const [active] = await ctx.db
            .select({ release: releases, deployment: deployments })
            .from(releases)
            .innerJoin(deployments, eq(deployments.id, releases.deploymentId))
            .where(eq(releases.id, environment.activeReleaseId!));
          const created = await ctx.db.transaction(async (tx) => {
            const locked = await lockEnvironment(tx, environment.id);
            const revision = await getRevision(tx, locked.currentConfigRevisionId!);
            // Snapshot current variables together with the current settings.
            const snapshot = await createRevision(tx, environment.id, {
              settings: parseSettings(revision.settings),
              changedKeys: pending.settings.map((change) => change.field),
              createdBy: check.user.id,
            });
            const row = await requestDeployment(tx, {
              environmentId: environment.id,
              actorId: check.user.id,
              trigger: 'config',
              source: pending.requiresBuild
                ? { ...active!.deployment.source, rootDir: application.source.rootDir }
                : active!.deployment.source,
              configRevisionId: snapshot.id,
              artifactId: pending.requiresBuild ? undefined : active!.release.artifactId,
            });
            await audit(tx, {
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              action: 'environment.apply',
              targetType: 'deployment',
              targetId: row.id,
              requestId: request.id,
            });
            return row;
          });
          return {
            status: 202,
            body: { id: created.id, number: created.number, requiresBuild: pending.requiresBuild },
          };
        });
      },
    );

    app.get(
      '/v1/environments/:id/compare',
      {
        schema: {
          summary: 'Comparar duas publicações',
          params: idParam,
          querystring: z.object({ from: z.uuid(), to: z.uuid() }),
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment } = await environmentAccess(check, request.params.id);
        const sides = await Promise.all(
          [request.query.from, request.query.to].map(async (id) => {
            const [row] = await ctx.db
              .select()
              .from(deployments)
              .where(and(eq(deployments.id, id), eq(deployments.environmentId, environment.id)));
            if (!row) throw notFound('Publicação');
            const [artifact] = row.artifactId
              ? await ctx.db.select().from(artifacts).where(eq(artifacts.id, row.artifactId))
              : [];
            const steps = await ctx.db
              .select()
              .from(deploymentSteps)
              .where(eq(deploymentSteps.deploymentId, id))
              .orderBy(asc(deploymentSteps.startedAt));
            const build = steps.find((step) => step.name === 'build');
            return {
              deployment: row,
              buildMs:
                build?.startedAt && build.finishedAt
                  ? build.finishedAt.getTime() - build.startedAt.getTime()
                  : null,
              usage: await usageWhileLive(ctx, row),
              imageId: artifact?.imageId ?? null,
              revision: await getRevision(ctx.db, row.configRevisionId),
              durationMs:
                row.startedAt && row.finishedAt ? row.finishedAt.getTime() - row.startedAt.getTime() : null,
              failedStep: steps.find((step) => step.status === 'failed')?.name ?? null,
            };
          }),
        );
        const [from, to] = sides;
        const summary = (side: (typeof sides)[number]) => ({
          id: side.deployment.id,
          number: side.deployment.number,
          status: side.deployment.status,
          source: side.deployment.source,
          queuedAt: side.deployment.queuedAt,
          imageId: side.imageId,
          configNumber: side.revision.number,
          durationMs: side.durationMs,
          buildMs: side.buildMs,
          usage: side.usage,
          failedStep: side.failedStep,
        });
        return {
          from: summary(from!),
          to: summary(to!),
          sameImage: Boolean(from!.imageId && from!.imageId === to!.imageId),
          changes: diffRevisions(from!.revision, to!.revision),
        };
      },
    );
  };
}
