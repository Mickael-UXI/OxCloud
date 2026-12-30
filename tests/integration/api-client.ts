/** A browser-like client for the API: keeps cookies and declares the panel origin. */
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { startApi } from '@oxcloud/api';
import { loadEnv } from '@oxcloud/config';
import { freePort, type Platform, REDIS_URL } from './harness.ts';

export const PANEL = 'http://localhost:3000';
export const SETUP_TOKEN = 'setup-token-for-tests-only-000000';
export const WEBHOOK_SECRET = 'webhook-secret-for-tests-only';

type ApiTarget = Pick<
  Platform,
  'databaseUrl' | 'masterKey' | 'runnerSecret' | 'runnerUrl' | 'prefix' | 'proxyPort' | 'portRange'
>;

export async function startTestApi(platform: ApiTarget, extra: Record<string, string> = {}) {
  const port = await freePort();
  const env = loadEnv({
    DATABASE_URL: platform.databaseUrl,
    REDIS_URL,
    OXCLOUD_MASTER_KEY: platform.masterKey,
    OXCLOUD_AUTH_SECRET: randomBytes(32).toString('hex'),
    OXCLOUD_RUNNER_SECRET: platform.runnerSecret,
    OXCLOUD_SETUP_TOKEN: SETUP_TOKEN,
    OXCLOUD_RESOURCE_PREFIX: platform.prefix,
    PANEL_URL: PANEL,
    API_URL: `http://127.0.0.1:${port}`,
    RUNNER_URL: platform.runnerUrl,
    APPS_HTTP_PORT: String(platform.proxyPort),
    APPS_LOOPBACK_PORT_START: String(platform.portRange.start),
    APPS_LOOPBACK_PORT_END: String(platform.portRange.end),
    GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...extra,
  });
  const api = await startApi(env);
  return { ...api, base: env.API_URL };
}

export type TestApi = Awaited<ReturnType<typeof startTestApi>>;

export interface Reply<T = Record<string, unknown>> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

export function createClient(api: TestApi) {
  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');

  async function call<T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply<T>> {
    const response = await fetch(`${api.base}${path}`, {
      method,
      headers: {
        origin: PANEL,
        ...(jar.size > 0 ? { cookie: cookie() } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      redirect: 'manual',
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const index = pair!.indexOf('=');
      jar.set(pair!.slice(0, index), pair!.slice(index + 1));
    }
    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('application/json');
    return {
      status: response.status,
      body: (json && text ? JSON.parse(text) : {}) as T,
      text,
      headers: response.headers,
    };
  }

  return { call, cookie, base: api.base };
}

export type Client = ReturnType<typeof createClient>;

/** A request to a published application through the proxy, choosing the host name. */
export function visit(port: number, host: string, path = '/versao') {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>(
    (resolve, reject) => {
      const outgoing = httpRequest(
        { host: '127.0.0.1', port, path, headers: { host }, timeout: 5000 },
        (response) => {
          let body = '';
          response.on('data', (chunk) => {
            body += chunk;
          });
          response.on('end', () =>
            resolve({ status: response.statusCode ?? 0, body, headers: response.headers }),
          );
        },
      );
      outgoing.on('timeout', () => outgoing.destroy(new Error('tempo esgotado')));
      outgoing.on('error', reject);
      outgoing.end();
    },
  );
}
