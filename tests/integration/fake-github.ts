/**
 * A local stand-in for the parts of GitHub the platform calls: App authentication,
 * the installation and OAuth flow, repository listing and commit archives. It checks
 * signatures and tokens the way GitHub does, with keys made for one test run.
 */
import { execFile } from 'node:child_process';
import { createHmac, createVerify, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const examples = fileURLToPath(new URL('../../examples', import.meta.url));

export const APP_ID = '424242';
export const INSTALLATION_ID = 7_700_001;
export const FOREIGN_INSTALLATION_ID = 7_700_999;
export const REPOSITORY = 'arcade-studio/servicos';
export const SERVICE_DIRECTORY = 'services/placar';
export const OAUTH_CODE = 'oauth-code-for-tests';

export type Variant = 'v1' | 'v2' | 'falha-saude';

export async function startFakeGitHub() {
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const workspace = await mkdtemp(join(tmpdir(), 'fake-github-'));
  const commits = new Map<string, { variant: Variant; message: string }>();
  const branches = new Map<string, string>();
  const installationTokens = new Set<string>();
  const userToken = `ghu_${randomBytes(12).toString('hex')}`;
  const held = new Map<string, Promise<void>>();
  const archives: string[] = [];

  async function archive(sha: string): Promise<Buffer> {
    const commit = commits.get(sha)!;
    // GitHub wraps every archive in one directory named after the commit.
    const top = `arcade-studio-servicos-${sha.slice(0, 7)}`;
    const stage = await mkdtemp(join(workspace, 'archive-'));
    const service = join(stage, top, SERVICE_DIRECTORY);
    const source = join(examples, 'api-placar');
    await mkdir(service, { recursive: true });
    await cp(source, service, {
      recursive: true,
      filter: (path) => !path.startsWith(join(source, 'variants')),
    });
    if (commit.variant !== 'v1') {
      await cp(join(source, 'variants', commit.variant), service, { recursive: true });
    }
    const file = join(stage, 'archive.tar.gz');
    await run('tar', ['-czf', file, '-C', stage, top]);
    const content = await readFile(file);
    await rm(stage, { recursive: true, force: true });
    return content;
  }

  const validAppToken = (token: string) => {
    const [header, payload, signature] = token.split('.');
    if (!header || !payload || !signature) return false;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      iss: string;
      exp: number;
    };
    const signed = createVerify('RSA-SHA256').update(`${header}.${payload}`);
    return (
      claims.iss === APP_ID &&
      claims.exp > Date.now() / 1000 &&
      signed.verify(keys.publicKey, signature, 'base64url')
    );
  };

  const readBody = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  };

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://github.test');
    const token = String(request.headers.authorization ?? '').replace(/^Bearer /, '');
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };

    if (request.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      const body = JSON.parse(await readBody(request)) as { code: string };
      return send(200, body.code === OAUTH_CODE ? { access_token: userToken } : { error: 'bad_code' });
    }
    if (url.pathname === '/user/installations') {
      if (token !== userToken) return send(401, {});
      return send(200, { installations: [{ id: INSTALLATION_ID }] });
    }
    const installation = url.pathname.match(/^\/app\/installations\/(\d+)(\/access_tokens)?$/);
    if (installation) {
      if (!validAppToken(token)) return send(401, { message: 'bad app token' });
      if (Number(installation[1]) !== INSTALLATION_ID) return send(404, {});
      if (!installation[2]) return send(200, { account: { login: 'arcade-studio' } });
      const issued = `ghs_${randomBytes(18).toString('hex')}`;
      installationTokens.add(issued);
      return send(201, { token: issued, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }

    // Everything below needs a short lived installation token.
    if (!installationTokens.has(token)) return send(401, { message: 'bad installation token' });
    if (url.pathname === '/installation/repositories') {
      return send(200, {
        total_count: 1,
        repositories: [{ id: 99, full_name: REPOSITORY, private: true, default_branch: 'main' }],
      });
    }
    const prefix = `/repos/${REPOSITORY}`;
    if (url.pathname === `${prefix}/branches`) {
      return send(
        200,
        [...branches.keys()].map((name) => ({ name })),
      );
    }
    if (url.pathname.startsWith(`${prefix}/branches/`)) {
      const sha = branches.get(decodeURIComponent(url.pathname.slice(`${prefix}/branches/`.length)));
      if (!sha) return send(404, {});
      return send(200, {
        commit: { sha, commit: { message: commits.get(sha)!.message, author: { name: 'Ana Arcade' } } },
      });
    }
    if (url.pathname.startsWith(`${prefix}/contents/`)) {
      const path = decodeURIComponent(url.pathname.slice(`${prefix}/contents/`.length));
      const source = join(examples, 'api-placar');
      if (path === SERVICE_DIRECTORY) {
        const entries = await readdir(source, { withFileTypes: true });
        return send(
          200,
          entries
            .filter((entry) => entry.name !== 'variants')
            .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file' })),
        );
      }
      if (path === `${SERVICE_DIRECTORY}/package.json`) {
        const content = await readFile(join(source, 'package.json'));
        return send(200, { type: 'file', encoding: 'base64', content: content.toString('base64') });
      }
      return send(404, { message: 'Not Found' });
    }
    if (url.pathname.startsWith(`${prefix}/tarball/`)) {
      const sha = url.pathname.slice(`${prefix}/tarball/`.length);
      if (!commits.has(sha)) return send(404, {});
      archives.push(sha);
      await held.get(sha);
      response.writeHead(200, { 'content-type': 'application/gzip' });
      return response.end(await archive(sha));
    }
    return send(404, {});
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    privateKey: keys.privateKey,
    installationTokens,
    archives,
    /** Moves a branch to a new commit, without notifying anyone. */
    commit(variant: Variant, message: string, branch = 'main') {
      const sha = randomBytes(20).toString('hex');
      commits.set(sha, { variant, message });
      branches.set(branch, sha);
      return sha;
    },
    /** Keeps the archive of one commit from being served until the returned function runs. */
    hold(sha: string) {
      let release = () => {};
      held.set(
        sha,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return release;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(workspace, { recursive: true, force: true });
    },
  };
}

export type FakeGitHub = Awaited<ReturnType<typeof startFakeGitHub>>;

/** The request GitHub would send for an event, signed with the webhook secret. */
export function delivery(
  secret: string,
  event: string,
  payload: Record<string, unknown>,
  id: string = randomUUID(),
) {
  const body = JSON.stringify(payload);
  return {
    body,
    headers: {
      'x-github-event': event,
      'x-github-delivery': id,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
  };
}

export const pushPayload = (sha: string, branch = 'main') => ({
  ref: `refs/heads/${branch}`,
  after: sha,
  deleted: false,
  repository: { full_name: REPOSITORY },
  installation: { id: INSTALLATION_ID },
});
