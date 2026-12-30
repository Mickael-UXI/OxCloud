import { LIMITS } from '@oxcloud/config';
import { audit, forbidden, requestEnvironmentAction } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, count, desc, eq, isNull, like, ne, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireUser } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { idParam } from '../http.ts';

const {
  runners,
  resourceReservations,
  outboxEvents,
  deployments,
  environments,
  applications,
  workspaces,
  memberships,
  incidents,
  auditEvents,
  user,
} = schema;
const HEARTBEAT_STALE_MS = 45_000;

export function operatorRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  /** Platform operation is separate from workspace roles. */
  async function requireOperator(request: FastifyRequest) {
    const user = await requireUser(ctx, request);
    if (!user.isOperator) throw forbidden('Área restrita à operação da plataforma.');
    return user;
  }

  /** Platform wording only: names, what broke and when, never logs or variables. */
  const openFailures = () =>
    ctx.db
      .select({
        id: incidents.id,
        workspace: workspaces.name,
        app: applications.name,
        environment: environments.name,
        kind: incidents.kind,
        message: incidents.message,
        openedAt: incidents.openedAt,
      })
      .from(incidents)
      .innerJoin(environments, eq(environments.id, incidents.environmentId))
      .innerJoin(applications, eq(applications.id, environments.applicationId))
      .innerJoin(workspaces, eq(workspaces.id, environments.workspaceId))
      .where(isNull(incidents.resolvedAt))
      .orderBy(desc(incidents.openedAt))
      .limit(LIMITS.api.pageSize);

  async function operatorActions() {
    const rows = await ctx.db
      .select({ event: auditEvents, actor: user.name, workspace: workspaces.name })
      .from(auditEvents)
      .leftJoin(user, eq(user.id, auditEvents.actorId))
      .leftJoin(workspaces, eq(workspaces.id, auditEvents.workspaceId))
      .where(like(auditEvents.action, 'operator.%'))
      .orderBy(desc(auditEvents.createdAt))
      .limit(LIMITS.api.pageSize);
    return rows.map(({ event, actor, workspace }) => ({
      id: event.id,
      action: event.action,
      result: event.result,
      actor,
      workspace,
      createdAt: event.createdAt,
      reason: typeof event.metadata.reason === 'string' ? event.metadata.reason : null,
    }));
  }

  return async (app) => {
    app.get('/v1/operator/overview', { schema: { summary: 'Visão da operação' } }, async (request) => {
      await requireOperator(request);
      const [runnerRows, [reserved], [pending], deploymentCounts, [open]] = await Promise.all([
        ctx.db.select().from(runners),
        ctx.db
          .select({
            cpuMillis: sql<number>`coalesce(sum(${resourceReservations.cpuMillis}), 0)::int`,
            memoryMb: sql<number>`coalesce(sum(${resourceReservations.memoryMb}), 0)::int`,
          })
          .from(resourceReservations)
          .where(isNull(resourceReservations.releasedAt)),
        ctx.db.select({ total: count() }).from(outboxEvents).where(isNull(outboxEvents.publishedAt)),
        ctx.db
          .select({ status: deployments.status, total: count() })
          .from(deployments)
          .groupBy(deployments.status),
        ctx.db.select({ total: count() }).from(incidents).where(isNull(incidents.resolvedAt)),
      ]);
      return {
        runners: runnerRows.map((row) => ({
          id: row.id,
          online: Boolean(
            row.lastHeartbeatAt && Date.now() - row.lastHeartbeatAt.getTime() < HEARTBEAT_STALE_MS,
          ),
          lastHeartbeatAt: row.lastHeartbeatAt,
          info: row.info,
        })),
        capacity: {
          ...LIMITS.node,
          reservedCpuMillis: reserved!.cpuMillis,
          reservedMemoryMb: reserved!.memoryMb,
        },
        pendingJobs: pending!.total,
        deployments: deploymentCounts,
        openIncidents: open!.total,
        failures: await openFailures(),
        actions: await operatorActions(),
      };
    });

    app.get('/v1/operator/environments', { schema: { summary: 'Serviços em execução' } }, async (request) => {
      await requireOperator(request);
      const rows = await ctx.db
        .select({ environment: environments, app: applications, workspace: workspaces.name })
        .from(environments)
        .innerJoin(applications, eq(applications.id, environments.applicationId))
        .innerJoin(workspaces, eq(workspaces.id, environments.workspaceId))
        .where(and(isNull(environments.deletedAt), ne(environments.observedState, 'stopped')))
        .orderBy(desc(environments.createdAt))
        .limit(200);
      // Names and state only: operating the platform does not open tenants' logs or variables.
      return {
        items: rows.map(({ environment, app: application, workspace }) => ({
          id: environment.id,
          workspace,
          app: application.name,
          environment: environment.name,
          type: application.type,
          desiredState: environment.desiredState,
          observedState: environment.observedState,
        })),
      };
    });

    app.get('/v1/operator/workspaces', { schema: { summary: 'Workspaces' } }, async (request) => {
      await requireOperator(request);
      const rows = await ctx.db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          createdAt: workspaces.createdAt,
          members: count(),
        })
        .from(workspaces)
        .innerJoin(memberships, eq(memberships.workspaceId, workspaces.id))
        .groupBy(workspaces.id)
        .orderBy(desc(workspaces.createdAt))
        .limit(200);
      return { items: rows };
    });

    app.post(
      '/v1/operator/environments/:id/stop',
      {
        schema: {
          summary: 'Parar um serviço por decisão da operação',
          params: idParam,
          body: z.object({ reason: z.string().trim().min(5).max(200) }),
        },
      },
      async (request, reply) => {
        const user = await requireOperator(request);
        await ctx.db.transaction(async (tx) => {
          await requestEnvironmentAction(tx, request.params.id, 'stop');
          const [environment] = await tx
            .select()
            .from(environments)
            .where(eq(environments.id, request.params.id));
          await audit(tx, {
            workspaceId: environment!.workspaceId,
            actorId: user.id,
            action: 'operator.environment.stop',
            targetType: 'environment',
            targetId: request.params.id,
            requestId: request.id,
            metadata: { reason: request.body.reason },
          });
        });
        return reply.status(202).send({ id: request.params.id });
      },
    );
  };
}
