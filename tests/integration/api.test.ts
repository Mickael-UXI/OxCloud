import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sign } from '@octokit/webhooks-methods';
import { schema } from '@oxcloud/db';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { sweepLogs } from '../../apps/worker/src/retention.ts';
import {
  type Client,
  createClient,
  PANEL,
  SETUP_TOKEN,
  startTestApi,
  type TestApi,
  visit,
  WEBHOOK_SECRET,
} from './api-client.ts';
import { type Platform, probeServices, startPlatform, waitFor } from './harness.ts';

const services = await probeServices();
const PASSWORD = 'senha-de-teste-bem-longa';
const SECRET_VALUE = 'valor-secreto-que-nunca-pode-voltar-42';
const ROTATED_VALUE = 'segundo-valor-que-tambem-nao-volta-87';
const run = promisify(execFile);

interface Me {
  user: { id: string };
  workspaces: { id: string; role: string }[];
}
interface Deployment {
  id: string;
  status: string;
  errorMessage: string | null;
}
interface Environment {
  id: string;
  observedState: string;
  urls: { host: string; loopback: string };
  activeRelease: { id: string } | null;
  pendingChanges: unknown;
}

describe.skipIf(!services.data || !services.docker)('API with real services', () => {
  let platform: Platform;
  let api: TestApi;
  let owner: Client;
  let outsider: Client;
  let viewer: Client;
  let workspaceId: string;
  let projectId: string;
  let appId: string;
  let environmentId: string;
  let deploymentId: string;
  let hostName: string;
  let viewerUserId: string;

  const transcript: string[] = [];
  /** Keeps every response the owner receives, to prove secrets never come back. */
  const recording = async <T>(...args: Parameters<Client['call']>) => {
    const reply = await owner.call<T>(...args);
    transcript.push(reply.text);
    return reply;
  };

  const finished = (client: Client, id: string) =>
    waitFor(
      async () => {
        const { body } = await client.call<Deployment>('GET', `/v1/deployments/${id}`);
        return ['succeeded', 'failed', 'canceled', 'superseded'].includes(body.status) && body;
      },
      { label: `fim da publicação ${id}`, timeoutMs: 120_000 },
    );

  const environment = async () =>
    (await recording<Environment>('GET', `/v1/environments/${environmentId}`)).body;

  beforeAll(async () => {
    platform = await startPlatform();
    api = await startTestApi(platform);
    owner = createClient(api);
    outsider = createClient(api);
    viewer = createClient(api);
  });

  afterAll(async () => {
    await api?.close();
    await platform?.destroy();
  });

  it('creates the first account only with the setup token', async () => {
    const account = { email: 'dona@teste.local', password: PASSWORD, name: 'Dona Arcade' };
    const refused = await owner.call('POST', '/v1/auth/sign-up/email', account);
    expect(refused.status).toBe(403);
    const created = await owner.call('POST', '/v1/auth/sign-up/email', account, {
      'x-setup-token': SETUP_TOKEN,
    });
    expect(created.status).toBe(200);
    const me = await owner.call<Me>('GET', '/v1/me');
    expect(me.body.workspaces).toHaveLength(1);
    workspaceId = me.body.workspaces[0]!.id;

    const closed = await outsider.call('POST', '/v1/auth/sign-up/email', {
      email: 'intrusa@teste.local',
      password: PASSWORD,
      name: 'Sem convite',
    });
    expect(closed.status).toBe(403);
  });

  it('refuses writes from another origin and requests for another host', async () => {
    const forged = await owner.call(
      'POST',
      `/v1/workspaces/${workspaceId}/projects`,
      { name: 'Forjado' },
      { origin: 'http://site-malicioso.test' },
    );
    expect(forged.status).toBe(403);
    const rebound = await visit(Number(new URL(api.base).port), 'evil.test', '/v1/health');
    expect(rebound.status).toBe(421);
  });

  it('publishes the score API through the public contract', async () => {
    const project = await owner.call<{ id: string }>('POST', `/v1/workspaces/${workspaceId}/projects`, {
      name: 'Arcade',
    });
    expect(project.status).toBe(201);
    projectId = project.body.id;

    const request = {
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
    };
    const key = { 'idempotency-key': 'criar-placar-0001' };
    const created = await recording<{ id: string; environmentId: string; deploymentId: string }>(
      'POST',
      `/v1/projects/${projectId}/apps`,
      request,
      key,
    );
    expect(created.status).toBe(202);
    ({ id: appId, environmentId, deploymentId } = created.body);
    const repeated = await owner.call<{ id: string }>('POST', `/v1/projects/${projectId}/apps`, request, key);
    expect(repeated.body.id).toBe(appId);

    const done = await finished(owner, deploymentId);
    expect(done.errorMessage).toBeNull();
    expect(done.status).toBe('succeeded');
    const view = await environment();
    hostName = new URL(view.urls.host).hostname;
    const answer = await visit(platform.proxyPort, hostName);
    expect(answer.status).toBe(200);
    expect(answer.body).toContain('v1');
  });

  it('stores secrets without ever returning them', async () => {
    const saved = await recording('PATCH', `/v1/environments/${environmentId}/variables`, {
      set: [{ key: 'CHAVE_DO_PLACAR', value: SECRET_VALUE }],
      remove: [],
    });
    expect(saved.status).toBe(200);
    const list = await recording<{ items: { key: string; value: string | null }[] }>(
      'GET',
      `/v1/environments/${environmentId}/variables`,
    );
    expect(list.body.items).toEqual([expect.objectContaining({ key: 'CHAVE_DO_PLACAR', value: null })]);

    const pasted = `CHAVE_DO_PLACAR=${SECRET_VALUE}\nNOVA=outra\nPORT=1\n1ERRADA=x\n`;
    const preview = await recording<{ entries: { key: string; conflict: boolean }[]; problems: unknown[] }>(
      'POST',
      `/v1/environments/${environmentId}/variables/preview`,
      { content: pasted },
    );
    expect(preview.body.entries.find((entry) => entry.key === 'CHAVE_DO_PLACAR')?.conflict).toBe(true);
    expect(preview.body.problems.length).toBeGreaterThan(0);
    await recording('POST', `/v1/environments/${environmentId}/variables/import`, {
      content: 'NOVA=outra\n',
    });

    const view = await environment();
    expect(view.pendingChanges).not.toBeNull();
    const applied = await recording<{ id: string; requiresBuild: boolean }>(
      'POST',
      `/v1/environments/${environmentId}/apply`,
    );
    expect(applied.status).toBe(202);
    expect(applied.body.requiresBuild).toBe(false);
    expect((await finished(owner, applied.body.id)).status).toBe('succeeded');
    await recording('GET', `/v1/deployments/${applied.body.id}`);
    await recording('GET', `/v1/workspaces/${workspaceId}/audit`);
    await recording('GET', `/v1/environments/${environmentId}/timeline`);
    await recording('GET', `/v1/environments/${environmentId}/logs?limit=1000`);
    expect(transcript.join('\n')).not.toContain(SECRET_VALUE);
  });

  it('never brings back a value that was rotated or removed, even on rollback', async () => {
    const releases = async () =>
      (
        await owner.call<{ items: { id: string; active: boolean }[] }>(
          'GET',
          `/v1/environments/${environmentId}/releases`,
        )
      ).body.items;
    const withFirstValue = (await releases()).find((release) => release.active)!;
    const apply = async (change: { set: unknown[]; remove: string[] }) => {
      expect((await recording('PATCH', `/v1/environments/${environmentId}/variables`, change)).status).toBe(
        200,
      );
      const applied = await recording<{ id: string }>('POST', `/v1/environments/${environmentId}/apply`);
      expect((await finished(owner, applied.body.id)).status).toBe('succeeded');
    };
    const runningEnvironment = async () => {
      const [instance] = await platform.worker.ctx.runner.list(environmentId);
      const { stdout } = await run('docker', ['inspect', '--format', '{{json .Config.Env}}', instance!.name]);
      return stdout;
    };

    await apply({ set: [{ key: 'CHAVE_DO_PLACAR', value: ROTATED_VALUE }], remove: [] });
    expect(await runningEnvironment()).toContain(ROTATED_VALUE);
    expect(await runningEnvironment()).not.toContain(SECRET_VALUE);
    await apply({ set: [], remove: ['CHAVE_DO_PLACAR'] });

    const rollback = () =>
      recording<{ id: string }>('POST', `/v1/environments/${environmentId}/rollbacks`, {
        releaseId: withFirstValue.id,
      });
    // The earlier version needs the variable, and the removed value is not brought back.
    expect((await rollback()).status).toBe(409);
    await apply({ set: [{ key: 'CHAVE_DO_PLACAR', value: ROTATED_VALUE }], remove: [] });
    await apply({ set: [{ key: 'OUTRA_VARIAVEL', value: 'sem-segredo' }], remove: [] });

    const reverted = await rollback();
    expect(reverted.status).toBe(202);
    expect((await finished(owner, reverted.body.id)).status).toBe('succeeded');
    const env = await runningEnvironment();
    expect(env).toContain(ROTATED_VALUE);
    expect(env).not.toContain(SECRET_VALUE);

    await recording('GET', `/v1/workspaces/${workspaceId}/audit`);
    await recording('GET', `/v1/environments/${environmentId}/logs?limit=1000`);
    expect(transcript.join('\n')).not.toContain(SECRET_VALUE);
    expect(transcript.join('\n')).not.toContain(ROTATED_VALUE);
  });

  it('finds a request id in the logs and resumes the live stream without repeats', async () => {
    const answer = await visit(platform.proxyPort, hostName);
    const requestId = String(answer.headers['x-request-id']);
    expect(requestId).toBeTruthy();
    await waitFor(
      async () => {
        const { body } = await owner.call<{ entries: unknown[] }>(
          'GET',
          `/v1/environments/${environmentId}/logs?search=${requestId}`,
        );
        return body.entries.length > 0;
      },
      { label: 'linha de log com o identificador' },
    );

    const readIds = async (after: number, until: number) => {
      const controller = new AbortController();
      const response = await fetch(`${api.base}/v1/environments/${environmentId}/logs/stream`, {
        headers: { cookie: owner.cookie(), 'last-event-id': String(after) },
        signal: controller.signal,
      });
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const ids: number[] = [];
      let buffer = '';
      const decoder = new TextDecoder();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        for await (const chunk of response.body!) {
          buffer += decoder.decode(chunk, { stream: true });
          ids.length = 0;
          for (const match of buffer.matchAll(/^id: (\d+)$/gm)) ids.push(Number(match[1]));
          if (ids.length >= until) break;
        }
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
      return ids;
    };

    const first = await readIds(0, 3);
    expect(first.length).toBeGreaterThanOrEqual(3);
    await visit(platform.proxyPort, hostName);
    const resumed = await readIds(first.at(-1)!, 1);
    expect(resumed.length).toBeGreaterThan(0);
    expect(Math.min(...resumed)).toBeGreaterThan(first.at(-1)!);
    expect(new Set(resumed).size).toBe(resumed.length);
  });

  it('says when part of the history is gone instead of leaving a silent hole', async () => {
    const stored = () =>
      platform.db
        .select({ id: schema.logEntries.id })
        .from(schema.logEntries)
        .where(eq(schema.logEntries.environmentId, environmentId))
        .orderBy(asc(schema.logEntries.id));
    const before = await stored();
    expect(before.length).toBeGreaterThan(3);
    const reader = before[0]!.id;
    const aged = before.slice(0, 3).map((row) => row.id);
    // Older than any plan keeps, so the retention job removes exactly these lines.
    await platform.db
      .update(schema.logEntries)
      .set({ ts: new Date(0) })
      .where(inArray(schema.logEntries.id, aged));
    await sweepLogs(platform.worker.ctx);
    expect((await stored()).map((row) => row.id)).not.toContain(aged.at(-1));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    let received = '';
    try {
      const response = await fetch(`${api.base}/v1/environments/${environmentId}/logs/stream`, {
        headers: { cookie: owner.cookie(), 'last-event-id': String(reader) },
        signal: controller.signal,
      });
      const decoder = new TextDecoder();
      for await (const chunk of response.body!) {
        received += decoder.decode(chunk, { stream: true });
        if (received.includes('event: ready')) break;
      }
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    expect(received).toContain('event: gap');
    expect(received).toContain(`"purgedUpTo":${aged.at(-1)}`);
  });

  it('hides everything from another workspace', async () => {
    api.ctx.env.OXCLOUD_ALLOW_SIGNUP = true;
    const signup = await outsider.call('POST', '/v1/auth/sign-up/email', {
      email: 'outra@teste.local',
      password: PASSWORD,
      name: 'Outra Equipe',
    });
    api.ctx.env.OXCLOUD_ALLOW_SIGNUP = false;
    expect(signup.status).toBe(200);

    const probes: [string, string, unknown?][] = [
      ['GET', `/v1/projects/${projectId}/apps`],
      ['GET', `/v1/apps/${appId}`],
      ['GET', `/v1/environments/${environmentId}`],
      ['GET', `/v1/deployments/${deploymentId}`],
      ['GET', `/v1/environments/${environmentId}/deployments`],
      ['POST', `/v1/environments/${environmentId}/deployments`, {}],
      ['GET', `/v1/environments/${environmentId}/logs`],
      ['GET', `/v1/environments/${environmentId}/logs/export`],
      ['GET', `/v1/environments/${environmentId}/logs/stream`],
      ['GET', `/v1/environments/${environmentId}/variables`],
      ['GET', `/v1/environments/${environmentId}/metrics`],
      ['GET', `/v1/workspaces/${workspaceId}/billing`],
      ['POST', `/v1/environments/${environmentId}/actions`, { action: 'stop' }],
      ['POST', `/v1/environments/${environmentId}/terminal-sessions`],
    ];
    for (const [method, path, body] of probes) {
      const reply = await outsider.call(method, path, body);
      expect(reply.status, `${method} ${path}`).toBe(404);
    }
    const anonymous = await createClient(api).call('GET', `/v1/environments/${environmentId}`);
    expect(anonymous.status).toBe(401);
  });

  it('lets a viewer read without changing, seeing logs or opening a terminal', async () => {
    const invitation = await owner.call<{ link: string }>(
      'POST',
      `/v1/workspaces/${workspaceId}/invitations`,
      {
        email: 'leitura@teste.local',
        role: 'viewer',
        projectIds: [projectId],
      },
    );
    expect(invitation.status).toBe(201);
    const token = new URL(invitation.body.link).searchParams.get('token')!;
    const signup = await viewer.call(
      'POST',
      '/v1/auth/sign-up/email',
      { email: 'leitura@teste.local', password: PASSWORD, name: 'Só Leitura' },
      { 'x-invitation-token': token },
    );
    expect(signup.status).toBe(200);
    expect((await viewer.call('POST', '/v1/invitations/accept', { token })).status).toBeLessThan(300);
    viewerUserId = (await viewer.call<Me>('GET', '/v1/me')).body.user.id;

    expect((await viewer.call('GET', `/v1/environments/${environmentId}`)).status).toBe(200);
    const denied: [string, string, unknown?][] = [
      ['POST', `/v1/environments/${environmentId}/deployments`, {}],
      ['POST', `/v1/environments/${environmentId}/actions`, { action: 'stop' }],
      [
        'PATCH',
        `/v1/environments/${environmentId}/variables`,
        { set: [{ key: 'X', value: '1' }], remove: [] },
      ],
      ['POST', `/v1/environments/${environmentId}/terminal-sessions`],
      ['GET', `/v1/environments/${environmentId}/logs`],
      ['DELETE', `/v1/apps/${appId}`, { confirmName: 'API de placar' }],
    ];
    for (const [method, path, body] of denied) {
      const reply = await viewer.call(method, path, body);
      expect(reply.status, `${method} ${path}`).toBe(403);
    }
  });

  it('opens an unprivileged terminal once per token and closes it when access is withdrawn', async () => {
    const promoted = await owner.call('PATCH', `/v1/workspaces/${workspaceId}/members/${viewerUserId}`, {
      role: 'admin',
    });
    expect(promoted.status).toBeLessThan(300);
    const issued = await viewer.call<{ token: string }>(
      'POST',
      `/v1/environments/${environmentId}/terminal-sessions`,
    );
    expect(issued.status).toBe(201);

    const open = (token: string, origin = PANEL) => {
      const socket = new WebSocket(`${api.base.replace('http', 'ws')}/v1/terminal?token=${token}`, {
        headers: { origin, cookie: viewer.cookie() },
      });
      const messages: { type: string; data?: string; reason?: string }[] = [];
      socket.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
      const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()));
      return { socket, messages, closed };
    };

    const wrongOrigin = open(issued.body.token, 'http://site-malicioso.test');
    await wrongOrigin.closed;
    expect(wrongOrigin.messages.map((message) => message.type)).toEqual(['unavailable']);

    const session = open(issued.body.token);
    await waitFor(async () => session.messages.some((message) => message.type === 'ready'), {
      label: 'shell pronto',
      timeoutMs: 20_000,
    });
    session.socket.send(JSON.stringify({ type: 'input', data: 'echo "uid=$(id -u)"\n' }));
    const output = () => session.messages.map((message) => message.data ?? '').join('');
    await waitFor(async () => /uid=\d+/.test(output()), { label: 'saída do comando', timeoutMs: 20_000 });
    expect(Number(/uid=(\d+)/.exec(output())![1])).toBeGreaterThan(0);

    const reused = open(issued.body.token);
    await reused.closed;
    expect(reused.messages.map((message) => message.type)).toEqual(['unavailable']);

    const removed = await owner.call('DELETE', `/v1/workspaces/${workspaceId}/members/${viewerUserId}`);
    expect(removed.status).toBeLessThan(300);
    await session.closed;
    expect(session.messages.at(-1)).toMatchObject({ type: 'closed', reason: 'revoked' });
    expect((await viewer.call('GET', `/v1/environments/${environmentId}`)).status).toBe(404);
  });

  it('accepts signed repository notifications once', async () => {
    const payload = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'a'.repeat(40),
      installation: { id: 1 },
    });
    const send = (signature: string, delivery: string) =>
      owner.call<{ outcome: string }>('POST', '/v1/webhooks/github', payload, {
        'x-hub-signature-256': signature,
        'x-github-delivery': delivery,
        'x-github-event': 'push',
      });
    expect((await send(await sign('outro-segredo', payload), 'entrega-1')).status).toBe(401);
    const signature = await sign(WEBHOOK_SECRET, payload);
    expect((await send(signature, 'entrega-1')).body.outcome).toBe('queued');
    expect((await send(signature, 'entrega-1')).body.outcome).toBe('duplicate');
  });

  it('routes a custom domain only after ownership is verified', async () => {
    const hostname = 'placar.exemplo.test';
    const added = await owner.call<{ id: string; status: string }>(
      'POST',
      `/v1/environments/${environmentId}/domains`,
      { hostname },
    );
    expect(added.status).toBe(201);
    const early = await owner.call<{ status: string }>('POST', `/v1/domains/${added.body.id}/verify`);
    expect(early.body.status).toBe('pending');
    expect((await visit(platform.proxyPort, hostname)).body).not.toContain('v1');

    await owner.call('POST', `/v1/domains/${added.body.id}/simulate`);
    const verified = await owner.call<{ status: string; tls: string }>(
      'POST',
      `/v1/domains/${added.body.id}/verify`,
    );
    expect(verified.body).toMatchObject({ status: 'active', tls: 'not_configured' });
    await waitFor(async () => (await visit(platform.proxyPort, hostname)).body.includes('v1'), {
      label: 'domínio roteado',
      timeoutMs: 30_000,
    });

    const staging = await owner.call<{ id: string }>('POST', `/v1/apps/${appId}/environments`, {
      name: 'staging',
    });
    expect(staging.status).toBe(201);
    const claimed = await owner.call('POST', `/v1/environments/${staging.body.id}/domains`, { hostname });
    expect(claimed.status).toBe(409);

    await owner.call('DELETE', `/v1/domains/${added.body.id}`);
    await waitFor(async () => !(await visit(platform.proxyPort, hostname)).body.includes('v1'), {
      label: 'domínio removido',
      timeoutMs: 30_000,
    });
  });

  it('keeps the plan limit when two services compete for the last slot', async () => {
    const me = await outsider.call<Me>('GET', '/v1/me');
    const own = me.body.workspaces[0]!.id;
    const project = await outsider.call<{ id: string }>('POST', `/v1/workspaces/${own}/projects`, {
      name: 'Corrida',
    });
    const create = (name: string) =>
      outsider.call<{ environmentId: string; deploymentId: string | null; blocked: string | null }>(
        'POST',
        `/v1/projects/${project.body.id}/apps`,
        {
          name,
          type: 'site',
          source: { kind: 'example', exampleId: 'site-arcade', variant: 'v1' },
          settings: { runtime: 'static', port: 8080, healthPath: '/', cpuMillis: 100, memoryMb: 64 },
        },
      );
    const [first, second] = await Promise.all([create('Primeiro'), create('Segundo')]);
    const accepted = [first, second].filter((reply) => reply.body.deploymentId);
    const refused = [first, second].filter((reply) => reply.body.blocked);
    expect(accepted).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((await finished(outsider, accepted[0]!.body.deploymentId!)).status).toBe('succeeded');

    // With the plan full, the running service can still be replaced by a new version.
    const again = await outsider.call<{ id: string }>(
      'POST',
      `/v1/environments/${accepted[0]!.body.environmentId}/deployments`,
      {},
    );
    expect(again.status).toBe(202);
    expect((await finished(outsider, again.body.id)).status).toBe('succeeded');
  });

  it('runs the simulated subscription through repeated and late events', async () => {
    const billing = () =>
      owner.call<{ provider: string; plan: { id: string }; subscription: { status: string } | null }>(
        'GET',
        `/v1/workspaces/${workspaceId}/billing`,
      );
    expect((await billing()).body).toMatchObject({ provider: 'simulation', plan: { id: 'free' } });
    const checkout = await owner.call<{ url: string }>(
      'POST',
      `/v1/workspaces/${workspaceId}/billing/checkout`,
      {
        planId: 'pro',
      },
    );
    const sessionId = new URL(checkout.body.url).searchParams.get('sessao')!;
    const simulate = (action: string) =>
      owner.call('POST', `/v1/workspaces/${workspaceId}/billing/simulation`, { action, sessionId });

    expect((await billing()).body.plan.id).toBe('free');
    expect((await simulate('confirm_payment')).status).toBe(204);
    expect((await simulate('confirm_payment')).status).toBe(409);
    expect((await billing()).body).toMatchObject({ plan: { id: 'pro' }, subscription: { status: 'active' } });
    await simulate('fail_payment');
    expect((await billing()).body).toMatchObject({
      plan: { id: 'pro' },
      subscription: { status: 'past_due' },
    });
    await simulate('recover_payment');
    await owner.call('POST', `/v1/workspaces/${workspaceId}/billing/cancel`, { cancel: true });
    expect((await billing()).body.plan.id).toBe('pro');
    await simulate('end_period');
    expect((await billing()).body).toMatchObject({
      plan: { id: 'free' },
      subscription: { status: 'canceled' },
    });
  });

  it('reports metrics with explicit gaps', async () => {
    const reply = await waitFor(
      async () => {
        await visit(platform.proxyPort, hostName);
        const { body } = await owner.call<{
          collectorOnline: boolean;
          points: { memoryBytes: number | null; httpRequests: number | null }[];
        }>('GET', `/v1/environments/${environmentId}/metrics?range=15m`);
        const measured = body.points.some((point) => point.memoryBytes !== null);
        const served = body.points.some((point) => (point.httpRequests ?? 0) > 0);
        return measured && served && body;
      },
      { label: 'primeiras métricas', timeoutMs: 45_000, intervalMs: 2000 },
    );
    expect(reply.collectorOnline).toBe(true);
    expect(reply.points.some((point) => point.memoryBytes === null)).toBe(true);
  });

  it('publishes an OpenAPI description', async () => {
    const reply = await owner.call<{ paths: Record<string, unknown> }>('GET', '/v1/openapi.json');
    expect(reply.status).toBe(200);
    expect(Object.keys(reply.body.paths)).toEqual(
      expect.arrayContaining(['/v1/environments/{id}/deployments', '/v1/environments/{id}/rollbacks']),
    );
  });
});
