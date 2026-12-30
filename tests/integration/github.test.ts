import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { schema } from '@oxcloud/db';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Client,
  createClient,
  SETUP_TOKEN,
  startTestApi,
  type TestApi,
  visit,
  WEBHOOK_SECRET,
} from './api-client.ts';
import {
  APP_ID,
  delivery,
  type FakeGitHub,
  FOREIGN_INSTALLATION_ID,
  INSTALLATION_ID,
  OAUTH_CODE,
  pushPayload,
  REPOSITORY,
  SERVICE_DIRECTORY,
  startFakeGitHub,
} from './fake-github.ts';
import { type Platform, probeServices, startPlatform, subscribe, waitFor } from './harness.ts';

const run = promisify(execFile);
const services = await probeServices();
const TERMINAL = ['succeeded', 'failed', 'canceled', 'superseded'];

interface Service {
  id: string;
  environmentId: string;
  deploymentId: string;
}

describe.skipIf(!services.data || !services.docker)('publicação pelo GitHub com provedor simulado', () => {
  let github: FakeGitHub;
  let platform: Platform;
  let api: TestApi;
  let owner: Client;
  let workspaceId: string;
  let projectId: string;
  let installationRowId: string;
  let main: Service;
  let mirror: Service;

  beforeAll(async () => {
    github = await startFakeGitHub();
    platform = await startPlatform({
      github: { appId: APP_ID, privateKey: github.privateKey, apiUrl: github.url },
    });
    api = await startTestApi(platform, {
      GITHUB_APP_ID: APP_ID,
      GITHUB_APP_SLUG: 'oxcloud-teste',
      GITHUB_APP_CLIENT_ID: 'client-id-for-tests',
      GITHUB_APP_CLIENT_SECRET: 'client-secret-for-tests',
      GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(github.privateKey).toString('base64'),
      GITHUB_API_URL: github.url,
      GITHUB_WEB_URL: github.url,
    });
    owner = createClient(api);
    await owner.call(
      'POST',
      '/v1/auth/sign-up/email',
      { email: 'dona@teste.local', password: 'Senha-de-teste-123', name: 'Dona Arcade' },
      { 'x-setup-token': SETUP_TOKEN },
    );
    const me = await owner.call<{ workspaces: { id: string }[] }>('GET', '/v1/me');
    workspaceId = me.body.workspaces[0]!.id;
    await subscribe(platform.db, workspaceId, 'pro');
    const project = await owner.call<{ id: string }>('POST', `/v1/workspaces/${workspaceId}/projects`, {
      name: 'Arcade',
    });
    projectId = project.body.id;
  });

  afterAll(async () => {
    await api?.close();
    await platform?.destroy();
    await github?.close();
  });

  const deploymentsOf = (environmentId: string) =>
    platform.db
      .select()
      .from(schema.deployments)
      .where(eq(schema.deployments.environmentId, environmentId))
      .orderBy(asc(schema.deployments.number));

  const finished = (deploymentId: string) =>
    waitFor(
      async () => {
        const [row] = await platform.db
          .select()
          .from(schema.deployments)
          .where(eq(schema.deployments.id, deploymentId));
        return row && TERMINAL.includes(row.status) ? row : null;
      },
      { label: `publicação ${deploymentId}` },
    );

  /** Waits until every delivery received so far has been handled by the worker. */
  const processed = () =>
    waitFor(
      async () => {
        const rows = await platform.db.select().from(schema.webhookDeliveries);
        return rows.every((row) => row.processedAt);
      },
      { label: 'processamento das entregas' },
    );

  async function send(event: string, payload: Record<string, unknown>, id?: string) {
    const signed = delivery(WEBHOOK_SECRET, event, payload, id);
    return owner.call<{ outcome: string }>('POST', '/v1/webhooks/github', signed.body, signed.headers);
  }

  async function served(service: Service) {
    const view = await owner.call<{ urls: { host: string } }>(
      'GET',
      `/v1/environments/${service.environmentId}`,
    );
    return visit(platform.proxyPort, new URL(view.body.urls.host).hostname);
  }

  it('links an installation only after the person proves access to it', async () => {
    const connect = async () => {
      const reply = await owner.call<{ url: string }>('POST', `/v1/workspaces/${workspaceId}/github/connect`);
      expect(reply.status).toBe(200);
      return new URL(reply.body.url).searchParams.get('state')!;
    };

    const forged = await connect();
    await owner.call('GET', `/v1/github/setup?installation_id=${FOREIGN_INSTALLATION_ID}&state=${forged}`);
    const refused = await owner.call('GET', `/v1/github/callback?code=${OAUTH_CODE}&state=${forged}`);
    expect(refused.status).toBe(403);

    const state = await connect();
    const toAuthorize = await owner.call(
      'GET',
      `/v1/github/setup?installation_id=${INSTALLATION_ID}&state=${state}`,
    );
    expect(toAuthorize.status).toBe(302);
    expect(toAuthorize.headers.get('location')).toContain(`${github.url}/login/oauth/authorize`);
    const done = await owner.call('GET', `/v1/github/callback?code=${OAUTH_CODE}&state=${state}`);
    expect(done.status).toBe(302);
    expect(done.headers.get('location')).toContain('github=conectado');
    const reused = await owner.call('GET', `/v1/github/callback?code=${OAUTH_CODE}&state=${state}`);
    expect(reused.status).toBe(400);

    const view = await owner.call<{ installations: { id: string; accountLogin: string }[] }>(
      'GET',
      `/v1/workspaces/${workspaceId}/github`,
    );
    expect(view.body.installations).toEqual([expect.objectContaining({ accountLogin: 'arcade-studio' })]);
    installationRowId = view.body.installations[0]!.id;
  });

  it('suggests a recipe from the files of the chosen directory', async () => {
    github.commit('v1', 'Primeira versão');
    const detect = (rootDir: string) =>
      owner.call<{ runtime: string | null; packageManager: string | null; startCommand: string | null }>(
        'GET',
        `/v1/workspaces/${workspaceId}/github/${installationRowId}/detect` +
          `?repo=${REPOSITORY}&branch=main&type=api&rootDir=${rootDir}`,
      );

    const found = await detect(SERVICE_DIRECTORY);
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({
      runtime: 'node',
      packageManager: 'npm',
      startCommand: 'node server.js',
    });
    const missing = await detect('pasta/que-nao-existe');
    expect(missing.status).toBe(200);
    expect(missing.body.runtime).toBeNull();
    expect((await detect('../fora')).status).toBe(422);
  });

  it('publishes two services of a private monorepo without leaking the clone token', async () => {
    github.commit('v1', 'Primeira versão');
    const base = `/v1/workspaces/${workspaceId}/github/${installationRowId}`;
    const repositories = await owner.call<{ repositories: { fullName: string; private: boolean }[] }>(
      'GET',
      `${base}/repositories`,
    );
    expect(repositories.body.repositories).toEqual([
      expect.objectContaining({ fullName: REPOSITORY, private: true }),
    ]);
    const branches = await owner.call<{ branches: string[] }>('GET', `${base}/branches?repo=${REPOSITORY}`);
    expect(branches.body.branches).toContain('main');
    const unmatched = await owner.call<{ branches: string[] }>(
      'GET',
      `${base}/branches?repo=${REPOSITORY}&query=nada-parecido`,
    );
    expect(unmatched.body.branches).toEqual([]);

    const create = async (name: string) => {
      const reply = await owner.call<Service>('POST', `/v1/projects/${projectId}/apps`, {
        name,
        type: 'api',
        source: {
          kind: 'github',
          installationId: installationRowId,
          repoFullName: REPOSITORY,
          branch: 'main',
          rootDir: SERVICE_DIRECTORY,
          autoDeploy: true,
        },
        settings: {
          runtime: 'node',
          startCommand: 'node server.js',
          port: 3000,
          healthPath: '/healthz',
          startupTimeoutSec: 20,
          cpuMillis: 100,
          memoryMb: 128,
        },
      });
      expect(reply.status).toBe(202);
      return reply.body;
    };
    main = await create('Placar principal');
    mirror = await create('Placar espelho');
    for (const service of [main, mirror]) {
      const first = await finished(service.deploymentId);
      expect(first.errorMessage).toBeNull();
      expect(first.status).toBe('succeeded');
    }
    expect((await served(main)).body).toContain('v1');

    const [artifact] = await platform.db
      .select()
      .from(schema.artifacts)
      .where(eq(schema.artifacts.environmentId, main.environmentId));
    const image = artifact!.imageId;
    const history = await run('docker', ['history', '--no-trunc', image]);
    const files = await run('docker', [
      'run',
      '--rm',
      '--network',
      'none',
      '--entrypoint',
      'sh',
      image,
      '-c',
      'env; ls -a /app; grep -r "ghs_" /app || true',
    ]);
    const logs = await platform.db.select({ message: schema.logEntries.message }).from(schema.logEntries);
    const everything = `${history.stdout}${files.stdout}${logs.map((row) => row.message).join('\n')}`;
    expect(github.installationTokens.size).toBeGreaterThan(0);
    for (const token of github.installationTokens) expect(everything).not.toContain(token);
    expect(files.stdout).not.toContain('ghs_');
  });

  it('rejects forged, oversized and unknown deliveries before doing any work', async () => {
    const sha = github.commit('v2', 'Versão que ninguém anunciou');
    const signed = delivery('another-secret', 'push', pushPayload(sha));
    const forged = await owner.call('POST', '/v1/webhooks/github', signed.body, signed.headers);
    expect(forged.status).toBe(401);

    const genuine = delivery(WEBHOOK_SECRET, 'push', pushPayload(sha));
    const tampered = genuine.body.replace(sha, '0'.repeat(40));
    const altered = await owner.call('POST', '/v1/webhooks/github', tampered, genuine.headers);
    expect(altered.status).toBe(401);

    const huge = await send('push', { padding: 'x'.repeat(6 * 1024 * 1024) });
    expect(huge.status).toBe(413);

    const unrelated = await send('issues', { action: 'opened' });
    expect(unrelated.body.outcome).toBe('ignored');

    expect(await platform.db.select().from(schema.webhookDeliveries)).toHaveLength(0);
    expect(await deploymentsOf(main.environmentId)).toHaveLength(1);
  });

  it('publishes once per eligible service, however often the delivery arrives', async () => {
    const elsewhere = github.commit('v2', 'Trabalho em outra branch', 'rascunho');
    expect((await send('push', pushPayload(elsewhere, 'rascunho'))).body.outcome).toBe('queued');
    await processed();
    expect(await deploymentsOf(main.environmentId)).toHaveLength(1);

    const sha = github.commit('v2', 'Versão 2 do placar');
    const id = 'entrega-repetida-0001';
    expect((await send('push', pushPayload(sha), id)).body.outcome).toBe('queued');
    expect((await send('push', pushPayload(sha), id)).body.outcome).toBe('duplicate');
    await processed();

    for (const service of [main, mirror]) {
      const rows = await deploymentsOf(service.environmentId);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({ trigger: 'push', source: expect.objectContaining({ commitSha: sha }) });
      expect((await finished(rows[1]!.id)).status).toBe('succeeded');
    }
    expect((await served(main)).body).toContain('v2');
  });

  it('keeps the newest commit when two pushes arrive close together', async () => {
    const before = (await deploymentsOf(main.environmentId)).length;
    const older = github.commit('v1', 'Push antigo');
    const release = github.hold(older);
    await send('push', pushPayload(older));
    await waitFor(async () => github.archives.includes(older), { label: 'download do commit antigo' });

    // The newer push lands while the older one is still downloading its code.
    const newer = github.commit('v2', 'Push novo');
    await send('push', pushPayload(newer));
    await processed();
    // A late redelivery about the older commit no longer matches the branch tip.
    await send('push', pushPayload(older));
    await processed();
    release();

    for (const service of [main, mirror]) {
      const rows = (await deploymentsOf(service.environmentId)).slice(before);
      expect(rows.map((row) => row.source.commitSha)).toEqual([older, newer]);
      expect((await finished(rows[1]!.id)).status).toBe('succeeded');
      expect((await finished(rows[0]!.id)).status).toBe('superseded');
      const [environment] = await platform.db
        .select()
        .from(schema.environments)
        .where(eq(schema.environments.id, service.environmentId));
      const [live] = await platform.db
        .select()
        .from(schema.releases)
        .where(eq(schema.releases.id, environment!.activeReleaseId!));
      expect(live!.deploymentId).toBe(rows[1]!.id);
    }
    expect((await served(main)).body).toContain('v2');
  });

  it('does not restart a service that was stopped by hand, nor use a suspended installation', async () => {
    const stopped = await owner.call('POST', `/v1/environments/${main.environmentId}/actions`, {
      action: 'stop',
    });
    expect(stopped.status).toBe(202);
    const before = (await deploymentsOf(main.environmentId)).length;
    const mirrored = (await deploymentsOf(mirror.environmentId)).length;
    const sha = github.commit('v1', 'Push com o serviço parado');
    await send('push', pushPayload(sha));
    await processed();
    expect(await deploymentsOf(main.environmentId)).toHaveLength(before);
    const rows = await deploymentsOf(mirror.environmentId);
    expect(rows).toHaveLength(mirrored + 1);
    expect((await finished(rows.at(-1)!.id)).status).toBe('succeeded');
    const notes = await platform.db
      .select({ message: schema.logEntries.message })
      .from(schema.logEntries)
      .where(
        and(
          eq(schema.logEntries.environmentId, main.environmentId),
          eq(schema.logEntries.source, 'platform'),
        ),
      );
    expect(notes.some((row) => row.message.includes('parada manualmente'))).toBe(true);

    await send('installation', { action: 'suspend', installation: { id: INSTALLATION_ID } });
    await processed();
    await send('push', pushPayload(github.commit('v2', 'Push após a suspensão')));
    await processed();
    expect(await deploymentsOf(mirror.environmentId)).toHaveLength(mirrored + 1);
    const blocked = await owner.call(
      'GET',
      `/v1/workspaces/${workspaceId}/github/${installationRowId}/repositories`,
    );
    expect(blocked.status).not.toBe(200);
  });
});
