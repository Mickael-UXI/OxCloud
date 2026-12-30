import type { PlanId } from '@oxcloud/config';

export interface SubscriptionSnapshot {
  workspaceId: string;
  planId: PlanId;
  status: 'pending' | 'active' | 'past_due' | 'canceled';
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
  customerId: string | null;
  subscriptionId: string;
}

export interface InvoiceSnapshot {
  id: string;
  workspaceId: string;
  amountCents: number;
  currency: string;
  status: string;
  url: string | null;
  issuedAt: Date;
}

/** What an incoming notification points at. State is always read back from the provider. */
export interface BillingEvent {
  id: string;
  type: string;
  workspaceId: string;
  subscriptionId?: string;
  invoiceId?: string;
}

export interface BillingProvider {
  name: 'stripe' | 'simulation';
  checkout(input: {
    workspaceId: string;
    planId: PlanId;
    customerId: string | null;
    email: string;
  }): Promise<{
    url: string;
    sessionId: string;
  }>;
  portal(input: { customerId: string | null }): Promise<{ url: string }>;
  changePlan(subscriptionId: string, planId: PlanId): Promise<void>;
  setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<void>;
  /** Ends a subscription at once, so it charges nothing more. */
  cancelNow(subscriptionId: string): Promise<void>;
  fetchSubscription(subscriptionId: string): Promise<SubscriptionSnapshot | null>;
  fetchInvoice(invoiceId: string): Promise<InvoiceSnapshot | null>;
}
