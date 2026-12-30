import { randomInt } from 'node:crypto';
import {
  type AppType,
  type EnvironmentName,
  findExample,
  type ServiceSettings,
  settingsProblems,
  type VariableScope,
} from '@oxcloud/contracts';
import { type SourceRef, schema, type Transaction } from '@oxcloud/db';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { applyVariablesPatch, createRevision } from './config-revisions.ts';
import type { KeyRing } from './crypto.ts';
import { DomainError, invalid } from './errors.ts';
import { enqueue } from './records.ts';

const { applications, environments, deployments } = schema;

export type Application = typeof applications.$inferSelect;

const SLUG_MAX = 30;
const SUFFIX_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** DNS safe name derived from free text. */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, '');
  return slug || 'app';
}

const suffix = (length: number) =>
  Array.from({ length }, () => SUFFIX_ALPHABET[randomInt(SUFFIX_ALPHABET.length)]).join('');

export interface PortRange {
  start: number;
  end: number;
}

/** Loopback ports are a fallback for hosts without *.localhost; running out is not an error. */
async function freeLoopbackPort(tx: Transaction, range: PortRange): Promise<number | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('oxc:loopback-ports'))`);
  const used = await tx
    .select({ port: environments.loopbackPort })
    .from(environments)
    .where(and(isNull(environments.deletedAt), isNotNull(environments.loopbackPort)));
  const taken = new Set(used.map((row) => row.port));
  for (let port = range.start; port <= range.end; port += 1) {
    if (!taken.has(port)) return port;
  }
  return null;
}

function assertValidSettings(type: AppType, settings: ServiceSettings) {
  const [problem] = settingsProblems(type, settings);
  if (problem) throw invalid(problem, 'settings');
}

export interface VariableInput {
  key: string;
  value: string;
  secret: boolean;
  scope: VariableScope;
}

export interface NewEnvironment {
  application: Application;
  name: EnvironmentName;
  settings: ServiceSettings;
  variables?: VariableInput[];
  ring: KeyRing;
  actorId: string | null;
  portRange: PortRange;
  branch?: string | null;
  autoDeploy?: boolean;
}

export async function createEnvironment(tx: Transaction, input: NewEnvironment) {
  const { application } = input;
  const [existing] = await tx
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.applicationId, application.id),
        eq(environments.name, input.name),
        isNull(environments.deletedAt),
      ),
    );
  if (existing) throw new DomainError('ENVIRONMENT_EXISTS', 'Este ambiente já existe.');

  const label = input.name === 'production' ? application.slug : `${application.slug}-${input.name}`;
  const [environment] = await tx
    .insert(environments)
    .values({
      applicationId: application.id,
      workspaceId: application.workspaceId,
      name: input.name,
      hostLabel: `${label}-${suffix(5)}`,
      loopbackPort: await freeLoopbackPort(tx, input.portRange),
      desiredState: 'stopped',
      branch: input.branch ?? application.source.branch ?? null,
      autoDeploy: input.autoDeploy ?? false,
    })
    .returning();
  if (input.variables?.length) {
    await applyVariablesPatch(tx, input.ring, environment!.id, { set: input.variables, remove: [] });
  }
  const revision = await createRevision(tx, environment!.id, {
    settings: input.settings,
    changedKeys: [],
    createdBy: input.actorId,
  });
  return { ...environment!, currentConfigRevisionId: revision.id };
}

export interface NewApplication {
  projectId: string;
  workspaceId: string;
  actorId: string | null;
  name: string;
  type: AppType;
  source: SourceRef;
  settings: ServiceSettings;
  variables?: VariableInput[];
  ring: KeyRing;
  portRange: PortRange;
  autoDeploy?: boolean;
}

export async function createApplication(tx: Transaction, input: NewApplication) {
  assertValidSettings(input.type, input.settings);
  if (input.source.kind === 'example') {
    const example = findExample(input.source.exampleId ?? '');
    if (!example?.variants.some((v) => v.id === input.source.variant)) {
      throw invalid('Exemplo ou variante inexistente.', 'source');
    }
    if (example.type !== input.type) throw invalid('O tipo não corresponde ao exemplo.', 'type');
  }

  const base = slugify(input.name);
  const siblings = await tx
    .select({ slug: applications.slug })
    .from(applications)
    .where(and(eq(applications.projectId, input.projectId), isNull(applications.deletedAt)));
  const taken = new Set(siblings.map((row) => row.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;

  const [application] = await tx
    .insert(applications)
    .values({
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      name: input.name,
      slug,
      type: input.type,
      source: input.source,
    })
    .returning();
  const environment = await createEnvironment(tx, {
    application: application!,
    name: 'production',
    settings: input.settings,
    variables: input.variables,
    ring: input.ring,
    actorId: input.actorId,
    portRange: input.portRange,
    autoDeploy: input.autoDeploy,
  });
  return { application: application!, environment };
}

/** Marks the service as removed and leaves container cleanup to the worker. */
export async function deleteApplication(
  tx: Transaction,
  applicationId: string,
  options: { removeVolumes: boolean },
) {
  const now = new Date();
  const rows = await tx
    .select({ id: environments.id })
    .from(environments)
    .where(and(eq(environments.applicationId, applicationId), isNull(environments.deletedAt)));
  for (const { id } of rows) {
    await tx
      .update(deployments)
      .set({ status: 'superseded', finishedAt: now, errorMessage: 'Aplicação removida.' })
      .where(and(eq(deployments.environmentId, id), eq(deployments.status, 'queued')));
    await tx
      .update(environments)
      .set({
        deletedAt: now,
        desiredState: 'stopped',
        intentRevision: sql`${environments.intentRevision} + 1`,
      })
      .where(eq(environments.id, id));
    await tx
      .update(schema.domains)
      .set({ removedAt: now })
      .where(and(eq(schema.domains.environmentId, id), isNull(schema.domains.removedAt)));
    await enqueue(tx, 'environment.destroy', { environmentId: id, removeVolumes: options.removeVolumes });
  }
  await tx.update(applications).set({ deletedAt: now }).where(eq(applications.id, applicationId));
}
