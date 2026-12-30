import { createSign } from 'node:crypto';
import { DomainError } from './errors.ts';

export interface GitHubAppConfig {
  appId: string;
  /** PEM encoded private key of the App. */
  privateKey: string;
  apiUrl: string;
}

export interface Repository {
  id: number;
  fullName: string;
  private: boolean;
  defaultBranch: string;
}

export interface BranchHead {
  sha: string;
  message: string;
  author: string;
}

const REPOSITORY_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
const PAGE_SIZE = 30;
/** A search walks at most this many pages, so one request cannot drain the API quota. */
const SEARCH_PAGES = 10;

interface Page<T> {
  items: T[];
  nextPage: number | null;
}

/** GitHub cannot filter these listings, so a search has to walk its pages. */
async function searchPages<T>(fetchPage: (page: number) => Promise<Page<T>>, matches: (item: T) => boolean) {
  const found: T[] = [];
  let page: number | null = 1;
  for (let walked = 0; page !== null && walked < SEARCH_PAGES; walked += 1) {
    const result: Page<T> = await fetchPage(page);
    found.push(...result.items.filter(matches));
    page = result.nextPage;
  }
  return { items: found, truncated: page !== null };
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Short lived App token, signed locally; the private key never leaves the process. */
export function appJwt(config: GitHubAppConfig, now = Math.floor(Date.now() / 1000)): string {
  const body = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
    iat: now - 60,
    exp: now + 9 * 60,
    iss: config.appId,
  })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(config.privateKey, 'base64url')}`;
}

export function createGitHubApp(config: GitHubAppConfig) {
  const tokens = new Map<number, { token: string; expiresAt: number }>();

  const repository = (fullName: string) => {
    if (!REPOSITORY_NAME.test(fullName) || fullName.split('/').some((p) => p === '.' || p === '..')) {
      throw new DomainError('VALIDATION', 'Nome de repositório inválido.', 422);
    }
    return fullName;
  };

  async function call(
    path: string,
    token: string,
    init: RequestInit = {},
    tolerated: number[] = [],
  ): Promise<Response> {
    const response = await fetch(`${config.apiUrl}${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'oxcloud',
        authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok && !tolerated.includes(response.status)) {
      const unauthorized = [401, 403, 404].includes(response.status);
      throw new DomainError(
        unauthorized ? 'GITHUB_ACCESS' : 'GITHUB_UNAVAILABLE',
        unauthorized
          ? 'O GitHub negou o acesso. Confira se a instalação ainda autoriza este repositório.'
          : `O GitHub respondeu ${response.status}. Tente novamente em instantes.`,
        unauthorized ? 403 : 502,
      );
    }
    return response;
  }

  async function installationToken(installationId: number): Promise<string> {
    const cached = tokens.get(installationId);
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const response = await call(`/app/installations/${installationId}/access_tokens`, appJwt(config), {
      method: 'POST',
    });
    const body = (await response.json()) as { token: string; expires_at: string };
    tokens.set(installationId, { token: body.token, expiresAt: Date.parse(body.expires_at) });
    return body.token;
  }

  const json = async <T>(installationId: number, path: string): Promise<T> =>
    (await (await call(path, await installationToken(installationId))).json()) as T;

  /** A missing path is an answer here, not a refusal: the directory is typed by hand. */
  async function contents<T>(installationId: number, fullName: string, ref: string, path: string) {
    const encoded = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    const response = await call(
      `/repos/${repository(fullName)}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
      await installationToken(installationId),
      {},
      [404],
    );
    return response.status === 404 ? null : ((await response.json()) as T);
  }

  return {
    async getInstallation(installationId: number) {
      const response = await call(`/app/installations/${installationId}`, appJwt(config));
      const body = (await response.json()) as { account: { login: string } };
      return { accountLogin: body.account.login };
    },

    async listRepositories(installationId: number, page: number, query = '') {
      const fetchPage = async (number: number): Promise<Page<Repository>> => {
        const body = await json<{
          total_count: number;
          repositories: { id: number; full_name: string; private: boolean; default_branch: string }[];
        }>(installationId, `/installation/repositories?per_page=${PAGE_SIZE}&page=${number}`);
        return {
          items: body.repositories.map((repo) => ({
            id: repo.id,
            fullName: repo.full_name,
            private: repo.private,
            defaultBranch: repo.default_branch,
          })),
          nextPage: number * PAGE_SIZE < body.total_count ? number + 1 : null,
        };
      };
      const term = query.toLowerCase();
      if (!term) {
        const { items, nextPage } = await fetchPage(page);
        return { repositories: items, nextPage, truncated: false };
      }
      const found = await searchPages(fetchPage, (repo) => repo.fullName.toLowerCase().includes(term));
      return { repositories: found.items, nextPage: null, truncated: found.truncated };
    },

    async listBranches(installationId: number, fullName: string, page: number, query = '') {
      const fetchPage = async (number: number): Promise<Page<string>> => {
        const body = await json<{ name: string }[]>(
          installationId,
          `/repos/${repository(fullName)}/branches?per_page=${PAGE_SIZE}&page=${number}`,
        );
        return {
          items: body.map((branch) => branch.name),
          nextPage: body.length === PAGE_SIZE ? number + 1 : null,
        };
      };
      const term = query.toLowerCase();
      if (!term) {
        const { items, nextPage } = await fetchPage(page);
        return { branches: items, nextPage, truncated: false };
      }
      const found = await searchPages(fetchPage, (name) => name.toLowerCase().includes(term));
      return { branches: found.items, nextPage: null, truncated: found.truncated };
    },

    async getBranchHead(installationId: number, fullName: string, branch: string): Promise<BranchHead> {
      const body = await json<{
        commit: { sha: string; commit: { message: string; author: { name: string } } };
      }>(installationId, `/repos/${repository(fullName)}/branches/${encodeURIComponent(branch)}`);
      return {
        sha: body.commit.sha,
        message: body.commit.commit.message.split('\n')[0]!.slice(0, 200),
        author: body.commit.commit.author.name.slice(0, 100),
      };
    },

    /** Downloads exactly one commit, so later pushes cannot change what gets built. */
    async downloadArchive(installationId: number, fullName: string, sha: string, maxBytes: number) {
      if (!COMMIT_SHA.test(sha)) throw new DomainError('VALIDATION', 'Commit inválido.', 422);
      const response = await call(
        `/repos/${repository(fullName)}/tarball/${sha}`,
        await installationToken(installationId),
      );
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body!) {
        size += (chunk as Uint8Array).length;
        if (size > maxBytes) {
          throw new DomainError('CONTEXT_TOO_LARGE', 'O repositório excede o tamanho máximo de build.');
        }
        chunks.push(chunk as Uint8Array);
      }
      return Buffer.concat(chunks);
    },

    async listFiles(installationId: number, fullName: string, ref: string, directory: string) {
      const body = await contents<{ name: string }[]>(installationId, fullName, ref, directory);
      return Array.isArray(body) ? body.map((entry) => entry.name) : [];
    },

    /** Text of one small file, such as a manifest, or null when it is not there. */
    async readFile(installationId: number, fullName: string, ref: string, path: string) {
      const body = await contents<{ content?: string }>(installationId, fullName, ref, path);
      return body?.content === undefined ? null : Buffer.from(body.content, 'base64').toString('utf8');
    },
  };
}

export type GitHubApp = ReturnType<typeof createGitHubApp>;

/**
 * Proves the signed in GitHub user can reach an installation, so a forged
 * installation_id cannot attach someone else's repositories to a workspace.
 */
export async function userOwnsInstallation(input: {
  webUrl: string;
  apiUrl: string;
  clientId: string;
  clientSecret: string;
  code: string;
  installationId: number;
}): Promise<boolean> {
  const exchange = await fetch(`${input.webUrl}/login/oauth/access_token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const { access_token: token } = (await exchange.json()) as { access_token?: string };
  if (!token) return false;
  for (let page = 1; page <= 10; page += 1) {
    const response = await fetch(`${input.apiUrl}/user/installations?per_page=100&page=${page}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'oxcloud',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { installations: { id: number }[] };
    if (body.installations.some((i) => i.id === input.installationId)) return true;
    if (body.installations.length < 100) return false;
  }
  return false;
}
