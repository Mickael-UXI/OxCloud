import { LIMITS } from '@oxcloud/config';
import { signRequest } from '@oxcloud/contracts/signing';
import { audit, can, DomainError, randomToken, sha256 } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, count, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { WebSocket } from 'ws';
import { authorize, environmentAccess, findUser } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { idParam } from '../http.ts';
import { reauthKey } from './session.ts';

const { terminalSessions, instances, environments, releases } = schema;
const POLICY_VIOLATION = 1008;

export function terminalRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  /** The running instance that serves the environment, preferring the active version. */
  async function runningInstance(environmentId: string) {
    const [environment] = await ctx.db.select().from(environments).where(eq(environments.id, environmentId));
    const rows = await ctx.db
      .select()
      .from(instances)
      .where(
        and(
          eq(instances.environmentId, environmentId),
          inArray(instances.state, ['healthy', 'degraded']),
          isNull(instances.removedAt),
        ),
      )
      .orderBy(desc(instances.createdAt));
    if (!environment?.activeReleaseId) return rows[0];
    const [release] = await ctx.db
      .select()
      .from(releases)
      .where(eq(releases.id, environment.activeReleaseId));
    return rows.find((row) => row.deploymentId === release?.deploymentId) ?? rows[0];
  }

  async function mayUse(request: FastifyRequest, environmentId: string) {
    const user = await findUser(ctx, request);
    if (!user) return null;
    try {
      const { actor, environment, project } = await environmentAccess(
        { ctx, request, user, action: 'app.read' },
        environmentId,
      );
      return can(actor, 'app.terminal', environment) ? { user, project } : null;
    } catch {
      return null;
    }
  }

  return async (app) => {
    app.post(
      '/v1/environments/:id/terminal-sessions',
      { schema: { summary: 'Abrir sessão de terminal', params: idParam } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.terminal');
        const { environment, project } = await environmentAccess(check, request.params.id);
        const { user } = check;
        const recent =
          Date.now() - user.sessionCreatedAt.getTime() < LIMITS.terminal.recentAuthMs ||
          (await ctx.redis.exists(reauthKey(user.sessionId))) === 1;
        if (!recent) {
          throw new DomainError('REAUTH_REQUIRED', 'Confirme sua senha para abrir o terminal.', 403);
        }
        const instance = await runningInstance(environment.id);
        if (!instance) throw new DomainError('NO_INSTANCE', 'Não há instância em execução.');

        const [open] = await ctx.db
          .select({ total: count() })
          .from(terminalSessions)
          .where(
            and(
              eq(terminalSessions.userId, user.id),
              isNotNull(terminalSessions.usedAt),
              isNull(terminalSessions.closedAt),
              gt(terminalSessions.createdAt, new Date(Date.now() - LIMITS.terminal.maxSessionMs)),
            ),
          );
        if ((open?.total ?? 0) >= LIMITS.terminal.maxSessionsPerUser) {
          throw new DomainError('TERMINAL_LIMIT', 'Feche uma sessão de terminal antes de abrir outra.', 429);
        }

        const token = randomToken();
        const expiresAt = new Date(Date.now() + LIMITS.terminal.tokenTtlMs);
        const [row] = await ctx.db
          .insert(terminalSessions)
          .values({
            environmentId: environment.id,
            instanceId: instance.id,
            userId: user.id,
            authSessionId: user.sessionId,
            tokenHash: sha256(token),
            expiresAt,
          })
          .returning();
        await audit(ctx.db, {
          workspaceId: project.workspaceId,
          actorId: user.id,
          action: 'terminal.create',
          targetType: 'environment',
          targetId: environment.id,
          requestId: request.id,
          metadata: { sessionId: row!.id, instance: instance.name },
        });
        return reply.status(201).send({ sessionId: row!.id, token, expiresAt });
      },
    );

    app.get('/v1/terminal', { websocket: true }, async (socket, request) => {
      const reject = (message: string) => {
        socket.send(JSON.stringify({ type: 'unavailable', message }));
        socket.close(POLICY_VIOLATION);
      };
      // Browsers send cookies with WebSockets from any site, so the origin is checked here.
      if (request.headers.origin !== ctx.env.PANEL_URL) return reject('Origem não permitida.');

      const query = request.query as { token?: string; cols?: string; rows?: string };
      // Messages typed while the checks run must not be lost.
      const early: string[] = [];
      let upstream: WebSocket | null = null;
      let idle: NodeJS.Timeout | undefined;
      let revalidation: NodeJS.Timeout | undefined;
      let lifetime: NodeJS.Timeout | undefined;
      let reason = 'client';

      const touch = () => {
        clearTimeout(idle);
        idle = setTimeout(
          () => close('idle', 'Sessão encerrada por inatividade.'),
          LIMITS.terminal.idleTimeoutMs,
        );
      };
      const close = (why: string, message: string) => {
        reason = why;
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ type: 'closed', reason: why, message }));
          socket.close(1000);
        }
        upstream?.close();
      };
      socket.on('message', (raw) => {
        const text = raw.toString();
        if (text.includes('"input"')) touch();
        if (upstream?.readyState === WebSocket.OPEN) upstream.send(text);
        else if (early.length < 100) early.push(text);
      });

      const [session] = await ctx.db
        .update(terminalSessions)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(terminalSessions.tokenHash, sha256(query.token ?? '')),
            isNull(terminalSessions.usedAt),
            gt(terminalSessions.expiresAt, new Date()),
          ),
        )
        .returning();
      if (!session) return reject('O código desta sessão expirou. Abra o terminal novamente.');

      const finish = async (workspaceId: string | null) => {
        clearTimeout(idle);
        clearTimeout(lifetime);
        clearInterval(revalidation);
        upstream?.close();
        await ctx.db
          .update(terminalSessions)
          .set({ closedAt: new Date(), closeReason: reason })
          .where(eq(terminalSessions.id, session.id));
        await audit(ctx.db, {
          workspaceId,
          actorId: session.userId,
          action: 'terminal.close',
          targetType: 'environment',
          targetId: session.environmentId,
          metadata: { sessionId: session.id, reason },
        });
      };

      const allowed = await mayUse(request, session.environmentId);
      const [instance] = await ctx.db.select().from(instances).where(eq(instances.id, session.instanceId));
      if (!allowed || allowed.user.id !== session.userId || !instance || instance.removedAt) {
        reason = 'denied';
        await finish(allowed?.project.workspaceId ?? null);
        return reject('Você não tem mais acesso a este terminal.');
      }
      const { workspaceId } = allowed.project;
      socket.on('close', () => {
        finish(workspaceId).catch((error) =>
          console.error('[api] falha ao registrar o fim do terminal', error),
        );
      });
      if (socket.readyState !== socket.OPEN) return;

      const path = `/v1/instances/${instance.name}/exec?envId=${instance.environmentId}&cols=${Number(query.cols) || 80}&rows=${Number(query.rows) || 24}`;
      upstream = new WebSocket(`${ctx.runner.baseUrl.replace(/^http/, 'ws')}${path}`, {
        headers: signRequest(ctx.runner.secret, 'GET', path),
      });
      upstream.on('open', () => {
        for (const message of early.splice(0)) upstream!.send(message);
      });
      upstream.on('message', (raw) => {
        if (socket.readyState === socket.OPEN) socket.send(raw.toString());
      });
      upstream.on('close', () => socket.close(1000));
      upstream.on('error', () => close('runner', 'O executor não respondeu.'));
      touch();
      lifetime = setTimeout(
        () => close('max-duration', 'A sessão atingiu o tempo máximo.'),
        LIMITS.terminal.maxSessionMs,
      );
      revalidation = setInterval(async () => {
        try {
          const still = await mayUse(request, session.environmentId);
          if (!still) return close('revoked', 'Seu acesso foi retirado.');
          const [current] = await ctx.db.select().from(instances).where(eq(instances.id, session.instanceId));
          if (!current || current.removedAt) close('instance', 'A instância foi substituída.');
        } catch (error) {
          console.error('[api] falha ao revalidar o terminal', error);
          close('error', 'Não foi possível confirmar o acesso.');
        }
      }, LIMITS.terminal.revalidateMs);
    });
  };
}
