import { LIMITS } from '@oxcloud/config';
import { type ServiceSettings, serviceSettingsSchema, type VariablesPatch } from '@oxcloud/contracts';
import { type ConfigVariableRef, type Database, type Executor, schema, type Transaction } from '@oxcloud/db';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { decryptSecret, encryptSecret, type KeyRing } from './crypto.ts';
import { DomainError, notFound } from './errors.ts';

const { configRevisions, variables, variableVersions, environments } = schema;

export type ConfigRevision = typeof configRevisions.$inferSelect;

export const parseSettings = (raw: unknown): ServiceSettings => serviceSettingsSchema.parse(raw);

export async function getRevision(db: Executor, id: string): Promise<ConfigRevision> {
  const [row] = await db.select().from(configRevisions).where(eq(configRevisions.id, id));
  if (!row) throw notFound('Revisão de configuração');
  return row;
}

export async function currentVariableRefs(db: Executor, environmentId: string): Promise<ConfigVariableRef[]> {
  const rows = await db
    .select()
    .from(variables)
    .where(and(eq(variables.environmentId, environmentId), isNotNull(variables.currentVersionId)));
  return rows
    .map((row) => ({
      key: row.key,
      scope: row.scope,
      secret: row.secret,
      versionId: row.currentVersionId!,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Revisions are immutable: every change produces a new numbered row. */
export async function createRevision(
  tx: Transaction,
  environmentId: string,
  input: { settings: ServiceSettings; changedKeys: string[]; createdBy: string | null },
): Promise<ConfigRevision> {
  await tx
    .select({ id: environments.id })
    .from(environments)
    .where(eq(environments.id, environmentId))
    .for('no key update');
  const [last] = await tx
    .select({ number: configRevisions.number })
    .from(configRevisions)
    .where(eq(configRevisions.environmentId, environmentId))
    .orderBy(desc(configRevisions.number))
    .limit(1);
  const [revision] = await tx
    .insert(configRevisions)
    .values({
      environmentId,
      number: (last?.number ?? 0) + 1,
      settings: input.settings,
      variables: await currentVariableRefs(tx, environmentId),
      changedKeys: input.changedKeys,
      createdBy: input.createdBy,
    })
    .returning();
  await tx
    .update(environments)
    .set({ currentConfigRevisionId: revision!.id })
    .where(eq(environments.id, environmentId));
  return revision!;
}

/** Writes new secret versions, revoking the replaced ones, and returns the changed keys. */
export async function applyVariablesPatch(
  tx: Transaction,
  ring: KeyRing,
  environmentId: string,
  patch: VariablesPatch,
): Promise<string[]> {
  const existing = await tx.select().from(variables).where(eq(variables.environmentId, environmentId));
  const byKey = new Map(existing.map((row) => [row.key, row]));
  const changed = new Set<string>();
  const revoke = async (versionId: string) =>
    tx.update(variableVersions).set({ revokedAt: new Date() }).where(eq(variableVersions.id, versionId));

  for (const key of patch.remove) {
    const row = byKey.get(key);
    if (!row?.currentVersionId) continue;
    await revoke(row.currentVersionId);
    await tx
      .update(variables)
      .set({ currentVersionId: null, updatedAt: new Date() })
      .where(eq(variables.id, row.id));
    changed.add(key);
  }

  for (const item of patch.set) {
    let row = byKey.get(item.key);
    if (!row) {
      [row] = await tx
        .insert(variables)
        .values({ environmentId, key: item.key, scope: item.scope, secret: item.secret })
        .returning();
      byKey.set(item.key, row!);
    }
    if (row!.currentVersionId) await revoke(row!.currentVersionId);
    const sealed = encryptSecret(ring, item.value, row!.id);
    const [version] = await tx
      .insert(variableVersions)
      .values({ variableId: row!.id, ...sealed })
      .returning({ id: variableVersions.id });
    await tx
      .update(variables)
      .set({ currentVersionId: version!.id, scope: item.scope, secret: item.secret, updatedAt: new Date() })
      .where(eq(variables.id, row!.id));
    row!.currentVersionId = version!.id;
    changed.add(item.key);
  }

  const active = (await currentVariableRefs(tx, environmentId)).length;
  if (active > LIMITS.api.maxVariablesPerEnvironment) {
    throw new DomainError(
      'VARIABLE_LIMIT',
      `Cada ambiente aceita até ${LIMITS.api.maxVariablesPerEnvironment} variáveis.`,
    );
  }
  return [...changed].sort();
}

/**
 * Builds the environment of a container from a revision. A revoked or erased
 * version is never restored: the current value is used, or the key is omitted.
 */
export async function resolveVariables(
  db: Executor,
  ring: KeyRing,
  refs: ConfigVariableRef[],
  target: 'build' | 'runtime',
): Promise<Record<string, string>> {
  const wanted = refs.filter((ref) => ref.scope === target || ref.scope === 'both');
  if (wanted.length === 0) return {};
  const versions = await db
    .select({
      version: variableVersions,
      key: variables.key,
      currentVersionId: variables.currentVersionId,
    })
    .from(variableVersions)
    .innerJoin(variables, eq(variables.id, variableVersions.variableId))
    .where(
      inArray(
        variableVersions.id,
        wanted.map((ref) => ref.versionId),
      ),
    );
  const result: Record<string, string> = {};
  for (const row of versions) {
    let version = row.version;
    if (version.revokedAt || !version.ciphertext) {
      if (!row.currentVersionId) continue;
      const [current] = await db
        .select()
        .from(variableVersions)
        .where(eq(variableVersions.id, row.currentVersionId));
      if (!current?.ciphertext) continue;
      version = current;
    }
    result[row.key] = decryptSecret(ring, version.ciphertext!, version.keyVersion, version.variableId);
  }
  return result;
}

/** Every value still stored for an environment, so old instances stay redacted. */
export async function secretValuesForRedaction(
  db: Database,
  ring: KeyRing,
  environmentId: string,
): Promise<string[]> {
  const rows = await db
    .select({ version: variableVersions, secret: variables.secret })
    .from(variableVersions)
    .innerJoin(variables, eq(variables.id, variableVersions.variableId))
    .where(and(eq(variables.environmentId, environmentId), isNotNull(variableVersions.ciphertext)));
  return rows
    .filter((row) => row.secret)
    .map((row) =>
      decryptSecret(ring, row.version.ciphertext!, row.version.keyVersion, row.version.variableId),
    );
}

export interface RevisionDiff {
  settings: { field: string; from: unknown; to: unknown }[];
  variables: { added: string[]; removed: string[]; changed: string[] };
}

/** Compares two revisions by setting values and variable keys, never by secret values. */
export function diffRevisions(
  from: Pick<ConfigRevision, 'settings' | 'variables'> | null,
  to: Pick<ConfigRevision, 'settings' | 'variables'>,
): RevisionDiff {
  const fromSettings = from?.settings ?? {};
  const fields = new Set([...Object.keys(fromSettings), ...Object.keys(to.settings)]);
  const settings = [...fields]
    .filter((field) => JSON.stringify(fromSettings[field]) !== JSON.stringify(to.settings[field]))
    .map((field) => ({ field, from: fromSettings[field] ?? null, to: to.settings[field] ?? null }));
  const before = new Map((from?.variables ?? []).map((ref) => [ref.key, ref]));
  const after = new Map(to.variables.map((ref) => [ref.key, ref]));
  return {
    settings,
    variables: {
      added: [...after.keys()].filter((key) => !before.has(key)),
      removed: [...before.keys()].filter((key) => !after.has(key)),
      changed: [...after.keys()].filter((key) => {
        const previous = before.get(key);
        const next = after.get(key)!;
        return previous && (previous.versionId !== next.versionId || previous.scope !== next.scope);
      }),
    },
  };
}
