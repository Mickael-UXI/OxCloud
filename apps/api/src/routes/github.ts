import { verify } from '@octokit/webhooks-methods';
import { githubAppMissing, LIMITS } from '@oxcloud/config';
import { APP_TYPES, relativePathSchema } from '@oxcloud/contracts';
import {
  audit,
  DomainError,
  detectProject,
  enqueue,
  forbidden,
  invalid,
  notFound,
  randomToken,
} from '@oxcloud/core';
import { userOwnsInstallation } from '@oxcloud/core/github';
import { schema } from '@oxcloud/db';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authorize, requireUser, workspaceAccess } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { idParam } from '../http.ts';
import { githubApp, usableInstallation } from '../sources.ts';

const { githubInstallations, webhookDeliveries, memberships } = schema;
const STATE_TTL_SEC = 600;
const stateKey = (state: string) => `oxc:github-state:${state}`;
const installationParams = z.object({ id: z.uuid(), installationId: z.uuid() });
const EVENTS = ['push', 'installation'];

interface ConnectState {
  workspaceId: string;
  userId: string;
  installationId?: number;
}

/** Keeps only the fields the worker reads, so repository content is not stored. */
function essentials(payload: Record<string, unknown>) {
  const repository = payload.repository as { full_name?: unknown } | undefined;
  const installation = payload.installation as { id?: unknown } | undefined;
  return {
    action: payload.action,
    ref: payload.ref,
    after: payload.after,
    deleted: payload.deleted,
    repository: repository ? { full_name: repository.full_name } : undefined,
    installation: installation ? { id: installation.id } : undefined,
  };
}

