import { PAST_DUE_GRACE_DAYS, PLAN_CATALOG_VERSION } from '@oxcloud/config';
import { audit } from '@oxcloud/core';
import { schema, type Transaction } from '@oxcloud/db';
import { and, eq, sql } from 'drizzle-orm';
import type { ApiContext } from '../context.ts';
import type { BillingEvent, BillingProvider, SubscriptionSnapshot } from './provider.ts';

const { subscriptions, billingEvents, invoices, workspaces } = schema;
const DAY_MS = 86_400_000;

/** Records the state of a subscription. Returns "duplicate" for a second one that must end. */
async function applySubscription(
  tx: Transaction,
  provider: BillingProvider['name'],
  next: SubscriptionSnapshot,
): Promise<'applied' | 'ignored' | 'duplicate'> {
  const [current] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.workspaceId, next.workspaceId));
  if (current?.providerSubscriptionId && current.providerSubscriptionId !== next.subscriptionId) {
    // The end of another subscription says nothing about the one that holds the workspace.
    if (next.status === 'canceled') return 'ignored';
    // A workspace pays for one subscription: a second one must not replace a live one,
    // which would keep charging with no way to manage it from the panel.
    if (current.status === 'active' || current.status === 'past_due') return 'duplicate';
  }
  const graceUntil =
    next.status !== 'past_due'
      ? null
      : current?.status === 'past_due' && current.graceUntil
        ? current.graceUntil
        : new Date(Date.now() + PAST_DUE_GRACE_DAYS * DAY_MS);
  const values = {
    planId: next.planId,
    planVersion: PLAN_CATALOG_VERSION,
    status: next.status,
    cancelAtPeriodEnd: next.cancelAtPeriodEnd,
    currentPeriodEnd: next.currentPeriodEnd,
    graceUntil,
    provider,
    providerCustomerId: next.customerId,
    providerSubscriptionId: next.subscriptionId,
    updatedAt: new Date(),
  };
  await tx
    .insert(subscriptions)
    .values({ workspaceId: next.workspaceId, ...values })
    .onConflictDoUpdate({ target: subscriptions.workspaceId, set: values });
  if (current?.planId !== next.planId || current?.status !== next.status) {
    await audit(tx, {
      workspaceId: next.workspaceId,
      actorId: null,
      action: 'billing.subscription',
      targetType: 'subscription',
      targetId: next.subscriptionId,
      metadata: { planId: next.planId, status: next.status, provider },
    });
  }
  return 'applied';
}

/**
 * Processes a provider notification once. Because the current state is read back
 * under a workspace lock, repeated or reordered notifications converge.
 */
export async function processBillingEvent(
  ctx: ApiContext,
  provider: BillingProvider,
  event: BillingEvent,
): Promise<'processed' | 'duplicate' | 'ignored'> {
  return ctx.db.transaction(async (tx) => {
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, event.workspaceId))
      .for('no key update');
    if (!workspace) return 'ignored';
    const inserted = await tx
      .insert(billingEvents)
      .values({ provider: provider.name, eventId: event.id, type: event.type })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 0) return 'duplicate';

    if (event.subscriptionId) {
      const snapshot = await provider.fetchSubscription(event.subscriptionId);
      if (snapshot && snapshot.workspaceId === workspace.id) {
        const outcome = await applySubscription(tx, provider.name, snapshot);
        if (outcome === 'duplicate') {
          await provider.cancelNow(snapshot.subscriptionId);
          await audit(tx, {
            workspaceId: workspace.id,
            actorId: null,
            action: 'billing.duplicate_canceled',
            targetType: 'subscription',
            targetId: snapshot.subscriptionId,
            metadata: { planId: snapshot.planId, provider: provider.name },
          });
        }
      }
    }
    if (event.invoiceId) {
      const invoice = await provider.fetchInvoice(event.invoiceId);
      if (invoice && invoice.workspaceId === workspace.id) {
        const values = {
          amountCents: invoice.amountCents,
          currency: invoice.currency,
          status: invoice.status,
          url: invoice.url,
        };
        await tx
          .insert(invoices)
          .values({
            workspaceId: workspace.id,
            provider: provider.name,
            providerInvoiceId: invoice.id,
            issuedAt: invoice.issuedAt,
            ...values,
          })
          .onConflictDoUpdate({
            target: [invoices.provider, invoices.providerInvoiceId],
            // A paid invoice never goes back to open because of a late notification.
            set: {
              ...values,
              status: sql`case when ${invoices.status} = 'paid' then 'paid' else ${values.status} end`,
            },
          });
      }
    }
    await tx
      .update(billingEvents)
      .set({ processedAt: new Date() })
      .where(and(eq(billingEvents.provider, provider.name), eq(billingEvents.eventId, event.id)));
    return 'processed';
  });
}
