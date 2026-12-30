import { LIMITS } from '@oxcloud/config';
import { z } from 'zod';
import { VARIABLE_SCOPES } from './states.ts';

export const VARIABLE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function isReservedKey(key: string): boolean {
  return key === 'PORT' || key.startsWith('OXCLOUD_');
}

export const variableKeySchema = z
  .string()
  .regex(VARIABLE_KEY_PATTERN, 'use letras, números e sublinhado, sem começar por número')
  .refine((key) => !isReservedKey(key), 'chave reservada pela plataforma');

export const variableSetSchema = z.object({
  key: variableKeySchema,
  value: z.string().max(LIMITS.api.maxVariableValueBytes),
  secret: z.boolean().default(true),
  scope: z.enum(VARIABLE_SCOPES).default('runtime'),
});

export const variablesPatchSchema = z.object({
  set: z.array(variableSetSchema).max(LIMITS.api.maxVariablesPerEnvironment).default([]),
  remove: z.array(z.string().max(128)).max(LIMITS.api.maxVariablesPerEnvironment).default([]),
});

export type VariablesPatch = z.infer<typeof variablesPatchSchema>;
