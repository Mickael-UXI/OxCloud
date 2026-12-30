import { type Env, PLAN_IDS, type PlanId } from '@oxcloud/config';
import { DomainError } from '@oxcloud/core';
import Stripe from 'stripe';
import type { BillingEvent, BillingProvider, SubscriptionSnapshot } from './provider.ts';

export function createStripeClient(env: Env): Stripe {
  const base = env.STRIPE_API_BASE ? new URL(env.STRIPE_API_BASE) : null;
  return new Stripe(env.STRIPE_SECRET_KEY!, {
    maxNetworkRetries: 2,
    telemetry: false,
    ...(base
      ? {
          host: base.hostname,
          port: Number(base.port),
          protocol: base.protocol.replace(':', '') as 'http' | 'https',
        }
      : {}),
  });
}

const STATUS: Record<string, SubscriptionSnapshot['status']> = {
  active: 'active',
  trialing: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  incomplete: 'pending',
  paused: 'past_due',
  canceled: 'canceled',
  incomplete_expired: 'canceled',
};

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

/** Prices come from the server's configuration: the browser only names a plan. */
export function createStripeProvider(env: Env, stripe: Stripe): BillingProvider {
  const prices: Partial<Record<PlanId, string>> = { pro: env.STRIPE_PRICE_PRO, team: env.STRIPE_PRICE_TEAM };
  const planOfPrice = (price: string) => PLAN_IDS.find((plan) => prices[plan] === price) ?? ('free' as const);

  return {
    name: 'stripe',
    async checkout({ workspaceId, planId, customerId, email }) {
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [{ price: prices[planId]!, quantity: 1 }],
        client_reference_id: workspaceId,
        ...(customerId ? { customer: customerId } : { customer_email: email }),
        subscription_data: { metadata: { workspaceId } },
        success_url: `${env.PANEL_URL}/uso?checkout=retorno`,
        cancel_url: `${env.PANEL_URL}/uso?checkout=cancelado`,
      });
      return { sessionId: session.id, url: session.url! };
    },
    async portal({ customerId }) {
      if (!customerId) throw new DomainError('NO_CUSTOMER', 'Ainda não há assinatura para gerenciar.');
      const session = await stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: `${env.PANEL_URL}/uso`,
      });
      return { url: session.url };
    },
    async changePlan(subscriptionId, planId) {
      const current = await stripe.subscriptions.retrieve(subscriptionId);
      await stripe.subscriptions.update(subscriptionId, {
        items: [{ id: current.items.data[0]!.id, price: prices[planId]! }],
        proration_behavior: 'create_prorations',
      });
    },
    async setCancelAtPeriodEnd(subscriptionId, cancel) {
      await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: cancel });
    },
    async cancelNow(subscriptionId) {
      const current = await stripe.subscriptions.retrieve(subscriptionId);
      if (current.status !== 'canceled') await stripe.subscriptions.cancel(subscriptionId);
    },
    async fetchSubscription(subscriptionId) {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      const item = subscription.items.data[0];
      const workspaceId = subscription.metadata.workspaceId;
      if (!workspaceId || !item) return null;
      return {
        workspaceId,
        planId: planOfPrice(item.price.id),
        status: STATUS[subscription.status] ?? 'pending',
        cancelAtPeriodEnd: subscription.cancel_at_period_end,
        currentPeriodEnd: item.current_period_end ? new Date(item.current_period_end * 1000) : null,
        customerId: idOf(subscription.customer),
        subscriptionId: subscription.id,
      };
    },
    async fetchInvoice(invoiceId) {
      const invoice = await stripe.invoices.retrieve(invoiceId);
      const subscription = idOf(invoice.parent?.subscription_details?.subscription);
      if (!subscription) return null;
      const workspaceId = (await stripe.subscriptions.retrieve(subscription)).metadata.workspaceId;
      if (!workspaceId) return null;
      return {
        id: invoice.id!,
        workspaceId,
        amountCents: invoice.amount_due,
        currency: invoice.currency.toUpperCase(),
        status: invoice.status ?? 'open',
        url: invoice.hosted_invoice_url ?? null,
        issuedAt: new Date(invoice.created * 1000),
      };
    },
  };
}

/** Turns a verified notification into the references this platform needs. */
export async function toBillingEvent(stripe: Stripe, event: Stripe.Event): Promise<BillingEvent | null> {
  const object = event.data.object as unknown as Record<string, unknown>;
  let subscriptionId: string | null = null;
  let invoiceId: string | null = null;
  if (event.type === 'checkout.session.completed') {
    subscriptionId = idOf(object.subscription as string | null);
  } else if (event.type.startsWith('customer.subscription.')) {
    subscriptionId = object.id as string;
  } else if (event.type.startsWith('invoice.')) {
    invoiceId = object.id as string;
    const parent = object.parent as { subscription_details?: { subscription?: string } } | null;
    subscriptionId = idOf(parent?.subscription_details?.subscription);
  } else {
    return null;
  }
  if (!subscriptionId) return null;
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const workspaceId = subscription.metadata.workspaceId;
  if (!workspaceId) return null;
  return {
    id: event.id,
    type: event.type,
    workspaceId,
    subscriptionId,
    invoiceId: invoiceId ?? undefined,
  };
}
