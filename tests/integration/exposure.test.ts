/** What a developer without production access, or a caller from outside, can reach. */
import { randomBytes, randomUUID } from 'node:crypto';
import { sign } from '@octokit/webhooks-methods';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Client,
  createClient,
  SETUP_TOKEN,
  startTestApi,
  type TestApi,
  WEBHOOK_SECRET,
} from './api-client.ts';
import { createTestDatabase, freePort, probeServices } from './harness.ts';

const services = await probeServices();
const PASSWORD = 'senha-de-teste-bem-longa';

describe.skipIf(!services.data)('acesso restrito à produção e a chamadas de fora', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let api: TestApi;
  let owner: Client;
  let developer: Client;
  let developerId: string;
  let projectId: string;
  let appId: string;
  let productionId: string;

  const target = async () => ({
    databaseUrl: database.url,
    masterKey: randomBytes(32).toString('base64'),
    runnerSecret: randomBytes(32).toString('hex'),
    runnerUrl: `http://127.0.0.1:${await freePort()}`,
    prefix: `oxt${randomBytes(3).toString('hex')}`,
    proxyPort: await freePort(),
    portRange: { start: 20_100, end: 20_119 },
  });

  const settings = {
    runtime: 'node',
    startCommand: 'node server.js',
    port: 3000,
    healthPath: '/healthz',
    cpuMillis: 250,
    memoryMb: 256,
  };

  const grant = (values: Record<string, boolean>) =>
    owner.call('PUT', `/v1/projects/${projectId}/grants`, { userId: developerId, ...values });

  beforeAll(async () => {
    database = await createTestDatabase();
    api = await startTestApi(await target());
    owner = createClient(api);
    developer = createClient(api);
    await owner.call(
      'POST',
      '/v1/auth/sign-up/email',
      { email: 'dona@teste.local', password: PASSWORD, name: 'Dona Arcade' },
      { 'x-setup-token': SETUP_TOKEN },
    );
    const me = await owner.call<{ workspaces: { id: string }[] }>('GET', '/v1/me');
    const workspaceId = me.body.workspaces[0]!.id;
    const project = await owner.call<{ id: string }>('POST', `/v1/workspaces/${workspaceId}/projects`, {
      name: 'Arcade',
    });
    projectId = project.body.id;
    const app = await owner.call<{ id: string; environmentId: string }>(
      'POST',
      `/v1/projects/${projectId}/apps`,
      {
        name: 'API de placar',
        type: 'api',
        source: { kind: 'example', exampleId: 'api-placar', variant: 'v1' },
        settings,
        deploy: false,
      },
    );
    appId = app.body.id;
    productionId = app.body.environmentId;

    const invitation = await owner.call<{ link: string }>(
      'POST',
      `/v1/workspaces/${workspaceId}/invitations`,
      { email: 'dev@teste.local', role: 'developer', projectIds: [projectId] },
    );
    const token = new URL(invitation.body.link).searchParams.get('token')!;
    await developer.call(
      'POST',
      '/v1/auth/sign-up/email',
      { email: 'dev@teste.local', password: PASSWORD, name: 'Desenvolvedora' },
      { 'x-invitation-token': token },
    );
    await developer.call('POST', '/v1/invitations/accept', { token });
    developerId = (await developer.call<{ user: { id: string } }>('GET', '/v1/me')).body.user.id;
    await grant({ canDeployProduction: false, canManageSecrets: true });
  });

  afterAll(async () => {
    await api?.close();
    await database?.drop();
  });

  const variables = (environmentId: string) =>
    developer.call('PATCH', `/v1/environments/${environmentId}/variables`, {
      set: [{ key: 'NODE_OPTIONS', value: '--no-warnings' }],
      remove: [],
    });

  it('não deixa mudar o que roda em produção sem a permissão de publicar nela', async () => {
    const configure = await developer.call('PATCH', `/v1/environments/${productionId}/settings`, {
      ...settings,
      startCommand: 'node outro.js',
    });
    expect(configure.status, 'configuração').toBe(403);
    const policy = await developer.call('PATCH', `/v1/environments/${productionId}/policy`, {
      branch: 'minha-branch',
    });
    expect(policy.status, 'branch publicada').toBe(403);
    expect((await variables(productionId)).status, 'variáveis').toBe(403);
    const view = await developer.call<{ permissions: { configure: boolean; secrets: boolean } }>(
      'GET',
      `/v1/environments/${productionId}`,
    );
    expect(view.body.permissions).toMatchObject({ configure: false, secrets: false });
  });

  it('deixa configurar a homologação e libera a produção quando a permissão é dada', async () => {
    const staging = await developer.call<{ id: string }>('POST', `/v1/apps/${appId}/environments`, {
      name: 'staging',
    });
    expect(staging.status).toBe(201);
    const own = await developer.call('PATCH', `/v1/environments/${staging.body.id}/settings`, {
      ...settings,
      memoryMb: 128,
    });
    expect(own.status).toBe(200);
    expect((await variables(staging.body.id)).status).toBe(200);

    await grant({ canDeployProduction: true, canManageSecrets: true });
    const allowed = await developer.call('PATCH', `/v1/environments/${productionId}/settings`, {
      ...settings,
      memoryMb: 128,
    });
    expect(allowed.status).toBe(200);
  });

  it('só oferece a caixa de e-mail local a quem está na própria máquina', async () => {
    const local = new URL(api.base).host;
    const read = (headers: Record<string, string>) =>
      api.app.inject({ method: 'GET', url: '/v1/dev/emails', headers });
    expect((await read({ host: local })).statusCode).toBe(200);
    expect((await read({ host: local, 'x-forwarded-for': '203.0.113.7' })).statusCode).toBe(404);

    const port = await freePort();
    const exposed = await startTestApi(await target(), { API_URL: `http://oxcloud.exemplo.test:${port}` });
    try {
      const outside = await exposed.app.inject({
        method: 'GET',
        url: '/v1/dev/emails',
        headers: { host: `oxcloud.exemplo.test:${port}` },
      });
      expect(outside.statusCode).toBe(404);
    } finally {
      await exposed.close();
    }
  });

  it('aceita notificações assinadas em outro endereço, e nada mais', async () => {
    const payload = JSON.stringify({ zen: 'ping' });
    const delivery = await api.app.inject({
      method: 'POST',
      url: '/v1/webhooks/github',
      headers: {
        host: 'tunel.exemplo.test',
        'content-type': 'application/json',
        'x-github-event': 'ping',
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256': await sign(WEBHOOK_SECRET, payload),
      },
      payload,
    });
    expect(delivery.statusCode).toBeLessThan(300);
    const page = await api.app.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { host: 'tunel.exemplo.test' },
    });
    expect(page.statusCode).toBe(421);
  });

  it('explica em português o que há de errado nos dados enviados', async () => {
    const short = await owner.call<{ error: { message: string } }>('POST', '/v1/invitations/preview', {
      token: 'curto',
    });
    expect(short.status).toBe(422);
    expect(short.body.error.message).toBe('Use pelo menos 20 caracteres.');
    const missing = await owner.call<{ error: { message: string } }>('POST', '/v1/invitations/preview', {});
    expect(missing.body.error.message).toBe('Preencha este campo.');
  });
});
