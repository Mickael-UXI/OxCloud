/**
 * A local stand-in for the billing endpoints the platform calls. It holds the
 * current state of subscriptions and invoices, as the provider would.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const SECRET_KEY = 'sk_test_local_contract_key';
export const SIGNING_SECRET = 'whsec_local_contract_secret';
export const PRICE_PRO = 'price_test_pro';
export const PRICE_TEAM = 'price_test_team';

export interface FakeSubscription {
  id: string;
  customer: string;
  workspaceId: string;
  price: string;
  status: 'active' | 'past_due' | 'canceled';
  cancelAtPeriodEnd: boolean;
}

export interface FakeInvoice {
  id: string;
  subscription: string;
  amount: number;
  status: 'open' | 'paid';
}

const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;
const PERIOD_SEC = 30 * 24 * 3600;

export async function startFakeStripe() {
  const subscriptions = new Map<string, FakeSubscription>();
  const invoices = new Map<string, FakeInvoice>();
  const calls: { method: string; path: string; form: URLSearchParams }[] = [];

  const subscriptionObject = (item: FakeSubscription) => ({
    id: item.id,
    object: 'subscription',
    customer: item.customer,
    status: item.status,
    cancel_at_period_end: item.cancelAtPeriodEnd,
    metadata: { workspaceId: item.workspaceId },
    items: {
      object: 'list',
      data: [
        {
          id: `si_${item.id}`,
          price: { id: item.price },
          current_period_end: Math.floor(Date.now() / 1000) + PERIOD_SEC,
        },
      ],
    },
  });

  const invoiceObject = (item: FakeInvoice) => ({
    id: item.id,
    object: 'invoice',
    amount_due: item.amount,
    currency: 'brl',
    status: item.status,
    hosted_invoice_url: `https://billing.example.test/${item.id}`,
    created: Math.floor(Date.now() / 1000),
    parent: { subscription_details: { subscription: item.subscription } },
  });

  const readForm = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  };

  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://stripe.test').pathname;
    const form = await readForm(request);
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${SECRET_KEY}`) {
      return send(401, { error: { type: 'invalid_request_error', message: 'bad key' } });
    }
    calls.push({ method: request.method!, path, form });

    if (path === '/v1/checkout/sessions') {
      const id = newId('cs_test');
      return send(200, { id, object: 'checkout.session', url: `https://checkout.example.test/${id}` });
    }
    if (path === '/v1/billing_portal/sessions') {
      return send(200, { id: newId('bps'), url: 'https://portal.example.test/session' });
    }
    const subscription = subscriptions.get(path.replace('/v1/subscriptions/', ''));
    if (path.startsWith('/v1/subscriptions/') && subscription) {
      if (request.method === 'POST') {
        const price = form.get('items[0][price]');
        const cancel = form.get('cancel_at_period_end');
        if (price) subscription.price = price;
        if (cancel) subscription.cancelAtPeriodEnd = cancel === 'true';
      }
      if (request.method === 'DELETE') subscription.status = 'canceled';
      return send(200, subscriptionObject(subscription));
    }
    const invoice = invoices.get(path.replace('/v1/invoices/', ''));
    if (path.startsWith('/v1/invoices/') && invoice) return send(200, invoiceObject(invoice));
    return send(404, { error: { type: 'invalid_request_error', message: 'not found' } });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    subscribe(workspaceId: string, price = PRICE_PRO): FakeSubscription {
      const item: FakeSubscription = {
        id: newId('sub'),
        customer: newId('cus'),
        workspaceId,
        price,
        status: 'active',
        cancelAtPeriodEnd: false,
      };
      subscriptions.set(item.id, item);
      return item;
    },
    bill(subscription: string, amount: number): FakeInvoice {
      const item: FakeInvoice = { id: newId('in'), subscription, amount, status: 'open' };
      invoices.set(item.id, item);
      return item;
    },
    /** The notification as the provider would send it, signed over the exact bytes. */
    event(
      type: string,
      object: { id: string } & Record<string, unknown>,
      { id = newId('evt'), secret = SIGNING_SECRET, at = Math.floor(Date.now() / 1000) } = {},
    ) {
      const body = JSON.stringify({ id, object: 'event', type, created: at, data: { object } });
      const signature = createHmac('sha256', secret).update(`${at}.${body}`).digest('hex');
      return { body, headers: { 'stripe-signature': `t=${at},v1=${signature}` } };
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export type FakeStripe = Awaited<ReturnType<typeof startFakeStripe>>;
