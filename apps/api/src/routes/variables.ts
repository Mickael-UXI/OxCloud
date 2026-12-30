import { LIMITS } from '@oxcloud/config';
import {
  isReservedKey,
  VARIABLE_SCOPES,
  type VariablesPatch,
  variablesPatchSchema,
} from '@oxcloud/contracts';
import {
  applyVariablesPatch,
  audit,
  createRevision,
  decryptSecret,
  forbidden,
  getRevision,
  invalid,
  lockEnvironment,
  parseEnvFile,
  parseSettings,
} from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authorize, environmentAccess } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { pendingChanges } from '../environment-view.ts';
import { idParam } from '../http.ts';

const { variables, variableVersions, environments } = schema;
const contentBody = z.object({ content: z.string().max(LIMITS.api.maxEnvImportBytes) });

export function variableRoutes(ctx: ApiContext): FastifyPluginAsyncZod {
  return async (app) => {
    async function write(
      environmentId: string,
      workspaceId: string,
      actorId: string,
      requestId: string,
      patch: VariablesPatch,
    ) {
      const changed = await ctx.db.transaction(async (tx) => {
        const locked = await lockEnvironment(tx, environmentId);
        const keys = await applyVariablesPatch(tx, ctx.ring, environmentId, patch);
        if (keys.length === 0) return keys;
        const settings = parseSettings((await getRevision(tx, locked.currentConfigRevisionId!)).settings);
        await createRevision(tx, environmentId, { settings, changedKeys: keys, createdBy: actorId });
        // Only names are recorded: values never reach the audit trail.
        await audit(tx, {
          workspaceId,
          actorId,
          action: 'variables.change',
          targetType: 'environment',
          targetId: environmentId,
          requestId,
          metadata: { keys },
        });
        return keys;
      });
      const [environment] = await ctx.db
        .select()
        .from(environments)
        .where(eq(environments.id, environmentId));
      return { changed, pendingChanges: await pendingChanges(ctx, environment!) };
    }

    app.get(
      '/v1/environments/:id/variables',
      { schema: { summary: 'Variáveis do ambiente', params: idParam } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.read');
        const { environment } = await environmentAccess(check, request.params.id);
        const rows = await ctx.db
          .select({ variable: variables, version: variableVersions })
          .from(variables)
          .innerJoin(variableVersions, eq(variableVersions.id, variables.currentVersionId))
          .where(and(eq(variables.environmentId, environment.id), isNotNull(variables.currentVersionId)))
          .orderBy(asc(variables.key));
        return {
          items: rows.map(({ variable, version }) => ({
            key: variable.key,
            scope: variable.scope,
            secret: variable.secret,
            updatedAt: variable.updatedAt,
            // Secrets are write once: no role can read them back.
            value:
              variable.secret || !version.ciphertext
                ? null
                : decryptSecret(ctx.ring, version.ciphertext, version.keyVersion, variable.id),
          })),
        };
      },
    );

    app.patch(
      '/v1/environments/:id/variables',
      {
        schema: {
          summary: 'Criar, substituir ou remover variáveis',
          params: idParam,
          body: variablesPatchSchema,
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'app.secrets');
        const { environment, project } = await environmentAccess(check, request.params.id);
        if (environment.protected && !(await isAdmin(check.user.id, project.workspaceId))) {
          throw forbidden('Este ambiente é protegido.');
        }
        return write(environment.id, project.workspaceId, check.user.id, request.id, request.body);
      },
    );

    async function isAdmin(userId: string, workspaceId: string) {
      const [member] = await ctx.db
        .select()
        .from(schema.memberships)
        .where(
          and(
            eq(schema.memberships.userId, userId),
            eq(schema.memberships.workspaceId, workspaceId),
            inArray(schema.memberships.role, ['owner', 'admin']),
          ),
        );
      return Boolean(member);
    }

    app.post(
      '/v1/environments/:id/variables/preview',
      { schema: { summary: 'Prévia de um arquivo .env colado', params: idParam, body: contentBody } },
      async (request) => {
        const check = await authorize(ctx, request, 'app.secrets');
        const { environment } = await environmentAccess(check, request.params.id);
        const parsed = parseEnvFile(request.body.content);
        const existing = new Set(
          (
            await ctx.db
              .select({ key: variables.key })
              .from(variables)
              .where(and(eq(variables.environmentId, environment.id), isNotNull(variables.currentVersionId)))
          ).map((row) => row.key),
        );
        // Names only: the preview never echoes the pasted values.
        return {
          entries: parsed.entries.map((entry) => ({
            key: entry.key,
            line: entry.line,
            empty: entry.value === '',
            conflict: existing.has(entry.key),
          })),
          problems: parsed.problems,
          duplicates: parsed.duplicates,
        };
      },
    );

    app.post(
      '/v1/environments/:id/variables/import',
      {
        schema: {
          summary: 'Importar um arquivo .env colado',
          params: idParam,
          body: contentBody.extend({
            secret: z.boolean().default(true),
            scope: z.enum(VARIABLE_SCOPES).default('runtime'),
            /** Existing keys that may be replaced. Others are kept as they are. */
            overwrite: z.array(z.string().max(128)).max(LIMITS.api.maxVariablesPerEnvironment).default([]),
          }),
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'app.secrets');
        const { environment, project } = await environmentAccess(check, request.params.id);
        if (environment.protected && !(await isAdmin(check.user.id, project.workspaceId))) {
          throw forbidden('Este ambiente é protegido.');
        }
        const { content, secret, scope, overwrite } = request.body;
        const parsed = parseEnvFile(content);
        const existing = new Set(
          (
            await ctx.db
              .select({ key: variables.key })
              .from(variables)
              .where(and(eq(variables.environmentId, environment.id), isNotNull(variables.currentVersionId)))
          ).map((row) => row.key),
        );
        const set = parsed.entries
          .filter((entry) => !isReservedKey(entry.key))
          .filter((entry) => !existing.has(entry.key) || overwrite.includes(entry.key))
          .map((entry) => ({ key: entry.key, value: entry.value, secret, scope }));
        if (set.some((entry) => Buffer.byteLength(entry.value) > LIMITS.api.maxVariableValueBytes)) {
          throw invalid('Há um valor maior que o limite permitido.', 'content');
        }
        return write(environment.id, project.workspaceId, check.user.id, request.id, { set, remove: [] });
      },
    );
  };
}
