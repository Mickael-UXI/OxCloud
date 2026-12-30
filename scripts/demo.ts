/**
 * Walks the whole journey over HTTP against a running "pnpm dev": publish v1,
 * publish a broken version (v1 must keep answering), publish v2 and go back to v1.
 * Exits with an error as soon as the public address answers an unexpected version.
 */
import { randomBytes } from 'node:crypto';
import { loadEnv } from '@oxcloud/config';
import { ask } from './lib/prompt.ts';

const env = loadEnv();
const APP_NAME = 'API de placar';
const PROJECT_NAME = 'Arcade';
const DEADLINE_MS = 10 * 60_000;
const cookies = new Map<string, string>();

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${env.API_URL}${path}`, {
    method,
    headers: {
      origin: env.PANEL_URL,
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair = ''] = line.split(';');
    const index = pair.indexOf('=');
    cookies.set(pair.slice(0, index), pair.slice(index + 1));
  }
  const text = await response.text();
  if (!response.ok) {
    const message = (JSON.parse(text || '{}') as { error?: { message?: string } }).error?.message;
    throw new ApiError(response.status, message ?? `${method} ${path} respondeu ${response.status}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

async function signIn() {
  const setup = await api<{ needsFirstAccount: boolean }>('GET', '/v1/setup');
  let email = process.env.OXCLOUD_DEMO_EMAIL;
  let password = process.env.OXCLOUD_DEMO_PASSWORD;
  if (setup.needsFirstAccount) {
    email ??= 'demo@oxcloud.local';
    const generated = password === undefined;
    password ??= randomBytes(18).toString('base64url');
    await api(
      'POST',
      '/v1/auth/sign-up/email',
      { email, password, name: 'Conta de demonstração' },
      { 'x-setup-token': env.OXCLOUD_SETUP_TOKEN ?? '' },
    );
    console.log(`Primeira conta criada: ${email}`);
    if (generated) {
      console.log(
        'Para entrar no painel com ela, use "Esqueci minha senha"; o link aparece na caixa de e-mail local.',
      );
    }
    return;
  }
  if (!email || !password) {
    if (!process.stdin.isTTY) {
      throw new Error('Defina OXCLOUD_DEMO_EMAIL e OXCLOUD_DEMO_PASSWORD com uma conta existente.');
    }
    email ??= await ask('E-mail da sua conta: ');
    password ??= await ask('Senha: ', { hidden: true });
  }
  await api('POST', '/v1/auth/sign-in/email', { email, password });
}

interface Deployment {
  id: string;
  number: number;
  status: string;
  errorMessage: string | null;
  releaseId: string | null;
  steps: { name: string; status: string; durationMs: number | null }[];
}

const FINAL = ['succeeded', 'failed', 'canceled', 'superseded'];

