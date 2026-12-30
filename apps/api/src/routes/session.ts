import { timingSafeEqual } from 'node:crypto';
import { BRAND, githubAppMissing, isLoopbackUrl, LIMITS } from '@oxcloud/config';
import { audit, DomainError, forbidden, sha256 } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { fromNodeHeaders } from 'better-auth/node';
import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { CLIENT_IP_HEADER, pendingInvitations } from '../auth.ts';
import { requireUser } from '../authz.ts';
import type { ApiContext } from '../context.ts';

export const reauthKey = (sessionId: string) => `oxc:reauth:${sessionId}`;

/** Headers a reverse proxy or tunnel adds when it relays someone else's request. */
const FORWARDING_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'cf-connecting-ip'];

const sameToken = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

async function hasUsers(ctx: ApiContext) {
  const [row] = await ctx.db.select({ id: schema.user.id }).from(schema.user).limit(1);
  return Boolean(row);
}

/**
 * Public sign up is closed by default. An account can be created with the one time
 * setup token (first account) or for an address that holds a pending invitation.
 */
async function assertSignupAllowed(ctx: ApiContext, request: FastifyRequest) {
  if (ctx.env.OXCLOUD_ALLOW_SIGNUP) return;
  const email = z.object({ email: z.string() }).safeParse(request.body).data?.email ?? '';
  if (!(await hasUsers(ctx))) {
    const token = request.headers['x-setup-token'];
    const expected = ctx.env.OXCLOUD_SETUP_TOKEN;
    if (expected && typeof token === 'string' && sameToken(token, expected)) return;
    throw forbidden('Informe o código de configuração gerado por "pnpm setup:local".');
  }
  const invitationToken = request.headers['x-invitation-token'];
  if (typeof invitationToken === 'string') {
    const invitations = await pendingInvitations(ctx.db, email);
    if (invitations.some((invitation) => invitation.tokenHash === sha256(invitationToken))) return;
  }
  throw forbidden('O cadastro público está desativado. Peça um convite a quem administra o workspace.');
}

async function forwardToAuth(ctx: ApiContext, request: FastifyRequest, reply: FastifyReply) {
  const headers = fromNodeHeaders(request.headers);
  headers.set(CLIENT_IP_HEADER, request.ip);
  headers.delete('content-length');
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== undefined;
  const response = await ctx.auth.handler(
    new Request(new URL(request.url, ctx.env.API_URL), {
      method: request.method,
      headers,
      body: hasBody ? JSON.stringify(request.body) : undefined,
    }),
  );
  reply.status(response.status);
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') reply.header(name, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) reply.header('set-cookie', cookies);
  const text = await response.text();
  if (response.status >= 400) {
    // The library answers in English; keep its code and speak the product's language.
    const code = (JSON.parse(text || '{}') as { code?: string }).code ?? 'AUTH_FAILED';
    return reply.send({
      error: { code, message: authMessage(code, response.status), requestId: request.id },
    });
  }
  return reply.send(text);
}

function authMessage(code: string, status: number): string {
  if (status === 429) return 'Muitas tentativas. Aguarde um minuto e tente de novo.';
  const messages: Record<string, string> = {
    INVALID_EMAIL_OR_PASSWORD: 'E-mail ou senha incorretos.',
    USER_ALREADY_EXISTS: 'Já existe uma conta com este e-mail.',
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'Já existe uma conta com este e-mail.',
    PASSWORD_TOO_SHORT: `A senha precisa de pelo menos ${LIMITS.auth.minPasswordLength} caracteres.`,
    PASSWORD_TOO_LONG: 'A senha é longa demais.',
    INVALID_TOKEN: 'Este link é inválido ou expirou. Peça um novo.',
    INVALID_EMAIL: 'E-mail inválido.',
    INVALID_PASSWORD: 'Senha incorreta.',
  };
  return messages[code] ?? 'Não foi possível concluir a autenticação.';
}