export function githubRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  const redirectUri = `${ctx.env.API_URL}/v1/github/callback`;

  async function readState(state: string, userId: string): Promise<ConnectState> {
    const raw = await ctx.redis.get(stateKey(state));
    const parsed = raw ? (JSON.parse(raw) as ConnectState) : null;
    if (!parsed || parsed.userId !== userId) {
      throw new DomainError('GITHUB_STATE', 'A conexão com o GitHub expirou. Comece novamente.', 400);
    }
    return parsed;
  }

  /** The person finishing the connection must still be allowed to manage the workspace. */
  async function stillManages(userId: string, workspaceId: string) {
    const [member] = await ctx.db
      .select()
      .from(memberships)
      .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)));
    if (member?.role !== 'owner' && member?.role !== 'admin') throw forbidden();
  }

  return async (app) => {
    app.get(
      '/v1/workspaces/:id/github',
      { schema: { summary: 'Situação da integração com o GitHub', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.read');
        const { actor } = await workspaceAccess(check, request.params.id);
        const rows = await ctx.db
          .select()
          .from(githubInstallations)
          .where(
            and(
              eq(githubInstallations.workspaceId, request.params.id),
              isNull(githubInstallations.removedAt),
            ),
          )
          .orderBy(asc(githubInstallations.createdAt));
        return {
          configured: ctx.githubReady,
          missing: githubAppMissing(ctx.env),
          canManage: actor.role === 'owner' || actor.role === 'admin',
          installations: rows.map((row) => ({
            id: row.id,
            accountLogin: row.accountLogin,
            suspended: Boolean(row.suspendedAt),
          })),
        };
      },
    );

    app.post(
      '/v1/workspaces/:id/github/connect',
      { schema: { summary: 'Conectar GitHub', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.manage');
        await workspaceAccess(check, request.params.id);
        githubApp(ctx);
        const state = randomToken(24);
        const value: ConnectState = { workspaceId: request.params.id, userId: check.user.id };
        await ctx.redis.set(stateKey(state), JSON.stringify(value), 'EX', STATE_TTL_SEC);
        return {
          url: `${ctx.env.GITHUB_WEB_URL}/apps/${ctx.env.GITHUB_APP_SLUG}/installations/new?state=${state}`,
        };
      },
    );

    // GitHub sends the browser here after the installation. The id is not trusted yet.
    app.get(
      '/v1/github/setup',
      {
        schema: {
          summary: 'Retorno da instalação',
          querystring: z.object({ installation_id: z.coerce.number().int().positive(), state: z.string() }),
        },
      },
      async (request, reply) => {
        githubApp(ctx);
        const user = await requireUser(ctx, request);
        const saved = await readState(request.query.state, user.id);
        const value: ConnectState = { ...saved, installationId: request.query.installation_id };
        await ctx.redis.set(stateKey(request.query.state), JSON.stringify(value), 'EX', STATE_TTL_SEC);
        const url = new URL('/login/oauth/authorize', ctx.env.GITHUB_WEB_URL);
        url.searchParams.set('client_id', ctx.env.GITHUB_APP_CLIENT_ID!);
        url.searchParams.set('state', request.query.state);
        url.searchParams.set('redirect_uri', redirectUri);
        return reply.redirect(url.toString());
      },
    );

    app.get(
      '/v1/github/callback',
      {
        schema: {
          summary: 'Confirmação de propriedade da instalação',
          querystring: z.object({ code: z.string(), state: z.string() }),
        },
      },
      async (request, reply) => {
        const github = githubApp(ctx);
        const user = await requireUser(ctx, request);
        const saved = await readState(request.query.state, user.id);
        await ctx.redis.del(stateKey(request.query.state));
        await stillManages(user.id, saved.workspaceId);
        if (!saved.installationId) throw invalid('A instalação não foi informada pelo GitHub.');

        // Installation ids are guessable, so the person must prove they can see this one.
        const owns = await userOwnsInstallation({
          webUrl: ctx.env.GITHUB_WEB_URL,
          apiUrl: ctx.env.GITHUB_API_URL,
          clientId: ctx.env.GITHUB_APP_CLIENT_ID!,
          clientSecret: ctx.env.GITHUB_APP_CLIENT_SECRET!,
          code: request.query.code,
          installationId: saved.installationId,
        });
        if (!owns) throw forbidden('Sua conta do GitHub não tem acesso a essa instalação.');
        const installation = await github.getInstallation(saved.installationId);

        const [existing] = await ctx.db
          .select()
          .from(githubInstallations)
          .where(
            and(
              eq(githubInstallations.installationId, saved.installationId),
              isNull(githubInstallations.removedAt),
            ),
          );
        if (existing && existing.workspaceId !== saved.workspaceId) {
          return reply.redirect(`${ctx.env.PANEL_URL}/equipe?github=em-uso`);
        }
        if (!existing) {
          await ctx.db.insert(githubInstallations).values({
            workspaceId: saved.workspaceId,
            installationId: saved.installationId,
            accountLogin: installation.accountLogin,
          });
          await audit(ctx.db, {
            workspaceId: saved.workspaceId,
            actorId: user.id,
            action: 'github.connect',
            targetType: 'workspace',
            targetId: saved.workspaceId,
            requestId: request.id,
            metadata: { account: installation.accountLogin },
          });
        }
        return reply.redirect(`${ctx.env.PANEL_URL}/equipe?github=conectado`);
      },
    );

    app.delete(
      '/v1/workspaces/:id/github/:installationId',
      { schema: { summary: 'Desconectar uma instalação', params: installationParams } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'workspace.manage');
        await workspaceAccess(check, request.params.id);
        const [removed] = await ctx.db
          .update(githubInstallations)
          .set({ removedAt: new Date() })
          .where(
            and(
              eq(githubInstallations.id, request.params.installationId),
              eq(githubInstallations.workspaceId, request.params.id),
              isNull(githubInstallations.removedAt),
            ),
          )
          .returning();
        if (!removed) throw notFound('Instalação do GitHub');
        await audit(ctx.db, {
          workspaceId: request.params.id,
          actorId: check.user.id,
          action: 'github.disconnect',
          targetType: 'workspace',
          targetId: request.params.id,
          requestId: request.id,
          metadata: { account: removed.accountLogin },
        });
        return reply.status(204).send();
      },
    );

    app.get(
      '/v1/workspaces/:id/github/:installationId/repositories',
      {
        schema: {
          summary: 'Repositórios da instalação',
          params: installationParams,
          querystring: z.object({
            page: z.coerce.number().int().min(1).default(1),
            query: z.string().max(100).default(''),
          }),
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.read');
        await workspaceAccess(check, request.params.id);
        const row = await usableInstallation(ctx, request.params.id, request.params.installationId);
        return githubApp(ctx).listRepositories(row.installationId, request.query.page, request.query.query);
      },
    );

    app.get(
      '/v1/workspaces/:id/github/:installationId/branches',
      {
        schema: {
          summary: 'Branches de um repositório',
          params: installationParams,
          querystring: z.object({
            repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
            page: z.coerce.number().int().min(1).default(1),
            query: z.string().max(100).default(''),
          }),
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.read');
        await workspaceAccess(check, request.params.id);
        const row = await usableInstallation(ctx, request.params.id, request.params.installationId);
        const { repo, page, query } = request.query;
        return githubApp(ctx).listBranches(row.installationId, repo, page, query);
      },
    );

    app.get(
      '/v1/workspaces/:id/github/:installationId/detect',
      {
        schema: {
          summary: 'Receita sugerida pelos arquivos do repositório',
          params: installationParams,
          querystring: z.object({
            repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
            branch: z.string().min(1).max(200),
            rootDir: relativePathSchema.default(''),
            type: z.enum(APP_TYPES),
          }),
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.read');
        await workspaceAccess(check, request.params.id);
        const row = await usableInstallation(ctx, request.params.id, request.params.installationId);
        const { repo, branch, rootDir, type } = request.query;
        const client = githubApp(ctx);
        const files = await client.listFiles(row.installationId, repo, branch, rootDir);
        const manifest = files.includes('package.json')
          ? await client.readFile(row.installationId, repo, branch, `${rootDir}/package.json`)
          : null;
        return detectProject(files, manifest, type);
      },
    );

    await app.register(async (webhooks) => {
      // The signature covers the exact bytes received, so the body is not parsed first.
      webhooks.removeContentTypeParser('application/json');
      webhooks.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) =>
        done(null, body),
      );
      webhooks.post(
        '/v1/webhooks/github',
        { bodyLimit: LIMITS.api.webhookMaxBodyBytes, schema: { summary: 'Notificações do GitHub' } },
        async (request, reply) => {
          if (!ctx.env.GITHUB_WEBHOOK_SECRET) {
            throw new DomainError('GITHUB_NOT_CONFIGURED', 'Webhook não configurado.', 503);
          }
          const raw = (request.body as Buffer).toString('utf8');
          const signature = String(request.headers['x-hub-signature-256'] ?? '');
          const valid =
            raw.length > 0 &&
            signature.length > 0 &&
            (await verify(ctx.env.GITHUB_WEBHOOK_SECRET, raw, signature).catch(() => false));
          if (!valid) throw new DomainError('BAD_SIGNATURE', 'Assinatura inválida.', 401);

          const deliveryId = String(request.headers['x-github-delivery'] ?? '');
          const event = String(request.headers['x-github-event'] ?? '');
          if (!deliveryId) throw invalid('Entrega sem identificador.');
          if (!EVENTS.includes(event)) return reply.status(202).send({ outcome: 'ignored' });
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            throw invalid('Conteúdo inválido.');
          }
          const outcome = await ctx.db.transaction(async (tx) => {
            const [row] = await tx
              .insert(webhookDeliveries)
              .values({ deliveryId, event, payload: essentials(payload) })
              .onConflictDoNothing()
              .returning();
            if (!row) return 'duplicate';
            await enqueue(tx, 'webhook.process', { deliveryId: row.id });
            return 'queued';
          });
          return reply.status(202).send({ outcome });
        },
      );
    });
  };
}
