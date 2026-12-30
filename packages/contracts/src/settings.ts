import { LIMITS } from '@oxcloud/config';
import { z } from 'zod';
import { RUNTIMES } from './states.ts';

/** Relative POSIX path inside the source tree, with no traversal. */
export const relativePathSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9._\-/]*$/, 'use apenas letras, números, ponto, hífen, sublinhado e barra')
  .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'caminho fora da raiz do projeto');

const commandSchema = z
  .string()
  .max(500)
  .refine((c) => !/[\r\n\0]/.test(c), 'o comando deve ter uma única linha');

export const healthPathSchema = z
  .string()
  .max(200)
  .regex(/^\/[A-Za-z0-9._~\-/%?=&]*$/, 'o caminho de saúde deve começar com / e não conter espaços');

/** A single fixed mount point, prepared by the recipes, so a volume never shadows system paths. */
export const volumePathSchema = z.literal('/data', { error: 'o volume só pode ser montado em /data' });

export const serviceSettingsSchema = z.object({
  runtime: z.enum(RUNTIMES),
  rootDir: relativePathSchema.default(''),
  buildCommand: commandSchema.nullable().default(null),
  startCommand: commandSchema.nullable().default(null),
  outputDir: relativePathSchema.nullable().default(null),
  port: z.number().int().min(1024).max(65535).nullable().default(null),
  healthPath: healthPathSchema.nullable().default(null),
  startupTimeoutSec: z
    .number()
    .int()
    .min(LIMITS.deploy.minStartupTimeoutSec)
    .max(LIMITS.deploy.maxStartupTimeoutSec)
    .default(LIMITS.deploy.defaultStartupTimeoutSec),
  cpuMillis: z
    .number()
    .int()
    .min(LIMITS.container.minCpuMillis)
    .max(LIMITS.container.maxCpuMillis)
    .default(250),
  memoryMb: z.number().int().min(LIMITS.container.minMemoryMb).max(LIMITS.container.maxMemoryMb).default(256),
  volumeMountPath: volumePathSchema.nullable().default(null),
});

export type ServiceSettings = z.infer<typeof serviceSettingsSchema>;
export type ServiceSettingsInput = z.input<typeof serviceSettingsSchema>;

/** Returns human readable problems that depend on more than one field. */
export function settingsProblems(type: 'api' | 'site' | 'bot', settings: ServiceSettings): string[] {
  const problems: string[] = [];
  if (type === 'bot') {
    if (settings.port !== null || settings.healthPath !== null) {
      problems.push('Bots não têm porta pública nem verificação de saúde HTTP.');
    }
    if (settings.runtime === 'static') problems.push('Um bot não pode usar a receita de site estático.');
  } else {
    if (settings.port === null) problems.push('Informe a porta interna em que o serviço escuta.');
    if (settings.healthPath === null) problems.push('Informe o caminho de verificação de saúde.');
  }
  if ((settings.runtime === 'node' || settings.runtime === 'python') && !settings.startCommand) {
    problems.push('Informe o comando de início.');
  }
  return problems;
}