async function follow(id: string, expected: 'succeeded' | 'failed'): Promise<Deployment> {
  const deadline = Date.now() + DEADLINE_MS;
  let last = '';
  while (Date.now() < deadline) {
    const deployment = await api<Deployment>('GET', `/v1/deployments/${id}`);
    if (deployment.status !== last) {
      last = deployment.status;
      console.log(`    #${deployment.number} ${last}`);
    }
    if (FINAL.includes(deployment.status)) {
      const timings = deployment.steps
        .filter((step) => step.durationMs !== null)
        .map((step) => `${step.name} ${(step.durationMs! / 1000).toFixed(1)}s`)
        .join(', ');
      if (timings) console.log(`    etapas: ${timings}`);
      if (deployment.status !== expected) {
        throw new Error(
          `Esperado "${expected}", mas terminou "${deployment.status}": ${deployment.errorMessage}`,
        );
      }
      return deployment;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('A publicação não terminou no tempo esperado. O worker e o runner estão rodando?');
}

async function expectVersion(url: string, version: string) {
  const response = await fetch(`${url}/versao`, { signal: AbortSignal.timeout(10_000) });
  const answered = (await response.text()).trim();
  if (!response.ok || answered !== version) {
    throw new Error(
      `${url}/versao deveria responder ${version}, mas respondeu ${response.status} ${answered}`,
    );
  }
  console.log(`    ${url}/versao → ${answered}`);
}

async function main() {
  await api('GET', '/v1/health').catch(() => {
    throw new Error(`A API não respondeu em ${env.API_URL}. Rode "pnpm dev" em outro terminal.`);
  });
  await signIn();
  const me = await api<{ workspaces: { id: string; role: string }[] }>('GET', '/v1/me');
  const workspace = me.workspaces.find((item) => item.role !== 'viewer') ?? me.workspaces[0];
  if (!workspace) throw new Error('A conta não participa de nenhum workspace.');

  const projects = await api<{ items: { id: string; name: string }[] }>(
    'GET',
    `/v1/workspaces/${workspace.id}/projects`,
  );
  const project =
    projects.items.find((item) => item.name === PROJECT_NAME) ??
    (await api<{ id: string }>('POST', `/v1/workspaces/${workspace.id}/projects`, { name: PROJECT_NAME }));

  const catalog = await api<{ examples: { id: string; settings: Record<string, unknown> }[] }>(
    'GET',
    '/v1/catalog',
  );
  const example = catalog.examples.find((item) => item.id === 'api-placar')!;
  const existing = await api<{
    items: { id: string; name: string; environments: { id: string; name: string }[] }[];
  }>('GET', `/v1/projects/${project.id}/apps`);
  const found = existing.items.find((item) => item.name === APP_NAME);
  let environmentId = found?.environments.find((item) => item.name === 'production')?.id;
  let first: string;

  console.log('1. Publicando v1');
  if (environmentId) {
    first = (
      await api<{ id: string }>('POST', `/v1/environments/${environmentId}/deployments`, { variant: 'v1' })
    ).id;
  } else {
    const created = await api<{ environmentId: string; deploymentId: string | null; blocked: string | null }>(
      'POST',
      `/v1/projects/${project.id}/apps`,
      {
        name: APP_NAME,
        type: 'api',
        source: { kind: 'example', exampleId: 'api-placar', variant: 'v1' },
        settings: example.settings,
      },
    );
    if (!created.deploymentId) throw new Error(created.blocked ?? 'A publicação não foi iniciada.');
    environmentId = created.environmentId;
    first = created.deploymentId;
  }
  const v1 = await follow(first, 'succeeded');
  const view = await api<{ urls: { loopback: string; host: string } }>(
    'GET',
    `/v1/environments/${environmentId}`,
  );
  const url = view.urls.loopback;
  await expectVersion(url, 'v1');

  const publish = async (variant: string) =>
    (await api<{ id: string }>('POST', `/v1/environments/${environmentId}/deployments`, { variant })).id;

  console.log('2. Publicando uma versão com /healthz falhando');
  await follow(await publish('falha-saude'), 'failed');
  await expectVersion(url, 'v1');

  console.log('3. Publicando v2');
  await follow(await publish('v2'), 'succeeded');
  await expectVersion(url, 'v2');

  console.log('4. Revertendo para v1');
  const preview = await api<{ eligible: boolean; reason: string | null }>(
    'GET',
    `/v1/environments/${environmentId}/rollbacks/preview?releaseId=${v1.releaseId}`,
  );
  if (!preview.eligible) throw new Error(`A reversão foi recusada: ${preview.reason}`);
  const rollback = await api<{ id: string }>('POST', `/v1/environments/${environmentId}/rollbacks`, {
    releaseId: v1.releaseId,
  });
  await follow(rollback.id, 'succeeded');
  await expectVersion(url, 'v1');

  console.log(`\nJornada concluída. Endereços: ${view.urls.host} e ${url}`);
}

main().catch((error: unknown) => {
  console.error(`\nA demonstração falhou: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
