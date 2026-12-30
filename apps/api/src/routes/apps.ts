import {
  createAppSchema,
  createEnvironmentSchema,
  EXAMPLES,
  environmentPolicySchema,
  type ServiceSettings,
  serviceSettingsSchema,
  settingsProblems,
} from '@oxcloud/contracts';
import {
  audit,
  can,
  createApplication,
  createEnvironment,
  createRevision,
  DomainError,
  deleteApplication,
  forbidden,
  getRevision,
  invalid,
  lockEnvironment,
  parseSettings,
  requestDeployment,
} from '@oxcloud/core';
import { type SourceRef, schema } from '@oxcloud/db';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { appAccess, authorize, environmentAccess, projectAccess } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { environmentView, pendingChanges, publicUrls, releaseSummary } from '../environment-view.ts';
import { idempotent, idParam } from '../http.ts';
import { pinSource, usableInstallation } from '../sources.ts';

const { applications, environments, projects, deployments } = schema;

const createBody = createAppSchema.extend({ deploy: z.boolean().default(true) });

export function applicationRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  const portRange = { start: ctx.env.APPS_LOOPBACK_PORT_START, end: ctx.env.APPS_LOOPBACK_PORT_END };

  return async (app) => {
    app.get('/v1/catalog', { schema: { summary: 'Exemplos disponíveis' } }, async () => ({
      examples: EXAMPLES,
    }));

    app.get(
      '/v1/projects/:id/apps',
      { schema: { summary: 'Aplicações do projeto', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { project, actor } = await projectAccess(check, request.params.id);
        const rows = await ctx.db
          .select()
          .from(applications)
          .where(and(eq(applications.projectId, project.id), isNull(applications.deletedAt)))
          .orderBy(asc(applications.createdAt));
        const items = await Promise.all(
          rows.map(async (row) => {
            const envs = await ctx.db
              .select()
              .from(environments)
              .where(and(eq(environments.applicationId, row.id), isNull(environments.deletedAt)))
              .orderBy(asc(environments.createdAt));
            return {
              id: row.id,
              name: row.name,
              type: row.type,
              source: row.source,
              environments: await Promise.all(
                envs.map(async (environment) => {
                  const [latest] = await ctx.db
                    .select()
                    .from(deployments)
                    .where(eq(deployments.environmentId, environment.id))
                    .orderBy(desc(deployments.number))
                    .limit(1);
                  return {
                    id: environment.id,
                    name: environment.name,
                    desiredState: environment.desiredState,
                    observedState: environment.observedState,
                    urls: publicUrls(ctx, environment, row),
                    activeRelease: await releaseSummary(ctx, environment.activeReleaseId),
                    latestStatus: latest?.status ?? null,
                    changedAt: latest?.queuedAt ?? environment.createdAt,
                  };
                }),
              ),
            };
          }),
        );
        return {
          project: { id: project.id, name: project.name, workspaceId: project.workspaceId },
          items,
          canCreate: can(actor, 'app.create'),
        };
      },
    );

    app.post(
      '/v1/projects/:id/apps',
      { schema: { summary: 'Criar aplicação e publicar', params: idParam, body: createBody } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.create');
        const { project, actor } = await projectAccess(check, request.params.id);
        const input = request.body;
        if (input.variables.length > 0 && !can(actor, 'app.secrets')) {
          throw forbidden('Sua função não permite definir variáveis.');
        }
        return idempotent(ctx, request, reply, check.user.id, async () => {
          let source: SourceRef;
          if (input.source.kind === 'github') {
            await usableInstallation(ctx, project.workspaceId, input.source.installationId);
            const { autoDeploy: _auto, ...github } = input.source;
            source = github;
          } else {
            source = input.source;
          }
          const settings: ServiceSettings = {
            ...input.settings,
            rootDir: input.source.kind === 'github' ? input.source.rootDir : input.settings.rootDir,
          };
          const pinned = input.deploy ? await pinSource(ctx, project.workspaceId, source) : source;

          const result = await ctx.db.transaction(async (tx) => {
            const created = await createApplication(tx, {
              projectId: project.id,
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              name: input.name,
              type: input.type,
              source,
              settings,
              variables: input.variables,
              ring: ctx.ring,
              portRange,
              // A push would publish to production without anyone else confirming it.
              autoDeploy:
                input.source.kind === 'github' &&
                input.source.autoDeploy &&
                can(actor, 'app.deploy', { name: 'production', protected: false }),
            });
            await audit(tx, {
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              action: 'app.create',
              targetType: 'application',
              targetId: created.application.id,
              requestId: request.id,
            });
            // A service that does not fit the plan is still saved, ready to publish later.
            let deploymentId: string | null = null;
            let blocked: string | null = null;
            if (input.deploy && can(actor, 'app.deploy', created.environment)) {
              try {
                const deployment = await tx.transaction((inner) =>
                  requestDeployment(inner, {
                    environmentId: created.environment.id,
                    actorId: check.user.id,
                    trigger: 'manual',
                    source: pinned,
                  }),
                );
                deploymentId = deployment.id;
              } catch (error) {
                if (!(error instanceof DomainError)) throw error;
                blocked = error.message;
              }
            }
            return {
              id: created.application.id,
              environmentId: created.environment.id,
              deploymentId,
              blocked,
            };
          });
          return { status: result.deploymentId ? 202 : 201, body: result };
        });
      },
    );

    app.get('/v1/apps/:id', { schema: { summary: 'Aplicação', params: idParam } }, async (request) => {
      const check = await authorize(ctx, request, 'app.read');
      const { app: application, project, actor } = await appAccess(check, request.params.id);
      const envs = await ctx.db
        .select()
        .from(environments)
        .where(and(eq(environments.applicationId, application.id), isNull(environments.deletedAt)))
        .orderBy(asc(environments.createdAt));
      return {
        id: application.id,
        name: application.name,
        type: application.type,
        source: application.source,
        project: { id: project.id, name: project.name, workspaceId: project.workspaceId },
        environments: await Promise.all(
          envs.map((environment) => environmentView(ctx, environment, application, actor)),
        ),
        canCreateEnvironment: can(actor, 'app.configure'),
        canDelete: can(actor, 'app.delete'),
      };
    });

    app.delete(
      '/v1/apps/:id',
      {
        schema: {
          summary: 'Remover aplicação',
          params: idParam,
          body: z.object({ confirmName: z.string(), removeVolumes: z.boolean().default(false) }),
        },
      },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.delete');
        const { app: application, project } = await appAccess(check, request.params.id);
        if (request.body.confirmName !== application.name) {
          throw invalid('Digite o nome da aplicação para confirmar.', 'confirmName');
        }
        await ctx.db.transaction(async (tx) => {
          await deleteApplication(tx, application.id, { removeVolumes: request.body.removeVolumes });
          await audit(tx, {
            workspaceId: project.workspaceId,
            actorId: check.user.id,
            action: 'app.delete',
            targetType: 'application',
            targetId: application.id,
            requestId: request.id,
            metadata: { removeVolumes: request.body.removeVolumes },
          });
        });
        return reply.status(202).send({ id: application.id });
      },
    );

    app.post(
      '/v1/apps/:id/environments',
      { schema: { summary: 'Criar ambiente', params: idParam, body: createEnvironmentSchema } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.configure');
        const { app: application, project } = await appAccess(check, request.params.id);
        const environment = await ctx.db.transaction(async (tx) => {
          const [production] = await tx
            .select()
            .from(environments)
            .where(and(eq(environments.applicationId, application.id), isNull(environments.deletedAt)))
            .orderBy(asc(environments.createdAt))
            .limit(1);
          const revision = await getRevision(tx, production!.currentConfigRevisionId!);
          // Settings are copied; variables are not, so production secrets never leak into staging.
          const created = await createEnvironment(tx, {
            application,
            name: request.body.name,
            settings: parseSettings(revision.settings),
            ring: ctx.ring,
            actorId: check.user.id,
            portRange,
            branch: request.body.branch,
          });
          await audit(tx, {
            workspaceId: project.workspaceId,
            actorId: check.user.id,
            action: 'environment.create',
            targetType: 'environment',
            targetId: created.id,
            requestId: request.id,
          });
          return created;
        });
        return reply.status(201).send({ id: environment.id });
      },
    );

    app.get('/v1/environments/:id', { schema: { summary: 'Ambiente', params: idParam } }, async (request) => {
      const check = await authorize(ctx, request, 'app.read');
      const {
        environment,
        app: application,
        project,
        actor,
      } = await environmentAccess(check, request.params.id);
      const [projectRow] = await ctx.db.select().from(projects).where(eq(projects.id, project.id));
      return {
        ...(await environmentView(ctx, environment, application, actor)),
        app: {
          id: application.id,
          name: application.name,
          type: application.type,
          source: application.source,
        },
        project: { id: projectRow!.id, name: projectRow!.name, workspaceId: projectRow!.workspaceId },
      };
    });

    app.patch(
      '/v1/environments/:id/settings',
      { schema: { summary: 'Alterar configuração', params: idParam, body: serviceSettingsSchema } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.configure');
        const {
          environment,
          app: application,
          project,
          actor,
        } = await environmentAccess(check, request.params.id);
        if (environment.protected && actor.role !== 'owner' && actor.role !== 'admin') {
          throw forbidden('Este ambiente é protegido.');
        }
        const [problem] = settingsProblems(application.type as 'api' | 'site' | 'bot', request.body);
        if (problem) throw invalid(problem);
        await ctx.db.transaction(async (tx) => {
          const locked = await lockEnvironment(tx, environment.id);
          const previous = parseSettings((await getRevision(tx, locked.currentConfigRevisionId!)).settings);
          const changedKeys = (Object.keys(request.body) as (keyof ServiceSettings)[]).filter(
            (key) => previous[key] !== request.body[key],
          );
          if (changedKeys.length === 0) return;
          await createRevision(tx, environment.id, {
            settings: request.body,
            changedKeys,
            createdBy: check.user.id,
          });
          await audit(tx, {
            workspaceId: project.workspaceId,
            actorId: check.user.id,
            action: 'environment.configure',
            targetType: 'environment',
            targetId: environment.id,
            requestId: request.id,
            metadata: { changedKeys },
          });
        });
        const [updated] = await ctx.db.select().from(environments).where(eq(environments.id, environment.id));
        return { pendingChanges: await pendingChanges(ctx, updated!) };
      },
    );

    app.patch(
      '/v1/environments/:id/policy',
      {
        schema: {
          summary: 'Publicação automática e proteção',
          params: idParam,
          body: environmentPolicySchema,
        },
      },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.configure');
        const {
          environment,
          app: application,
          project,
          actor,
        } = await environmentAccess(check, request.params.id);
        const privileged = actor.role === 'owner' || actor.role === 'admin';
        if ((request.body.protected !== undefined || environment.protected) && !privileged) {
          throw forbidden('Só proprietários e administradores alteram a proteção.');
        }
        if (request.body.autoDeploy && application.source.kind !== 'github') {
          throw invalid('A publicação automática exige um repositório do GitHub.', 'autoDeploy');
        }
        await ctx.db.update(environments).set(request.body).where(eq(environments.id, environment.id));
        await audit(ctx.db, {
          workspaceId: project.workspaceId,
          actorId: check.user.id,
          action: 'environment.policy',
          targetType: 'environment',
          targetId: environment.id,
          requestId: request.id,
          metadata: { ...request.body },
        });
        return reply.status(204).send();
      },
    );
  };
}