export function sessionRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  return async (app) => {
    app.route({
      method: ['GET', 'POST'],
      url: '/v1/auth/*',
      schema: { hide: true },
      async handler(request, reply) {
        const path = request.url.split('?')[0];
        if (path === '/v1/auth/sign-up/email') await assertSignupAllowed(ctx, request);
        return forwardToAuth(ctx, request, reply);
      },
    });

    app.get(
      '/v1/health',
      { schema: { summary: 'Estado dos serviços da plataforma' } },
      async (_request, reply) => {
        const [database, redis, runner] = await Promise.all([
          ctx.db.execute(sql`select 1`).then(
            () => true,
            () => false,
          ),
          ctx.redis.ping().then(
            () => true,
            () => false,
          ),
          ctx.runner.health().then(
            () => true,
            () => false,
          ),
        ]);
        return reply
          .status(database && redis ? 200 : 503)
          .send({ product: BRAND.name, database, redis, runner });
      },
    );

    app.get('/v1/setup', { schema: { summary: 'O que é preciso para começar' } }, async () => ({
      needsFirstAccount: !(await hasUsers(ctx)),
      signupOpen: ctx.env.OXCLOUD_ALLOW_SIGNUP,
      githubLogin: Boolean(ctx.env.GITHUB_LOGIN_CLIENT_ID && ctx.env.GITHUB_LOGIN_CLIENT_SECRET),
      localMailbox: !ctx.production,
      mode: ctx.env.OXCLOUD_MODE,
      githubAppMissing: githubAppMissing(ctx.env),
    }));

    app.get('/v1/me', { schema: { summary: 'Conta atual e workspaces' } }, async (request) => {
      const user = await requireUser(ctx, request);
      const workspaces = await ctx.db
        .select({
          id: schema.workspaces.id,
          name: schema.workspaces.name,
          role: schema.memberships.role,
        })
        .from(schema.memberships)
        .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
        .where(eq(schema.memberships.userId, user.id))
        .orderBy(schema.workspaces.createdAt);
      return {
        user: { id: user.id, name: user.name, email: user.email, isOperator: user.isOperator },
        sessionId: user.sessionId,
        workspaces,
      };
    });

    app.get('/v1/me/sessions', { schema: { summary: 'Sessões ativas da conta' } }, async (request) => {
      const user = await requireUser(ctx, request);
      const rows = await ctx.db
        .select()
        .from(schema.session)
        .where(eq(schema.session.userId, user.id))
        .orderBy(desc(schema.session.createdAt));
      return {
        items: rows
          .filter((row) => row.expiresAt > new Date())
          .map((row) => ({
            id: row.id,
            current: row.id === user.sessionId,
            userAgent: row.userAgent,
            ipAddress: row.ipAddress,
            createdAt: row.createdAt,
            expiresAt: row.expiresAt,
          })),
      };
    });

    app.delete(
      '/v1/me/sessions/:id',
      { schema: { summary: 'Encerrar uma sessão', params: z.object({ id: z.string().max(100) }) } },
      async (request, reply) => {
        const user = await requireUser(ctx, request);
        const rows = await ctx.db
          .select()
          .from(schema.session)
          .where(eq(schema.session.id, request.params.id));
        if (rows[0]?.userId !== user.id) throw new DomainError('NOT_FOUND', 'Sessão não encontrada.', 404);
        await ctx.db.delete(schema.session).where(eq(schema.session.id, request.params.id));
        await audit(ctx.db, {
          workspaceId: null,
          actorId: user.id,
          action: 'session.revoke',
          targetType: 'session',
          targetId: request.params.id,
          requestId: request.id,
        });
        return reply.status(204).send();
      },
    );

    app.post(
      '/v1/me/reauthenticate',
      {
        schema: {
          summary: 'Confirmar a senha antes de ações sensíveis',
          body: z.object({ password: z.string().max(200) }),
        },
      },
      async (request, reply) => {
        const user = await requireUser(ctx, request);
        const attempts = `oxc:reauth-attempts:${user.id}`;
        const count = await ctx.redis.incr(attempts);
        if (count === 1) await ctx.redis.expire(attempts, LIMITS.auth.rateLimitWindowSec);
        if (count > LIMITS.auth.rateLimitMax) {
          throw new DomainError('RATE_LIMITED', 'Muitas tentativas. Aguarde um minuto.', 429);
        }
        const verified = await ctx.auth.api
          .verifyPassword({
            body: { password: request.body.password },
            headers: fromNodeHeaders(request.headers),
          })
          .then(
            () => true,
            () => false,
          );
        if (!verified) throw new DomainError('INVALID_PASSWORD', 'Senha incorreta.', 403, 'password');
        await ctx.redis.set(reauthKey(user.sessionId), '1', 'PX', LIMITS.terminal.recentAuthMs);
        return reply.status(204).send();
      },
    );

    // Reset links are readable here, so it only exists while nothing outside this machine
    // is configured to reach the platform, and it refuses anything a proxy forwarded.
    if (!ctx.production && isLoopbackUrl(ctx.env.API_URL) && isLoopbackUrl(ctx.env.PANEL_URL)) {
      app.get('/v1/dev/emails', { schema: { summary: 'Caixa de e-mail local' } }, async (request) => {
        if (FORWARDING_HEADERS.some((name) => request.headers[name] !== undefined)) {
          throw new DomainError('NOT_FOUND', 'Recurso não encontrado.', 404);
        }
        return {
          items: await ctx.db
            .select()
            .from(schema.devEmails)
            .orderBy(desc(schema.devEmails.createdAt))
            .limit(20),
        };
      });
    }
  };
}
