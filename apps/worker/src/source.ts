import { execFile } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { LIMITS } from '@oxcloud/config';
import { findExample } from '@oxcloud/contracts';
import { DomainError } from '@oxcloud/core';
import { createGitHubApp } from '@oxcloud/core/github';
import { type SourceRef, schema } from '@oxcloud/db';
import { eq } from 'drizzle-orm';
import type { WorkerContext } from './context.ts';

const run = promisify(execFile);

export const sourceDirectory = (ctx: WorkerContext, deploymentId: string) =>
  join(ctx.config.dataDir, 'sources', deploymentId);

async function fetchExample(ctx: WorkerContext, source: SourceRef, target: string) {
  const example = findExample(source.exampleId ?? '');
  const variant = example?.variants.find((v) => v.id === source.variant);
  if (!example || !variant) {
    throw new DomainError('SOURCE_UNAVAILABLE', 'Este exemplo ou variante não existe no catálogo.');
  }
  // Only catalog directories are readable: the request never carries a host path.
  const base = join(ctx.config.examplesDir, example.directory);
  await cp(base, target, { recursive: true, filter: (path) => !path.startsWith(join(base, 'variants')) });
  if (variant.id !== example.defaultVariant) {
    await cp(join(base, 'variants', variant.id), target, { recursive: true });
  }
}

async function fetchRepository(ctx: WorkerContext, source: SourceRef, target: string) {
  if (!ctx.config.github) {
    throw new DomainError('SOURCE_UNAVAILABLE', 'A integração com o GitHub não está configurada.');
  }
  const [installation] = await ctx.db
    .select()
    .from(schema.githubInstallations)
    .where(eq(schema.githubInstallations.id, source.installationId!));
  if (!installation || installation.removedAt || installation.suspendedAt) {
    throw new DomainError('SOURCE_UNAVAILABLE', 'A instalação do GitHub foi removida ou suspensa.');
  }
  const app = createGitHubApp(ctx.config.github);
  const archive = await app.downloadArchive(
    installation.installationId,
    source.repoFullName!,
    source.commitSha!,
    LIMITS.build.maxContextBytes,
  );
  const file = `${target}.tar.gz`;
  await writeFile(file, archive);
  try {
    // The archive wraps everything in one directory; links escaping it are refused later.
    await run('tar', ['-xzf', file, '-C', target, '--strip-components=1', '--no-same-owner']);
  } finally {
    await rm(file, { force: true });
  }
}

/** Obtaining code is separate from running it: clone credentials never reach a build. */
export async function prepareSource(ctx: WorkerContext, deploymentId: string, source: SourceRef) {
  const target = sourceDirectory(ctx, deploymentId);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  if (source.kind === 'example') await fetchExample(ctx, source, target);
  else await fetchRepository(ctx, source, target);
}
