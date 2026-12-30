import { DomainError, platformDeploymentSource, requestDeployment } from '@oxcloud/core';
import { createGitHubApp } from '@oxcloud/core/github';
import { schema } from '@oxcloud/db';
import { and, eq, isNull } from 'drizzle-orm';
import { platformLog, type WorkerContext } from './context.ts';

const { webhookDeliveries, webhookTargets, githubInstallations, environments, applications } = schema;

interface PushPayload {
  ref?: string;
  after?: string;
  deleted?: boolean;
  repository?: { full_name?: string };
  installation?: { id?: number };
  head_commit?: { message?: string; author?: { name?: string } } | null;
}

interface InstallationPayload {
  action?: string;
  installation?: { id?: number };
}

async function processInstallation(ctx: WorkerContext, payload: InstallationPayload) {
  const installationId = payload.installation?.id;
  if (!installationId) return;
  const change =
    payload.action === 'deleted'
      ? { removedAt: new Date() }
      : payload.action === 'suspend'
        ? { suspendedAt: new Date() }
        : payload.action === 'unsuspend'
          ? { suspendedAt: null }
          : null;
  if (!change) return;
  await ctx.db
    .update(githubInstallations)
    .set(change)
    .where(
      and(eq(githubInstallations.installationId, installationId), isNull(githubInstallations.removedAt)),
    );
}

/** One push may publish several services of a monorepo, each at most once per delivery. */
async function processPush(ctx: WorkerContext, deliveryId: string, payload: PushPayload) {
  const branch = payload.ref?.startsWith('refs/heads/') ? payload.ref.slice('refs/heads/'.length) : null;
  const repository = payload.repository?.full_name;
  const installationId = payload.installation?.id;
  if (!branch || !repository || !installationId || !payload.after) return;
  if (payload.deleted || /^0+$/.test(payload.after) || !ctx.config.github) return;

  const [installation] = await ctx.db
    .select()
    .from(githubInstallations)
    .where(
      and(eq(githubInstallations.installationId, installationId), isNull(githubInstallations.removedAt)),
    );
  if (!installation || installation.suspendedAt) return;

  const targets = await ctx.db
    .select({ environment: environments, app: applications })
    .from(environments)
    .innerJoin(applications, eq(applications.id, environments.applicationId))
    .where(
      and(
        eq(applications.workspaceId, installation.workspaceId),
        eq(environments.autoDeploy, true),
        eq(environments.branch, branch),
        isNull(environments.deletedAt),
        isNull(applications.deletedAt),
      ),
    );
  const eligible = targets.filter(
    ({ app }) =>
      app.source.kind === 'github' &&
      app.source.installationId === installation.id &&
      app.source.repoFullName?.toLowerCase() === repository.toLowerCase(),
  );
  if (eligible.length === 0) return;

  // The branch tip decides: a late delivery about an older commit must not win.
  const head = await createGitHubApp(ctx.config.github).getBranchHead(installationId, repository, branch);
  if (head.sha !== payload.after) return;

  for (const { environment, app } of eligible) {
    const target = { environmentId: environment.id, applicationId: app.id };
    // A manual stop stays in force until someone deliberately starts or publishes. An
    // environment that never had a version is only waiting for its first one.
    if (environment.desiredState === 'stopped' && environment.activeReleaseId) {
      await platformLog(ctx, target, `Push em ${branch} ignorado: a aplicação foi parada manualmente.`);
      continue;
    }
    try {
      await ctx.db.transaction(async (tx) => {
        const claimed = await tx
          .insert(webhookTargets)
          .values({ deliveryId, environmentId: environment.id })
          .onConflictDoNothing()
          .returning();
        if (claimed.length === 0) return;
        const deployment = await requestDeployment(tx, {
          environmentId: environment.id,
          actorId: null,
          trigger: 'push',
          source: platformDeploymentSource(app.source, {
            branch,
            commitSha: head.sha,
            commitMessage: head.message,
            commitAuthor: head.author,
          }),
        });
        await tx
          .update(webhookTargets)
          .set({ deploymentId: deployment.id })
          .where(
            and(eq(webhookTargets.deliveryId, deliveryId), eq(webhookTargets.environmentId, environment.id)),
          );
      });
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      await platformLog(ctx, target, `Push em ${branch} não publicado: ${error.message}`);
    }
  }
}

export async function processWebhook(ctx: WorkerContext, deliveryRowId: string): Promise<void> {
  const [delivery] = await ctx.db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.id, deliveryRowId));
  if (!delivery || delivery.processedAt) return;
  if (delivery.event === 'push') await processPush(ctx, delivery.id, delivery.payload as PushPayload);
  if (delivery.event === 'installation') {
    await processInstallation(ctx, delivery.payload as InstallationPayload);
  }
  await ctx.db
    .update(webhookDeliveries)
    .set({ processedAt: new Date() })
    .where(eq(webhookDeliveries.id, delivery.id));
}
