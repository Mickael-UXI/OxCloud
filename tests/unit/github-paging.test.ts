import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { createGitHubApp } from '@oxcloud/core/github';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const branchNames = [...Array.from({ length: 74 }, (_, index) => `feature-${index}`), 'release-final'];
const repositoryNames = [...Array.from({ length: 44 }, (_, index) => `studio/app-${index}`), 'studio/placar'];

const requests: string[] = [];
const server = createServer((request, response) => {
  const url = new URL(request.url!, 'http://localhost');
  requests.push(`${url.pathname}${url.search}`);
  const page = Number(url.searchParams.get('page') ?? 1);
  const perPage = Number(url.searchParams.get('per_page') ?? 30);
  const slice = <T>(list: T[]) => list.slice((page - 1) * perPage, page * perPage);
  const send = (body: unknown) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  if (url.pathname.endsWith('/access_tokens')) {
    return send({ token: 'installation-token', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  }
  if (url.pathname === '/installation/repositories') {
    return send({
      total_count: repositoryNames.length,
      repositories: slice(repositoryNames).map((name, index) => ({
        id: index,
        full_name: name,
        private: true,
        default_branch: 'main',
      })),
    });
  }
  return send(slice(branchNames).map((name) => ({ name })));
});

let github: ReturnType<typeof createGitHubApp>;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const address = server.address() as { port: number };
  github = createGitHubApp({ appId: '1', privateKey, apiUrl: `http://127.0.0.1:${address.port}` });
});

afterAll(() => {
  server.close();
});

describe('GitHub listings', () => {
  it('pages through branches when nothing is searched', async () => {
    const first = await github.listBranches(1, 'studio/placar', 1);
    expect(first.branches).toHaveLength(30);
    expect(first.nextPage).toBe(2);
    const last = await github.listBranches(1, 'studio/placar', 3);
    expect(last.branches).toContain('release-final');
    expect(last.nextPage).toBeNull();
  });

  it('finds a branch that sits beyond the first page', async () => {
    const found = await github.listBranches(1, 'studio/placar', 1, 'RELEASE');
    expect(found.branches).toEqual(['release-final']);
    expect(found.nextPage).toBeNull();
  });

  it('finds a repository that sits beyond the first page', async () => {
    const found = await github.listRepositories(1, 1, 'placar');
    expect(found.repositories.map((repository) => repository.fullName)).toEqual(['studio/placar']);
    expect(found.nextPage).toBeNull();
  });
});
