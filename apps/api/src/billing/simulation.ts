import { randomUUID } from 'node:crypto';
import { BILLING_CURRENCY, type PlanId, planById } from '@oxcloud/config';
import { DomainError, notFound } from '@oxcloud/core';
import { type Executor, schema } from '@oxcloud/db';
import { eq } from 'drizzle-orm';
import type { ApiContext } from '../context.ts';
import { processBillingEvent } from './events.ts';
import type { BillingProvider } from './provider.ts';

const { simulatedSubscriptions: remote, invoices } = schema;
const PERIOD_MS = 30 * 86_400_000;

export const SIMULATION_ACTIONS = [
  'confirm_payment',
  'fail_payment',
  'recover_payment',
  'end_period',
] as const;
export type SimulationAction = (typeof SIMULATION_ACTIONS)[number];

const load = async (db: Executor, id: string) => {
  const [row] = await db.select().from(remote).where(eq(remote.id, id));
  if (!row) throw notFound('Assinatura simulada');
  return row;
};

/**
 * Stands in for the payment provider when no keys are configured. It never takes
 * card data and every screen that uses it says it is a simulation.
 */
export function createSimulationProvider(ctx: ApiContext): BillingProvider {
  const panel = ctx.env.PANEL_URL;
  return {
    name: 'simulation',
    async checkout({ workspaceId, planId }) {
      const id = `sim_sub_${randomUUID()}`;
      await ctx.db.insert(remote).values({
        id,
        workspaceId,
        planId,
        status: 'pending',
        currentPeriodEnd: new Date(Date.now() + PERIOD_MS),
      });
      return { sessionId: id, url: `${panel}/faturamento/simulacao?sessao=${id}` };
    },
    async portal() {
      return { url: `${panel}/uso` };
    },
    async changePlan(subscriptionId, planId) {
      await ctx.db.update(remote).set({ planId }).where(eq(remote.id, subscriptionId));
    },
    async setCancelAtPeriodEnd(subscriptionId, cancel) {
      await ctx.db.update(remote).set({ cancelAtPeriodEnd: cancel }).where(eq(remote.id, subscriptionId));
    },
    async cancelNow(subscriptionId) {
      await ctx.db.update(remote).set({ status: 'canceled' }).where(eq(remote.id, subscriptionId));
    },
    async fetchSubscription(subscriptionId) {
      const [row] = await ctx.db.select().from(remote).where(eq(remote.id, subscriptionId));
      if (!row) return null;
      return {
        workspaceId: row.workspaceId,
        planId: row.planId as PlanId,
        status: row.status as 'pending' | 'active' | 'past_due' | 'canceled',
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        currentPeriodEnd: row.currentPeriodEnd,
        customerId: `sim_cus_${row.workspaceId}`,
        subscriptionId: row.id,
      };
    },
    async fetchInvoice() {
      // Simulated invoices are written when the simulated charge happens.
      return null;
    },
  };
}

/** Plays the provider's side of an event, then delivers it through the normal path. */
export async function runSimulation(
  ctx: ApiContext,
  provider: BillingProvider,
  input: { workspaceId: string; subscriptionId: string; action: SimulationAction },
) {
  const row = await load(ctx.db, input.subscriptionId);
  if (row.workspaceId !== input.workspaceId) throw notFound('Assinatura simulada');
  const charge = async (status: 'paid' | 'open') => {
    await ctx.db.insert(invoices).values({
      workspaceId: row.workspaceId,
      provider: 'simulation',
      providerInvoiceId: `sim_in_${randomUUID()}`,
      amountCents: planById(row.planId).priceCents,
      currency: BILLING_CURRENCY,
      status,
      issuedAt: new Date(),
    });
  };
  const update = (values: Partial<typeof remote.$inferInsert>) =>
    ctx.db.update(remote).set(values).where(eq(remote.id, row.id));
  const invalid = () => new DomainError('SIMULATION_STATE', 'Este evento não se aplica ao estado atual.');

  switch (input.action) {
    case 'confirm_payment':
      if (row.status !== 'pending') throw invalid();
      await update({ status: 'active', currentPeriodEnd: new Date(Date.now() + PERIOD_MS) });
      await charge('paid');
      break;
    case 'fail_payment':
      if (row.status !== 'active') throw invalid();
      await update({ status: 'past_due' });
      await charge('open');
      break;
    case 'recover_payment':
      if (row.status !== 'past_due') throw invalid();
      await update({ status: 'active' });
      await charge('paid');
      break;
    case 'end_period':
      if (row.status !== 'active' && row.status !== 'past_due') throw invalid();
      if (row.cancelAtPeriodEnd) await update({ status: 'canceled' });
      else {
        await update({ currentPeriodEnd: new Date(row.currentPeriodEnd.getTime() + PERIOD_MS) });
        await charge('paid');
      }
      break;
  }
  await processBillingEvent(ctx, provider, {
    id: `sim_evt_${randomUUID()}`,
    type: `simulation.${input.action}`,
    workspaceId: row.workspaceId,
    subscriptionId: row.id,
  });
}
