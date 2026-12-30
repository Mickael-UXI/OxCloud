import { randomBytes } from 'node:crypto';
import { createDatabase, schema } from '@oxcloud/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, createClient, SETUP_TOKEN, startTestApi, type TestApi } from './api-client.ts';
import {
  type FakeStripe,
  PRICE_PRO,
  PRICE_TEAM,
  SECRET_KEY,
  SIGNING_SECRET,
  startFakeStripe,
} from './fake-stripe.ts';
import { createTestDatabase, freePort, probeServices } from './harness.ts';

const services = await probeServices();

interface Billing {
  provider: string;
  plan: { id: string };
  subscription: { status: string; graceUntil: string | null; cancelAtPeriodEnd: boolean } | null;
  invoices: { providerInvoiceId: string; status: string }[];
}

describe.skipIf(!services.data)('cobrança com provedor simulado no contrato do Stripe', () => {
  let stripe: FakeStripe;
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let connection: ReturnType<typeof createDatabase>;
  let api: TestApi;
  let owner: Client;
  let workspaceId: string;

  beforeAll(async () => {
    stripe = await startFakeStripe();
    database = await createTestDatabase();
    connection = createDatabase(database.url);
    api = await startTestApi(
      {
        databaseUrl: database.url,
        masterKey: randomBytes(32).toString('base64'),
        runnerSecret: randomBytes(32).toString('hex'),
        runnerUrl: `http://127.0.0.1:${await freePort()}`,
        prefix: `oxt${randomBytes(3).toString('hex')}`,
        proxyPort: await freePort(),
        portRange: { start: 20_000, end: 20_007 },
      },
      {
        STRIPE_SECRET_KEY: SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: SIGNING_SECRET,
        STRIPE_PRICE_PRO: PRICE_PRO,
        STRIPE_PRICE_TEAM: PRICE_TEAM,
        STRIPE_API_BASE: stripe.url,
      },
    );
    owner = createClient(api);
    await owner.call(
      'POST',
      '/v1/auth/sign-up/email',
      { email: 'dona@teste.local', password: 'Senha-de-teste-123', name: 'Dona Arcade' },
      { 'x-setup-token': SETUP_TOKEN },
    );
    const me = await owner.call<{ workspaces: { id: string }[] }>('GET', '/v1/me');
    workspaceId = me.body.workspaces[0]!.id;
  });

  afterAll(async () => {
    await api?.close();
    await connection?.close();
    await database?.drop();
    await stripe?.close();
  });

  const billing = async () =>
    (await owner.call<Billing>('GET', `/v1/workspaces/${workspaceId}/billing`)).body;

  const send = (event: { body: string; headers: Record<string, string> }) =>
    owner.call<{ outcome: string }>('POST', '/v1/webhooks/stripe', event.body, event.headers);

  const post = (path: string, body: unknown) =>
    owner.call<{ url?: string }>('POST', `/v1/workspaces/${workspaceId}/billing/${path}`, body);

  let current: ReturnType<FakeStripe['subscribe']>;

  it('prices the checkout on the server and grants nothing on the way back', async () => {
    expect((await post('checkout', { planId: 'free' })).status).toBe(422);
    const reply = await post('checkout', { planId: 'pro', price: 'price_forjado', amount: 1 });
    expect(reply.status).toBe(200);
    expect(reply.body.url).toContain('https://checkout.example.test/');
    const call = stripe.calls.find((item) => item.path === '/v1/checkout/sessions')!;
    expect(call.form.get('line_items[0][price]')).toBe(PRICE_PRO);
    expect(call.form.get('client_reference_id')).toBe(workspaceId);
    expect(call.form.get('subscription_data[metadata][workspaceId]')).toBe(workspaceId);
    expect([...call.form.values()]).not.toContain('price_forjado');
    expect(await billing()).toMatchObject({ provider: 'stripe', plan: { id: 'free' }, subscription: null });
  });

  it('refuses notifications that are unsigned, forged or replayed later', async () => {
    current = stripe.subscribe(workspaceId);
    const object = { id: 'cs_test_1', subscription: current.id };
    const forged = stripe.event('checkout.session.completed', object, { secret: 'whsec_outro' });
    expect((await send(forged)).status).toBe(401);
    const stale = stripe.event('checkout.session.completed', object, {
      at: Math.floor(Date.now() / 1000) - 3600,
    });
    expect((await send(stale)).status).toBe(401);
    const unsigned = { body: forged.body, headers: {} };
    expect((await send(unsigned)).status).toBe(401);
    expect((await billing()).plan.id).toBe('free');
  });

  it('applies a repeated notification once', async () => {
    const event = stripe.event('checkout.session.completed', { id: 'cs_test_1', subscription: current.id });
    expect((await send(event)).body.outcome).toBe('processed');
    expect((await send(event)).body.outcome).toBe('duplicate');
    expect(await billing()).toMatchObject({ plan: { id: 'pro' }, subscription: { status: 'active' } });
    const audit = await connection.db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, 'billing.subscription'));
    expect(audit).toHaveLength(1);
  });

  it('follows the current state of the provider when notifications arrive out of order', async () => {
    const invoice = stripe.bill(current.id, 4900);
    const failed = stripe.event('invoice.payment_failed', {
      id: invoice.id,
      parent: { subscription_details: { subscription: current.id } },
    });
    const updated = stripe.event('customer.subscription.updated', { id: current.id });

    // By the time the older notifications are delivered, the payment has gone through.
    invoice.status = 'paid';
    const paid = stripe.event('invoice.paid', {
      id: invoice.id,
      parent: { subscription_details: { subscription: current.id } },
    });
    await send(paid);
    await send(failed);
    await send(updated);
    const view = await billing();
    expect(view).toMatchObject({ plan: { id: 'pro' }, subscription: { status: 'active' } });
    expect(view.invoices).toEqual([
      expect.objectContaining({ providerInvoiceId: invoice.id, status: 'paid' }),
    ]);
  });

  it('keeps the plan during the grace period and does not extend it on repeats', async () => {
    current.status = 'past_due';
    await send(stripe.event('customer.subscription.updated', { id: current.id }));
    const first = await billing();
    expect(first).toMatchObject({ plan: { id: 'pro' }, subscription: { status: 'past_due' } });
    await send(stripe.event('customer.subscription.updated', { id: current.id }));
    expect((await billing()).subscription!.graceUntil).toBe(first.subscription!.graceUntil);
    current.status = 'active';
    await send(stripe.event('customer.subscription.updated', { id: current.id }));
    expect((await billing()).subscription).toMatchObject({ status: 'active', graceUntil: null });
  });

  it('changes and cancels through the provider', async () => {
    expect((await post('checkout', { planId: 'team' })).status).not.toBe(200);
    expect((await post('change', { planId: 'team' })).status).toBe(204);
    expect(current.price).toBe(PRICE_TEAM);
    expect((await billing()).plan.id).toBe('team');
    expect((await post('cancel', { cancel: true })).status).toBe(204);
    expect(current.cancelAtPeriodEnd).toBe(true);
    expect(await billing()).toMatchObject({
      plan: { id: 'team' },
      subscription: { cancelAtPeriodEnd: true },
    });
    const portal = await post('portal', {});
    expect(portal.body.url).toBe('https://portal.example.test/session');
  });

  it('cancels a second subscription paid for the same workspace instead of switching to it', async () => {
    const before = await billing();
    const duplicate = stripe.subscribe(workspaceId, PRICE_PRO);
    await send(stripe.event('customer.subscription.created', { id: duplicate.id }));
    expect(duplicate.status).toBe('canceled');
    await send(stripe.event('customer.subscription.deleted', { id: duplicate.id }));
    expect(await billing()).toMatchObject({
      plan: { id: before.plan.id },
      subscription: before.subscription,
    });
    expect((await post('cancel', { cancel: false })).status).toBe(204);
    expect(current.cancelAtPeriodEnd).toBe(false);
  });

  it('accepts a new subscription once the previous one ended, and ignores late news of the old', async () => {
    current.status = 'canceled';
    await send(stripe.event('customer.subscription.deleted', { id: current.id }));
    expect(await billing()).toMatchObject({ plan: { id: 'free' }, subscription: { status: 'canceled' } });

    const next = stripe.subscribe(workspaceId, PRICE_PRO);
    await send(stripe.event('customer.subscription.created', { id: next.id }));
    await send(stripe.event('customer.subscription.updated', { id: current.id }));
    expect(await billing()).toMatchObject({ plan: { id: 'pro' }, subscription: { status: 'active' } });
  });
});
