/** Data behind the panel screens: log periods, who looks after a project and operation. */
import { randomBytes } from 'node:crypto';
import { createDatabase, schema } from '@oxcloud/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, createClient, SETUP_TOKEN, startTestApi, type TestApi } from './api-client.ts';
import { createTestDatabase, freePort, probeServices } from './harness.ts';

const services = await probeServices();
const PASSWORD = 'senha-de-teste-bem-longa';
const MINUTE = 60_000;

describe.skipIf(!services.data)('panel data', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let connection: ReturnType<typeof createDatabase>;
  let api: TestApi;
  let owner: Client;
  let developer: Client;
  let workspaceId: string;
  let projectId: string;
  let appId: string;
  let environmentId: string;

  const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);

  beforeAll(async () => {
    database = await createTestDatabase();
    connection = createDatabase(database.url);
    api = await startTestApi({
      databaseUrl: database.url,
      masterKey: randomBytes(32).toString('base64'),
      runnerSecret: randomBytes(32).toString('hex'),
      runnerUrl: `http://127.0.0.1:${await freePort()}`,
      prefix: `oxt${randomBytes(3).toString('hex')}`,
      proxyPort: await freePort(),
      portRange: { start: 20_120, end: 20_139 },
    });
    owner = createClient(api);
    developer = createClient(api);
    await owner.call(
      'POST',
      '/v1/auth/sign-up/email',
      { email: 'dona@teste.local', password: PASSWORD, name: 'Dona Arcade' },
      { 'x-setup-token': SETUP_TOKEN },
    );
    const me = await owner.call<{ workspaces: { id: string }[] }>('GET', '/v1/me');
    workspaceId = me.body.workspaces[0]!.id;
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
        settings: {
          runtime: 'node',
          startCommand: 'node server.js',
          port: 3000,
          healthPath: '/healthz',
          cpuMillis: 250,
          memoryMb: 256,
        },
        deploy: false,
      },
    );
    appId = app.body.id;
    environmentId = app.body.environmentId;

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
  });

  afterAll(async () => {
    await api?.close();
    await connection?.close();
    await database?.drop();
  });

  it('returns only the log lines inside the asked period', async () => {
    await connection.db.insert(schema.logEntries).values(
      [120, 30, 1].map((minutes) => ({
        environmentId,
        applicationId: appId,
        source: 'runtime',
        stream: 'stdout',
        ts: ago(minutes),
        message: `linha de ${minutes} minutos atrás`,
      })),
    );
    const period = new URLSearchParams({ from: ago(60).toISOString(), to: ago(10).toISOString() });
    const reply = await owner.call<{ entries: { message: string }[] }>(
      'GET',
      `/v1/environments/${environmentId}/logs?${period}`,
    );
    expect(reply.status).toBe(200);
    expect(reply.body.entries.map((entry) => entry.message)).toEqual(['linha de 30 minutos atrás']);
  });

  it('says who looks after each project without exposing e-mail addresses', async () => {
    const reply = await developer.call<{
      items: { environments: number; people: { name: string; role: string }[] }[];
    }>('GET', `/v1/workspaces/${workspaceId}/projects`);
    expect(reply.body.items[0]!.environments).toBe(1);
    expect(reply.body.items[0]!.people).toEqual([
      { name: 'Dona Arcade', role: 'owner' },
      { name: 'Desenvolvedora', role: 'developer' },
    ]);
    expect(reply.text).not.toContain('@teste.local');
  });

  it('compares two versions by build time and by what each one used while live', async () => {
    const { deployments, deploymentSteps, metricSamples, environments, configRevisions } = schema;
    const [env] = await connection.db.select().from(environments).where(eq(environments.id, environmentId));
    const [revision] = await connection.db
      .select()
      .from(configRevisions)
      .where(eq(configRevisions.environmentId, environmentId));
    const publish = async (number: number, liveSince: number, buildSeconds: number) => {
      const [row] = await connection.db
        .insert(deployments)
        .values({
          environmentId,
          applicationId: appId,
          workspaceId: env!.workspaceId,
          number,
          revision: number,
          status: 'succeeded',
          trigger: 'manual',
          source: { kind: 'example', exampleId: 'api-placar', variant: 'v1' },
          configRevisionId: revision!.id,
          queuedAt: ago(liveSince + 5),
          startedAt: ago(liveSince + 4),
          finishedAt: ago(liveSince),
        })
        .returning();
      const started = ago(liveSince + 3);
      await connection.db.insert(deploymentSteps).values({
        deploymentId: row!.id,
        name: 'build',
        status: 'succeeded',
        startedAt: started,
        finishedAt: new Date(started.getTime() + buildSeconds * 1000),
      });
      return row!.id;
    };
    const older = await publish(1, 100, 40);
    const newer = await publish(2, 50, 90);
    const sample = (minutes: number, cpuPercent: number, peak: number) => ({
      environmentId,
      ts: ago(minutes),
      cpuPercent,
      memoryPeakBytes: peak,
    });
    await connection.db
      .insert(metricSamples)
      .values([sample(80, 10, 100), sample(30, 30, 150), sample(20, 50, 200)]);

    const reply = await owner.call<{
      from: { buildMs: number; usage: { cpuPercentAvg: number; memoryPeakBytes: number } | null };
      to: { buildMs: number; usage: { cpuPercentAvg: number; memoryPeakBytes: number } | null };
    }>('GET', `/v1/environments/${environmentId}/compare?from=${older}&to=${newer}`);
    expect(reply.body.from).toMatchObject({
      buildMs: 40_000,
      usage: { cpuPercentAvg: 10, memoryPeakBytes: 100 },
    });
    expect(reply.body.to).toMatchObject({
      buildMs: 90_000,
      usage: { cpuPercentAvg: 40, memoryPeakBytes: 200 },
    });
  });

  it('shows open failures and audited actions to the operator only', async () => {
    await connection.db.insert(schema.incidents).values({
      environmentId,
      kind: 'crash',
      message: 'O processo saiu com código 1.',
      recommendation: 'Confira os logs.',
    });
    expect((await developer.call('GET', '/v1/operator/overview')).status).toBe(403);
    await connection.db
      .update(schema.user)
      .set({ isOperator: true })
      .where(eq(schema.user.email, 'dona@teste.local'));
    const stopped = await owner.call('POST', `/v1/operator/environments/${environmentId}/stop`, {
      reason: 'Consumo fora do combinado',
    });
    expect(stopped.status).toBe(202);

    const overview = await owner.call<{
      failures: { workspace: string; app: string; message: string }[];
      actions: { action: string; actor: string; reason: string | null }[];
    }>('GET', '/v1/operator/overview');
    expect(overview.body.failures).toEqual([
      expect.objectContaining({ app: 'API de placar', message: 'O processo saiu com código 1.' }),
    ]);
    expect(overview.body.actions[0]).toMatchObject({
      action: 'operator.environment.stop',
      actor: 'Dona Arcade',
      reason: 'Consumo fora do combinado',
    });
  });
});
