import { resolveTxt } from 'node:dns/promises';
import { domainSchema } from '@oxcloud/contracts';
import { audit, DomainError, enqueue, invalid, notFound, randomToken } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { authorize, environmentAccess } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { idParam } from '../http.ts';

const { domains, simulatedDnsRecords } = schema;

const recordName = (hostname: string) => `_oxcloud.${hostname}`;
const recordValue = (token: string) => `oxcloud-verification=${token}`;

const isUnder = (hostname: string, parent: string) => hostname === parent || hostname.endsWith(`.${parent}`);

export function domainRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  /** Loads a domain only for someone who can manage the environment that owns it. */
  async function domainAccess(request: FastifyRequest, domainId: string) {
    const check = await authorize(ctx, request, 'app.domains');
    const [domain] = await ctx.db
      .select()
      .from(domains)
      .where(and(eq(domains.id, domainId), isNull(domains.removedAt)));
    if (!domain) throw notFound('Domínio');
    const access = await environmentAccess(check, domain.environmentId);
    return { ...access, domain, check };
  }

  const view = (row: typeof domains.$inferSelect, target: string) => ({
    id: row.id,
    hostname: row.hostname,
    status: row.status,
    lastError: row.lastError,
    verifiedAt: row.verifiedAt,
    createdAt: row.createdAt,
    records: [
      { type: 'TXT', name: recordName(row.hostname), value: recordValue(row.verificationToken) },
      { type: 'CNAME', name: row.hostname, value: target },
    ],
    // A certificate is only reported when the proxy in front of this installation confirms one.
    tls: 'not_configured' as const,
  });

  async function dnsValues(name: string): Promise<string[]> {
    const values: string[] = [];
    if (!ctx.production) {
      const rows = await ctx.db.select().from(simulatedDnsRecords).where(eq(simulatedDnsRecords.name, name));
      values.push(...rows.map((row) => row.value));
    }
    try {
      const records = await resolveTxt(name);
      values.push(...records.map((chunks) => chunks.join('')));
    } catch {
      // An unresolved name is the normal state before the record is created.
    }
    return values;
  }

  return async (app) => {
    app.get(
      '/v1/environments/:id/domains',
      { schema: { summary: 'Domínios do ambiente', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment, app: application } = await environmentAccess(check, request.params.id);
        const rows = await ctx.db
          .select()
          .from(domains)
          .where(and(eq(domains.environmentId, environment.id), isNull(domains.removedAt)))
          .orderBy(asc(domains.createdAt));
        const target = `${environment.hostLabel}.${ctx.env.APPS_DOMAIN}`;
        return {
          supported: application.type !== 'bot',
          simulation: !ctx.production,
          items: rows.map((row) => view(row, target)),
        };
      },
    );

    app.post(
      '/v1/environments/:id/domains',
      { schema: { summary: 'Adicionar domínio', params: idParam, body: domainSchema } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.domains');
        const { environment, app: application, project } = await environmentAccess(check, request.params.id);
        if (application.type === 'bot') throw invalid('Bots não recebem tráfego HTTP.', 'hostname');
        const { hostname } = request.body;
        const panelHost = new URL(ctx.env.PANEL_URL).hostname;
        if (isUnder(hostname, ctx.env.APPS_DOMAIN) || isUnder(hostname, panelHost)) {
          throw invalid('Este domínio é reservado pela plataforma.', 'hostname');
        }
        const [taken] = await ctx.db
          .select({ id: domains.id })
          .from(domains)
          .where(
            and(eq(domains.hostname, hostname), eq(domains.status, 'active'), isNull(domains.removedAt)),
          );
        if (taken) throw new DomainError('DOMAIN_IN_USE', 'Este domínio já está em uso.', 409, 'hostname');

        const row = await ctx.db.transaction(async (tx) => {
          const [created] = await tx
            .insert(domains)
            .values({ environmentId: environment.id, hostname, verificationToken: randomToken(18) })
            .onConflictDoNothing()
            .returning();
          if (!created) {
            throw new DomainError('DOMAIN_IN_USE', 'Este domínio já foi adicionado.', 409, 'hostname');
          }
          await audit(tx, {
            workspaceId: project.workspaceId,
            actorId: check.user.id,
            action: 'domain.add',
            targetType: 'domain',
            targetId: created.id,
            requestId: request.id,
            metadata: { hostname },
          });
          return created;
        });
        return reply.status(201).send(view(row, `${environment.hostLabel}.${ctx.env.APPS_DOMAIN}`));
      },
    );

    app.post(
      '/v1/domains/:id/verify',
      { schema: { summary: 'Verificar a propriedade do domínio', params: idParam } },
      async (request) => {
        const { domain, environment, project, check } = await domainAccess(request, request.params.id);
        const target = `${environment.hostLabel}.${ctx.env.APPS_DOMAIN}`;
        const found = await dnsValues(recordName(domain.hostname));
        if (!found.includes(recordValue(domain.verificationToken))) {
          const [updated] = await ctx.db
            .update(domains)
            .set({
              lastError:
                found.length === 0
                  ? 'O registro TXT ainda não foi encontrado. A propagação do DNS pode levar alguns minutos.'
                  : 'O registro TXT existe, mas o valor não confere.',
            })
            .where(eq(domains.id, domain.id))
            .returning();
          return view(updated!, target);
        }
        try {
          const updated = await ctx.db.transaction(async (tx) => {
            const [row] = await tx
              .update(domains)
              .set({ status: 'active', verifiedAt: new Date(), lastError: null })
              .where(eq(domains.id, domain.id))
              .returning();
            await enqueue(tx, 'domain.apply', { environmentId: environment.id });
            await audit(tx, {
              workspaceId: project.workspaceId,
              actorId: check.user.id,
              action: 'domain.verify',
              targetType: 'domain',
              targetId: domain.id,
              requestId: request.id,
              metadata: { hostname: domain.hostname },
            });
            return row!;
          });
          return view(updated, target);
        } catch (error) {
          // The partial unique index is the final word when two services verify at once.
          const [other] = await ctx.db
            .select({ id: domains.id })
            .from(domains)
            .where(
              and(
                eq(domains.hostname, domain.hostname),
                eq(domains.status, 'active'),
                isNull(domains.removedAt),
              ),
            );
          if (!other) throw error;
          const [updated] = await ctx.db
            .update(domains)
            .set({ status: 'error', lastError: 'Este domínio já está ativo em outro serviço.' })
            .where(eq(domains.id, domain.id))
            .returning();
          return view(updated!, target);
        }
      },
    );

    if (!ctx.production) {
      app.post(
        '/v1/domains/:id/simulate',
        { schema: { summary: 'Publicar o registro TXT no DNS simulado', params: idParam } },
        async (request, reply) => {
          const { domain } = await domainAccess(request, request.params.id);
          const name = recordName(domain.hostname);
          const value = recordValue(domain.verificationToken);
          await ctx.db
            .insert(simulatedDnsRecords)
            .values({ name, value })
            .onConflictDoUpdate({ target: simulatedDnsRecords.name, set: { value } });
          return reply.status(204).send();
        },
      );
    }

    app.delete(
      '/v1/domains/:id',
      { schema: { summary: 'Remover domínio', params: idParam } },
      async (request, reply) => {
        const { domain, environment, project, check } = await domainAccess(request, request.params.id);
        await ctx.db.transaction(async (tx) => {
          await tx.update(domains).set({ removedAt: new Date() }).where(eq(domains.id, domain.id));
          await enqueue(tx, 'domain.apply', { environmentId: environment.id });
          await audit(tx, {
            workspaceId: project.workspaceId,
            actorId: check.user.id,
            action: 'domain.remove',
            targetType: 'domain',
            targetId: domain.id,
            requestId: request.id,
            metadata: { hostname: domain.hostname },
          });
        });
        return reply.status(202).send({ id: domain.id });
      },
    );
  };
}
