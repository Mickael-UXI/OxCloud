import { LIMITS } from '@oxcloud/config';
import {
  createProjectSchema,
  createWorkspaceSchema,
  invitationSchema,
  projectGrantSchema,
  ROLES,
  type Role,
} from '@oxcloud/contracts';
import {
  audit,
  can,
  canManageRole,
  DomainError,
  forbidden,
  notFound,
  randomToken,
  sha256,
  slugify,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, asc, count, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authorize, projectAccess, requireUser, workspaceAccess } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { decodeCursor, encodeCursor, idParam, page, pageQuery } from '../http.ts';

const {
  workspaces,
  memberships,
  invitations,
  projects,
  projectGrants,
  applications,
  environments,
  user,
  auditEvents,
} = schema;
const memberParams = z.object({ id: z.uuid(), userId: z.string().max(100) });

export function workspaceRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.post(
      '/v1/workspaces',
      { schema: { summary: 'Criar workspace', body: createWorkspaceSchema } },
      async (request, reply) => {
        const current = await requireUser(ctx, request);
        const workspace = await ctx.db.transaction(async (tx) => {
          const owned = await tx
            .select({ total: count() })
            .from(memberships)
            .where(and(eq(memberships.userId, current.id), eq(memberships.role, 'owner')));
          if (owned[0]!.total >= 5) {
            throw new DomainError('WORKSPACE_LIMIT', 'Cada conta pode ser proprietária de até 5 workspaces.');
          }
          const [row] = await tx.insert(workspaces).values({ name: request.body.name }).returning();
          await tx.insert(memberships).values({ workspaceId: row!.id, userId: current.id, role: 'owner' });
          await audit(tx, {
            workspaceId: row!.id,
            actorId: current.id,
            action: 'workspace.create',
            targetType: 'workspace',
            targetId: row!.id,
            requestId: request.id,
          });
          return row!;
        });
        return reply.status(201).send(workspace);
      },
    );

    app.patch(
      '/v1/workspaces/:id',
      { schema: { summary: 'Renomear workspace', params: idParam, body: createWorkspaceSchema } },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.manage');
        await workspaceAccess(check, request.params.id);
        const [row] = await ctx.db
          .update(workspaces)
          .set({ name: request.body.name })
          .where(eq(workspaces.id, request.params.id))
          .returning();
        return row;
      },
    );

    app.get(
      '/v1/workspaces/:id/members',
      { schema: { summary: 'Pessoas do workspace', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.read');
        const { actor } = await workspaceAccess(check, request.params.id);
        const members = await ctx.db
          .select({ userId: user.id, name: user.name, email: user.email, role: memberships.role })
          .from(memberships)
          .innerJoin(user, eq(user.id, memberships.userId))
          .where(eq(memberships.workspaceId, request.params.id))
          .orderBy(asc(memberships.createdAt));
        const grants = await ctx.db
          .select({ grant: projectGrants })
          .from(projectGrants)
          .innerJoin(projects, eq(projects.id, projectGrants.projectId))
          .where(and(eq(projects.workspaceId, request.params.id), isNull(projects.deletedAt)));
        const manage = can(actor, 'members.manage');
        return {
          items: members.map((member) => ({
            ...member,
            // Only people who manage access see everyone's address and grants.
            email: manage || member.userId === actor.userId ? member.email : null,
            grants: manage ? grants.filter((g) => g.grant.userId === member.userId).map((g) => g.grant) : [],
          })),
        };
      },
    );

    /** Loads a member the actor is allowed to change, keeping at least one owner. */
    async function manageableMember(
      tx: Parameters<Parameters<ApiContext['db']['transaction']>[0]>[0],
      workspaceId: string,
      targetId: string,
      actorRole: Role,
    ) {
      await tx.execute(sql`select id from workspaces where id = ${workspaceId} for no key update`);
      const [target] = await tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, targetId)));
      if (!target) throw notFound('Pessoa');
      if (!canManageRole(actorRole, target.role as Role)) {
        throw forbidden('Você só administra funções abaixo da sua.');
      }
      if (target.role === 'owner') {
        const [owners] = await tx
          .select({ total: count() })
          .from(memberships)
          .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner')));
        if (owners!.total <= 1) {
          throw new DomainError('LAST_OWNER', 'O workspace precisa de pelo menos um proprietário.');
        }
      }
      return target;
    }

    app.patch(
      '/v1/workspaces/:id/members/:userId',
      {
        schema: { summary: 'Alterar função', params: memberParams, body: z.object({ role: z.enum(ROLES) }) },
      },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'members.manage');
        const { actor } = await workspaceAccess(check, request.params.id);
        const { id, userId } = request.params;
        await ctx.db.transaction(async (tx) => {
          const target = await manageableMember(tx, id, userId, actor.role);
          if (!canManageRole(actor.role, request.body.role)) {
            throw forbidden('Você não pode conceder uma função igual ou acima da sua.');
          }
          await tx
            .update(memberships)
            .set({ role: request.body.role })
            .where(and(eq(memberships.workspaceId, id), eq(memberships.userId, userId)));
          await audit(tx, {
            workspaceId: id,
            actorId: actor.userId,
            action: 'member.role',
            targetType: 'user',
            targetId: userId,
            requestId: request.id,
            metadata: { from: target.role, to: request.body.role },
          });
        });
        return reply.status(204).send();
      },
    );

    app.delete(
      '/v1/workspaces/:id/members/:userId',
      { schema: { summary: 'Remover pessoa', params: memberParams } },
      async (request, reply) => {
        const current = await requireUser(ctx, request);
        const { id, userId } = request.params;
        const leaving = current.id === userId;
        const check = await authorize(ctx, request, leaving ? 'workspace.read' : 'members.manage');
        const { actor } = await workspaceAccess(check, id);
        await ctx.db.transaction(async (tx) => {
          await manageableMember(tx, id, userId, leaving ? 'owner' : actor.role);
          await tx
            .delete(memberships)
            .where(and(eq(memberships.workspaceId, id), eq(memberships.userId, userId)));
          const owned = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(eq(projects.workspaceId, id));
          if (owned.length > 0) {
            await tx.delete(projectGrants).where(
              and(
                eq(projectGrants.userId, userId),
                inArray(
                  projectGrants.projectId,
                  owned.map((project) => project.id),
                ),
              ),
            );
          }
          await audit(tx, {
            workspaceId: id,
            actorId: current.id,
            action: 'member.remove',
            targetType: 'user',
            targetId: userId,
            requestId: request.id,
          });
        });
        // Access is evaluated on every request and revalidated on open streams and terminals.
        return reply.status(204).send();
      },
    );

    app.get(
      '/v1/workspaces/:id/invitations',
      { schema: { summary: 'Convites pendentes', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'members.manage');
        await workspaceAccess(check, request.params.id);
        const rows = await ctx.db
          .select()
          .from(invitations)
          .where(
            and(
              eq(invitations.workspaceId, request.params.id),
              isNull(invitations.acceptedAt),
              isNull(invitations.revokedAt),
            ),
          )
          .orderBy(desc(invitations.createdAt));
        return {
          items: rows.map(({ tokenHash: _hash, ...row }) => ({
            ...row,
            expired: row.expiresAt < new Date(),
          })),
        };
      },
    );

    app.post(
      '/v1/workspaces/:id/invitations',
      { schema: { summary: 'Convidar pessoa', params: idParam, body: invitationSchema } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'members.manage');
        const { actor } = await workspaceAccess(check, request.params.id);
        const { email, role, projectIds } = request.body;
        if (!canManageRole(actor.role, role)) throw forbidden('Você não pode convidar para esta função.');
        const token = randomToken();
        const invitation = await ctx.db.transaction(async (tx) => {
          const known = projectIds.length
            ? await tx
                .select({ id: projects.id })
                .from(projects)
                .where(and(eq(projects.workspaceId, request.params.id), inArray(projects.id, projectIds)))
            : [];
          if (known.length !== projectIds.length) throw notFound('Projeto');
          await tx
            .update(invitations)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(invitations.workspaceId, request.params.id),
                eq(invitations.email, email.toLowerCase()),
                isNull(invitations.acceptedAt),
                isNull(invitations.revokedAt),
              ),
            );
          const [row] = await tx
            .insert(invitations)
            .values({
              workspaceId: request.params.id,
              email: email.toLowerCase(),
              role,
              projectIds,
              tokenHash: sha256(token),
              invitedBy: actor.userId,
              expiresAt: new Date(Date.now() + LIMITS.auth.invitationTtlHours * 3_600_000),
            })
            .returning();
          await audit(tx, {
            workspaceId: request.params.id,
            actorId: actor.userId,
            action: 'invitation.create',
            targetType: 'invitation',
            targetId: row!.id,
            requestId: request.id,
            metadata: { role },
          });
          return row!;
        });
        const link = `${ctx.env.PANEL_URL}/convite?token=${token}`;
        if (!ctx.production) {
          await ctx.db.insert(schema.devEmails).values({
            recipient: invitation.email,
            subject: 'Convite para um workspace na OxCloud',
            body: link,
          });
        }
        // The link is shown once to whoever invited, to be delivered by their own means.
        return reply.status(201).send({ id: invitation.id, link, expiresAt: invitation.expiresAt });
      },
    );

    app.delete(
      '/v1/workspaces/:id/invitations/:userId',
      { schema: { summary: 'Revogar convite', params: memberParams } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'members.manage');
        await workspaceAccess(check, request.params.id);
        const invitationId = z.uuid().parse(request.params.userId);
        await ctx.db
          .update(invitations)
          .set({ revokedAt: new Date() })
          .where(and(eq(invitations.id, invitationId), eq(invitations.workspaceId, request.params.id)));
        return reply.status(204).send();
      },
    );

    const tokenBody = z.object({ token: z.string().min(20).max(100) });

    async function openInvitation(token: string) {
      const [row] = await ctx.db
        .select({ invitation: invitations, workspace: workspaces.name })
        .from(invitations)
        .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
        .where(eq(invitations.tokenHash, sha256(token)));
      if (
        !row ||
        row.invitation.acceptedAt ||
        row.invitation.revokedAt ||
        row.invitation.expiresAt < new Date()
      ) {
        throw new DomainError('INVITATION_INVALID', 'Convite inválido, usado ou expirado.', 404);
      }
      return row;
    }

    app.post(
      '/v1/invitations/preview',
      { schema: { summary: 'Ver um convite', body: tokenBody } },
      async (request) => {
        const { invitation, workspace } = await openInvitation(request.body.token);
        return { workspace, email: invitation.email, role: invitation.role };
      },
    );

    app.post(
      '/v1/invitations/accept',
      { schema: { summary: 'Aceitar convite', body: tokenBody } },
      async (request) => {
        const current = await requireUser(ctx, request);
        const { invitation } = await openInvitation(request.body.token);
        if (invitation.email !== current.email.toLowerCase()) {
          throw forbidden('Este convite foi emitido para outro e-mail.');
        }
        await ctx.db.transaction(async (tx) => {
          const claimed = await tx
            .update(invitations)
            .set({ acceptedAt: new Date() })
            .where(and(eq(invitations.id, invitation.id), isNull(invitations.acceptedAt)))
            .returning({ id: invitations.id });
          if (claimed.length === 0) throw new DomainError('INVITATION_INVALID', 'Convite já utilizado.', 409);
          await tx
            .insert(memberships)
            .values({ workspaceId: invitation.workspaceId, userId: current.id, role: invitation.role })
            .onConflictDoNothing();
          for (const projectId of invitation.projectIds) {
            await tx.insert(projectGrants).values({ projectId, userId: current.id }).onConflictDoNothing();
          }
          await audit(tx, {
            workspaceId: invitation.workspaceId,
            actorId: current.id,
            action: 'invitation.accept',
            targetType: 'invitation',
            targetId: invitation.id,
            requestId: request.id,
          });
        });
        return { workspaceId: invitation.workspaceId };
      },
    );

    app.get(
      '/v1/workspaces/:id/audit',
      { schema: { summary: 'Registro de auditoria', params: idParam, querystring: pageQuery } },
      async (request) => {
        const check = await authorize(ctx, request, 'audit.read');
        await workspaceAccess(check, request.params.id);
        const { cursor, limit } = request.query;
        const after = decodeCursor(cursor);
        const rows = await ctx.db
          .select({ event: auditEvents, actorName: user.name })
          .from(auditEvents)
          .leftJoin(user, eq(user.id, auditEvents.actorId))
          .where(
            and(
              eq(auditEvents.workspaceId, request.params.id),
              after
                ? or(
                    lt(auditEvents.createdAt, after.at),
                    and(eq(auditEvents.createdAt, after.at), lt(auditEvents.id, after.id)),
                  )
                : undefined,
            ),
          )
          .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
          .limit(limit + 1);
        const result = page(rows, limit, (row) => encodeCursor(row.event.createdAt, row.event.id));
        return {
          items: result.items.map((row) => ({ ...row.event, actorName: row.actorName })),
          nextCursor: result.nextCursor,
        };
      },
    );

    /* Projects. */

    app.get(
      '/v1/workspaces/:id/projects',
      { schema: { summary: 'Projetos visíveis', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.read');
        const { actor } = await workspaceAccess(check, request.params.id);
        const rows = await ctx.db
          .select()
          .from(projects)
          .where(and(eq(projects.workspaceId, request.params.id), isNull(projects.deletedAt)))
          .orderBy(asc(projects.createdAt));
        const grants = await ctx.db
          .select()
          .from(projectGrants)
          .where(eq(projectGrants.userId, actor.userId));
        const visible = rows.filter((project) =>
          can(
            { ...actor, grant: grants.find((grant) => grant.projectId === project.id) ?? null },
            'app.read',
          ),
        );
        const counts = await ctx.db
          .select({ projectId: applications.projectId, total: count() })
          .from(applications)
          .where(and(eq(applications.workspaceId, request.params.id), isNull(applications.deletedAt)))
          .groupBy(applications.projectId);
        const running = await ctx.db
          .select({ projectId: applications.projectId, total: count() })
          .from(environments)
          .innerJoin(applications, eq(applications.id, environments.applicationId))
          .where(
            and(
              eq(applications.workspaceId, request.params.id),
              isNull(applications.deletedAt),
              isNull(environments.deletedAt),
            ),
          )
          .groupBy(applications.projectId);
        // Who to ask about a project: whoever runs the workspace and whoever was assigned to it.
        // Names and roles only, since readers need not see other people's e-mail addresses.
        const members = await ctx.db
          .select({ userId: memberships.userId, role: memberships.role, name: user.name })
          .from(memberships)
          .innerJoin(user, eq(user.id, memberships.userId))
          .where(eq(memberships.workspaceId, request.params.id))
          .orderBy(asc(memberships.createdAt));
        const assigned = visible.length
          ? await ctx.db
              .select()
              .from(projectGrants)
              .where(
                inArray(
                  projectGrants.projectId,
                  visible.map((project) => project.id),
                ),
              )
          : [];
        return {
          items: visible.map((project) => ({
            ...project,
            apps: counts.find((row) => row.projectId === project.id)?.total ?? 0,
            environments: running.find((row) => row.projectId === project.id)?.total ?? 0,
            people: members
              .filter(
                (member) =>
                  member.role === 'owner' ||
                  member.role === 'admin' ||
                  assigned.some((row) => row.projectId === project.id && row.userId === member.userId),
              )
              .map(({ name, role }) => ({ name, role })),
          })),
          canCreate: can(actor, 'project.create'),
        };
      },
    );

    app.post(
      '/v1/workspaces/:id/projects',
      { schema: { summary: 'Criar projeto', params: idParam, body: createProjectSchema } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'project.create');
        await workspaceAccess(check, request.params.id);
        const project = await ctx.db.transaction(async (tx) => {
          await tx.execute(sql`select id from workspaces where id = ${request.params.id} for no key update`);
          const taken = new Set(
            (
              await tx
                .select({ slug: projects.slug })
                .from(projects)
                .where(and(eq(projects.workspaceId, request.params.id), isNull(projects.deletedAt)))
            ).map((row) => row.slug),
          );
          const base = slugify(request.body.name);
          let slug = base;
          for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
          const [row] = await tx
            .insert(projects)
            .values({ workspaceId: request.params.id, name: request.body.name, slug })
            .returning();
          await audit(tx, {
            workspaceId: request.params.id,
            actorId: check.user.id,
            action: 'project.create',
            targetType: 'project',
            targetId: row!.id,
            requestId: request.id,
          });
          return row!;
        });
        return reply.status(201).send(project);
      },
    );

    app.delete(
      '/v1/projects/:id',
      { schema: { summary: 'Remover projeto vazio', params: idParam } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'project.manage');
        const { project } = await projectAccess(check, request.params.id);
        await ctx.db.transaction(async (tx) => {
          const [apps] = await tx
            .select({ total: count() })
            .from(applications)
            .where(and(eq(applications.projectId, project.id), isNull(applications.deletedAt)));
          if (apps!.total > 0) {
            throw new DomainError('PROJECT_NOT_EMPTY', 'Remova as aplicações antes de remover o projeto.');
          }
          await tx.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, project.id));
          await audit(tx, {
            workspaceId: project.workspaceId,
            actorId: check.user.id,
            action: 'project.delete',
            targetType: 'project',
            targetId: project.id,
            requestId: request.id,
          });
        });
        return reply.status(204).send();
      },
    );

    app.put(
      '/v1/projects/:id/grants',
      {
        schema: {
          summary: 'Definir acesso de uma pessoa ao projeto',
          params: idParam,
          body: projectGrantSchema,
        },
      },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'project.manage');
        const { project } = await projectAccess(check, request.params.id);
        const { userId, ...grant } = request.body;
        const [member] = await ctx.db
          .select()
          .from(memberships)
          .where(and(eq(memberships.workspaceId, project.workspaceId), eq(memberships.userId, userId)));
        if (!member) throw notFound('Pessoa');
        await ctx.db
          .insert(projectGrants)
          .values({ projectId: project.id, userId, ...grant })
          .onConflictDoUpdate({ target: [projectGrants.projectId, projectGrants.userId], set: grant });
        await audit(ctx.db, {
          workspaceId: project.workspaceId,
          actorId: check.user.id,
          action: 'project.grant',
          targetType: 'user',
          targetId: userId,
          requestId: request.id,
          metadata: { projectId: project.id, ...grant },
        });
        return reply.status(204).send();
      },
    );

    app.delete(
      '/v1/projects/:id/grants/:userId',
      { schema: { summary: 'Retirar acesso ao projeto', params: memberParams } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'project.manage');
        const { project } = await projectAccess(check, request.params.id);
        await ctx.db
          .delete(projectGrants)
          .where(
            and(eq(projectGrants.projectId, project.id), eq(projectGrants.userId, request.params.userId)),
          );
        await audit(ctx.db, {
          workspaceId: project.workspaceId,
          actorId: check.user.id,
          action: 'project.revoke',
          targetType: 'user',
          targetId: request.params.userId,
          requestId: request.id,
          metadata: { projectId: project.id },
        });
        return reply.status(204).send();
      },
    );
  };
}
