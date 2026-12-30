import { z } from 'zod';
import { relativePathSchema, serviceSettingsSchema } from './settings.ts';
import { APP_TYPES, ENVIRONMENT_ACTIONS, ENVIRONMENT_NAMES, ROLES } from './states.ts';
import { variableSetSchema } from './variables.ts';

export const nameSchema = z.string().trim().min(2).max(60);

export const createWorkspaceSchema = z.object({ name: nameSchema });
export const createProjectSchema = z.object({ name: nameSchema });

export const branchSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!-)[A-Za-z0-9._\-/]+$/, 'nome de branch inválido');

export const sourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('example'), exampleId: z.string().max(40), variant: z.string().max(40) }),
  z.object({
    kind: z.literal('github'),
    installationId: z.uuid(),
    repoFullName: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    branch: branchSchema,
    rootDir: relativePathSchema.default(''),
    autoDeploy: z.boolean().default(false),
  }),
]);
export type SourceInput = z.infer<typeof sourceSchema>;

export const createAppSchema = z.object({
  name: nameSchema,
  type: z.enum(APP_TYPES),
  source: sourceSchema,
  settings: serviceSettingsSchema,
  variables: z.array(variableSetSchema).max(100).default([]),
});
export type CreateAppInput = z.input<typeof createAppSchema>;

export const createEnvironmentSchema = z.object({
  name: z.enum(ENVIRONMENT_NAMES),
  branch: branchSchema.optional(),
});

export const createDeploymentSchema = z.object({
  /** Only for example sources. */
  variant: z.string().max(40).optional(),
});

export const environmentActionSchema = z.object({ action: z.enum(ENVIRONMENT_ACTIONS) });
export const rollbackSchema = z.object({ releaseId: z.uuid() });

export const invitationSchema = z.object({
  email: z.email().max(200),
  role: z.enum(ROLES).exclude(['owner']),
  projectIds: z.array(z.uuid()).max(50).default([]),
});

export const projectGrantSchema = z.object({
  userId: z.string().max(100),
  canDeployProduction: z.boolean().default(true),
  canViewLogs: z.boolean().default(true),
  canUseTerminal: z.boolean().default(false),
  canManageSecrets: z.boolean().default(false),
});

export const domainSchema = z.object({
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/, 'domínio inválido'),
});

export const environmentPolicySchema = z.object({
  autoDeploy: z.boolean().optional(),
  branch: branchSchema.nullable().optional(),
  protected: z.boolean().optional(),
});

export interface ApiErrorBody {
  error: { code: string; message: string; field?: string; requestId: string };
}
