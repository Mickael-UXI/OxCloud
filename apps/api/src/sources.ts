import { findExample } from '@oxcloud/contracts';
import { DomainError, invalid, notFound } from '@oxcloud/core';
import { createGitHubApp } from '@oxcloud/core/github';
import { type SourceRef, schema } from '@oxcloud/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { ApiContext } from './context.ts';

export function githubApp(ctx: ApiContext) {
  if (!ctx.githubReady) {
    throw new DomainError(
      'GITHUB_NOT_CONFIGURED',
      'A integração com o GitHub ainda não foi configurada.',
      409,
    );
  }
  return createGitHubApp({
    appId: ctx.env.GITHUB_APP_ID!,
    privateKey: Buffer.from(ctx.env.GITHUB_APP_PRIVATE_KEY_BASE64!, 'base64').toString('utf8'),
    apiUrl: ctx.env.GITHUB_API_URL,
  });
}

/** An installation is only usable inside the workspace that proved ownership of it. */
export async function usableInstallation(ctx: ApiContext, workspaceId: string, installationRowId: string) {
  const table = schema.githubInstallations;
  const [row] = await ctx.db
    .select()
    .from(table)
    .where(and(eq(table.id, installationRowId), eq(table.workspaceId, workspaceId), isNull(table.removedAt)));
  if (!row) throw notFound('Instalação do GitHub');
  if (row.suspendedAt) throw new DomainError('GITHUB_SUSPENDED', 'A instalação do GitHub está suspensa.');
  return row;
}

/**
 * Pins the exact content of a new publication: a catalog variant, or the commit at
 * the tip of the branch right now.
 */
export async function pinSource(
  ctx: ApiContext,
  workspaceId: string,
  origin: SourceRef,
  options: { variant?: string; branch?: string | null } = {},
): Promise<SourceRef> {
  if (origin.kind === 'example') {
    const example = findExample(origin.exampleId ?? '');
    const variant = options.variant ?? origin.variant;
    if (!example?.variants.some((item) => item.id === variant)) {
      throw invalid('Variante de exemplo inexistente.', 'variant');
    }
    return { ...origin, variant };
  }
  const installation = await usableInstallation(ctx, workspaceId, origin.installationId!);
  const branch = options.branch ?? origin.branch!;
  const head = await githubApp(ctx).getBranchHead(installation.installationId, origin.repoFullName!, branch);
  return { ...origin, branch, commitSha: head.sha, commitMessage: head.message, commitAuthor: head.author };
}
