import { BILLING_CURRENCY, LIMITS, PLAN_CATALOG_VERSION, PLAN_IDS, PLANS } from '@oxcloud/config';
import { audit, DomainError, effectivePlan, reservedUsage } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authorize, workspaceAccess } from '../authz.ts';
import { processBillingEvent } from '../billing/events.ts';
import { createSimulationProvider, runSimulation, SIMULATION_ACTIONS } from '../billing/simulation.ts';
import { createStripeClient, createStripeProvider, toBillingEvent } from '../billing/stripe.ts';
import type { ApiContext } from '../context.ts';
import { idParam } from '../http.ts';

const { subscriptions, invoices } = schema;
const paidPlan = z.enum(PLAN_IDS).exclude(['free']);

export function billingRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  const stripe = ctx.stripeReady ? createStripeClient(ctx.env) : null;
  // Without provider keys, production refuses to pretend that it charges.
  const provider = stripe
    ? createStripeProvider(ctx.env, stripe)
    : ctx.production
      ? null
      : createSimulationProvider(ctx);

  const requireProvider = () => {
    if (!provider) {
      throw new DomainError('BILLING_UNAVAILABLE', 'A cobrança não está configurada nesta instalação.', 503);
    }
    return provider;
  };

  const subscriptionOf = async (workspaceId: string) =>
    (await ctx.db.select().from(subscriptions).where(eq(subscriptions.workspaceId, workspaceId)))[0];

  const liveSubscription = async (workspaceId: string) => {
    const row = await subscriptionOf(workspaceId);
    if (!row?.providerSubscriptionId || row.status === 'canceled') {
      throw new DomainError('NO_SUBSCRIPTION', 'Este workspace não tem uma assinatura ativa.');
    }
    if (row.provider !== requireProvider().name) {
      throw new DomainError('PROVIDER_CHANGED', 'A assinatura pertence a outro provedor de cobrança.');
    }
    return row;
  };

  async function reconcileAfterChange(workspaceId: string, subscriptionId: string, type: string) {
    await processBillingEvent(ctx, requireProvider(), {
      id: `local_${type}_${subscriptionId}_${Date.now()}`,
      type,
      workspaceId,
      subscriptionId,
    });
  }

  return async (app) => {
    app.get('/v1/plans', { schema: { summary: 'Catálogo de planos' } }, async () => ({
      version: PLAN_CATALOG_VERSION,
      currency: BILLING_CURRENCY,
      plans: PLAN_IDS.map((id) => PLANS[id]),
    }));

    app.get(
      '/v1/workspaces/:id/billing',
      { schema: { summary: 'Plano, uso e faturas', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'workspace.read');
        const { actor } = await workspaceAccess(check, request.params.id);
        const subscription = await subscriptionOf(request.params.id);
        const plan = effectivePlan(subscription);
        const usage = await ctx.db.transaction((tx) => reservedUsage(tx, request.params.id));
        const [disk] = (await ctx.db.execute(sql`
          select sum(coalesce(writable_bytes, 0) + coalesce(volume_bytes, 0))::bigint as bytes
          from (
            select distinct on (m.environment_id) m.environment_id, m.writable_bytes, m.volume_bytes
            from metric_samples m join environments e on e.id = m.environment_id
            where e.workspace_id = ${request.params.id} and e.deleted_at is null
              and m.writable_bytes is not null and m.ts > now() - interval '10 minutes'
            order by m.environment_id, m.ts desc
          ) latest
        `)) as unknown as { bytes: string | null }[];
        const canSeeMoney = actor.role === 'owner' || actor.role === 'admin';
        return {
          provider: provider?.name ?? null,
          plan,
          subscription:
            subscription && canSeeMoney
              ? {
                  planId: subscription.planId,
                  status: subscription.status,
                  cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
                  currentPeriodEnd: subscription.currentPeriodEnd,
                  graceUntil: subscription.graceUntil,
                }
              : null,
          usage: {
            ...usage,
            diskMb:
              disk?.bytes === null || disk === undefined ? null : Math.round(Number(disk.bytes) / 1024 ** 2),
          },
          invoices: canSeeMoney
            ? await ctx.db
                .select()
                .from(invoices)
                .where(eq(invoices.workspaceId, request.params.id))
                .orderBy(desc(invoices.issuedAt))
                .limit(LIMITS.api.pageSize)
            : [],
          canManage: actor.role === 'owner',
        };
      },
    );

    app.post(
      '/v1/workspaces/:id/billing/checkout',
      { schema: { summary: 'Assinar um plano', params: idParam, body: z.object({ planId: paidPlan }) } },
      async (request) => {
        const check = await authorize(ctx, request, 'billing.manage');
        await workspaceAccess(check, request.params.id);
        const current = await subscriptionOf(request.params.id);
        if (current && ['active', 'past_due'].includes(current.status) && current.planId !== 'free') {
          throw new DomainError('ALREADY_SUBSCRIBED', 'Já existe uma assinatura. Use a troca de plano.');
        }
        const session = await requireProvider().checkout({
          workspaceId: request.params.id,
          planId: request.body.planId,
          customerId: current?.provider === provider!.name ? current.providerCustomerId : null,
          email: check.user.email,
        });
        await audit(ctx.db, {
          workspaceId: request.params.id,
          actorId: check.user.id,
          action: 'billing.checkout',
          targetType: 'workspace',
          targetId: request.params.id,
          requestId: request.id,
          metadata: { planId: request.body.planId },
        });
        return { url: session.url };
      },
    );

    app.post(
      '/v1/workspaces/:id/billing/portal',
      { schema: { summary: 'Portal de cobrança', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'billing.manage');
        await workspaceAccess(check, request.params.id);
        const current = await subscriptionOf(request.params.id);
        return requireProvider().portal({ customerId: current?.providerCustomerId ?? null });
      },
    );

    app.post(
      '/v1/workspaces/:id/billing/change',
      { schema: { summary: 'Trocar de plano', params: idParam, body: z.object({ planId: paidPlan }) } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'billing.manage');
        await workspaceAccess(check, request.params.id);
        const current = await liveSubscription(request.params.id);
        await requireProvider().changePlan(current.providerSubscriptionId!, request.body.planId);
        await reconcileAfterChange(request.params.id, current.providerSubscriptionId!, 'plan_change');
        await audit(ctx.db, {
          workspaceId: request.params.id,
          actorId: check.user.id,
          action: 'billing.change',
          targetType: 'workspace',
          targetId: request.params.id,
          requestId: request.id,
          metadata: { from: current.planId, to: request.body.planId },
        });
        return reply.status(204).send();
      },
    );

    app.post(
      '/v1/workspaces/:id/billing/cancel',
      {
        schema: {
          summary: 'Cancelar no fim do período ou retomar',
          params: idParam,
          body: z.object({ cancel: z.boolean() }),
        },
      },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'billing.manage');
        await workspaceAccess(check, request.params.id);
        const current = await liveSubscription(request.params.id);
        await requireProvider().setCancelAtPeriodEnd(current.providerSubscriptionId!, request.body.cancel);
        await reconcileAfterChange(request.params.id, current.providerSubscriptionId!, 'cancel_change');
        await audit(ctx.db, {
          workspaceId: request.params.id,
          actorId: check.user.id,
          action: request.body.cancel ? 'billing.cancel' : 'billing.resume',
          targetType: 'workspace',
          targetId: request.params.id,
          requestId: request.id,
        });
        return reply.status(204).send();
      },
    );

    if (provider?.name === 'simulation') {
      app.post(
        '/v1/workspaces/:id/billing/simulation',
        {
          schema: {
            summary: 'Simular um evento de cobrança',
            params: idParam,
            body: z.object({
              action: z.enum(SIMULATION_ACTIONS),
              sessionId: z.string().max(80).optional(),
            }),
          },
        },
        async (request, reply) => {
          const check = await authorize(ctx, request, 'billing.manage');
          await workspaceAccess(check, request.params.id);
          const subscriptionId =
            request.body.sessionId ?? (await subscriptionOf(request.params.id))?.providerSubscriptionId;
          if (!subscriptionId)
            throw new DomainError('NO_SUBSCRIPTION', 'Inicie uma assinatura simulada antes.');
          await runSimulation(ctx, provider, {
            workspaceId: request.params.id,
            subscriptionId,
            action: request.body.action,
          });
          return reply.status(204).send();
        },
      );
    }

    if (stripe && provider) {
      await app.register(async (webhooks) => {
        webhooks.removeContentTypeParser('application/json');
        webhooks.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) =>
          done(null, body),
        );
        webhooks.post(
          '/v1/webhooks/stripe',
          { bodyLimit: LIMITS.api.webhookMaxBodyBytes, schema: { summary: 'Notificações da cobrança' } },
          async (request, reply) => {
            let event: ReturnType<typeof stripe.webhooks.constructEvent>;
            try {
              event = stripe.webhooks.constructEvent(
                request.body as Buffer,
                String(request.headers['stripe-signature'] ?? ''),
                ctx.env.STRIPE_WEBHOOK_SECRET!,
              );
            } catch {
              throw new DomainError('BAD_SIGNATURE', 'Assinatura inválida.', 401);
            }
            const reference = await toBillingEvent(stripe, event);
            const outcome = reference ? await processBillingEvent(ctx, provider, reference) : 'ignored';
            return reply.status(200).send({ outcome });
          },
        );
      });
    }
  };
}
