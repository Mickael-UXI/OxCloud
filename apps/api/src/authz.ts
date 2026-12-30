import type { Role } from '@oxcloud/contracts';
import {
  type Action,
  type Actor,
  audit,
  can,
  DomainError,
  type EnvironmentScope,
  forbidden,
  notFound,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { ApiContext } from './context.ts';

export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  isOperator: boolean;
  sessionId: string;
  sessionCreatedAt: Date;
}

export async function findUser(ctx: ApiContext, request: FastifyRequest): Promise<CurrentUser | null> {
  const result = await ctx.auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  if (!result) return null;
  const [row] = await ctx.db
    .select({ isOperator: schema.user.isOperator })
    .from(schema.user)
    .where(eq(schema.user.id, result.user.id));
  return {
    id: result.user.id,
    name: result.user.name,
    email: result.user.email,
    isOperator: row?.isOperator ?? false,
    sessionId: result.session.id,
    sessionCreatedAt: new Date(result.session.createdAt),
  };
}

export async function requireUser(ctx: ApiContext, request: FastifyRequest): Promise<CurrentUser> {
  const user = await findUser(ctx, request);
  if (!user) throw new DomainError('UNAUTHENTICATED', 'Entre na sua conta para continuar.', 401);
  return user;
}

async function membership(ctx: ApiContext, userId: string, workspaceId: string) {
  const [row] = await ctx.db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, workspaceId), eq(schema.memberships.userId, userId)));
  return row;
}

async function grantFor(ctx: ApiContext, userId: string, projectId: string) {
  const [row] = await ctx.db
    .select()
    .from(schema.projectGrants)
    .where(and(eq(schema.projectGrants.projectId, projectId), eq(schema.projectGrants.userId, userId)));
  return row ?? null;
}

interface Check {
  ctx: ApiContext;
  request: FastifyRequest;
  user: CurrentUser;
  action: Action;
}

async function assertAllowed(
  check: Check,
  workspaceId: string,
  actor: Actor,
  target: { type: string; id: string },
  environment?: EnvironmentScope,
) {
  if (can(actor, check.action, environment)) return;
  // Without read access the resource must look exactly like one that does not exist.
  if (!can(actor, 'app.read') && check.action.startsWith('app.')) throw notFound();
  await audit(check.ctx.db, {
    workspaceId,
    actorId: check.user.id,
    action: check.action,
    targetType: target.type,
    targetId: target.id,
    result: 'denied',
    requestId: check.request.id,
  });
  if (environment?.protected)
    throw forbidden('Este ambiente é protegido: só proprietários e administradores.');
  throw forbidden();
}

/** Members of other workspaces get "not found", never "forbidden". */
export async function workspaceAccess(check: Check, workspaceId: string) {
  const member = await membership(check.ctx, check.user.id, workspaceId);
  if (!member) throw notFound('Workspace');
  const actor: Actor = { userId: check.user.id, role: member.role as Role, grant: null };
  await assertAllowed(check, workspaceId, actor, { type: 'workspace', id: workspaceId });
  return { actor };
}

export async function projectAccess(check: Check, projectId: string, environment?: EnvironmentScope) {
  const [project] = await check.ctx.db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.id, projectId), isNull(schema.projects.deletedAt)));
  if (!project) throw notFound('Projeto');
  const member = await membership(check.ctx, check.user.id, project.workspaceId);
  if (!member) throw notFound('Projeto');
  const actor: Actor = {
    userId: check.user.id,
    role: member.role as Role,
    grant: await grantFor(check.ctx, check.user.id, projectId),
  };
  await assertAllowed(check, project.workspaceId, actor, { type: 'project', id: projectId }, environment);
  return { project, actor };
}

export async function appAccess(check: Check, applicationId: string) {
  const [app] = await check.ctx.db
    .select()
    .from(schema.applications)
    .where(and(eq(schema.applications.id, applicationId), isNull(schema.applications.deletedAt)));
  if (!app) throw notFound('Aplicação');
  const access = await projectAccess(check, app.projectId);
  return { ...access, app };
}

export async function environmentAccess(check: Check, environmentId: string) {
  const [row] = await check.ctx.db
    .select({ environment: schema.environments, app: schema.applications })
    .from(schema.environments)
    .innerJoin(schema.applications, eq(schema.applications.id, schema.environments.applicationId))
    .where(and(eq(schema.environments.id, environmentId), isNull(schema.environments.deletedAt)));
  if (!row) throw notFound('Ambiente');
  const access = await projectAccess(check, row.app.projectId, row.environment);
  return { ...access, ...row };
}

export async function deploymentAccess(check: Check, deploymentId: string) {
  const [deployment] = await check.ctx.db
    .select()
    .from(schema.deployments)
    .where(eq(schema.deployments.id, deploymentId));
  if (!deployment) throw notFound('Publicação');
  const access = await environmentAccess(check, deployment.environmentId);
  return { ...access, deployment };
}

/** Shorthand used by handlers: authenticate and describe what is about to happen. */
export async function authorize(ctx: ApiContext, request: FastifyRequest, action: Action): Promise<Check> {
  return { ctx, request, action, user: await requireUser(ctx, request) };
}
