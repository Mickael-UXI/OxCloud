import { z } from 'zod';

const bool = z
  .enum(['true', 'false', ''])
  .optional()
  .transform((value) => value === 'true');

const optional = z
  .string()
  .optional()
  .transform((value) => (value ? value : undefined));

const port = z.coerce.number().int().min(1).max(65535);

const base64Key = z.string().refine((value) => Buffer.from(value, 'base64').length === 32, {
  message: 'deve ter 32 bytes codificados em base64',
});

const envSchema = z.object({
  OXCLOUD_MODE: z.enum(['local', 'production']).default('local'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  OXCLOUD_MASTER_KEY: base64Key,
  OXCLOUD_MASTER_KEY_VERSION: z.coerce.number().int().positive().default(1),
  OXCLOUD_PREVIOUS_MASTER_KEYS: optional,
  OXCLOUD_AUTH_SECRET: z.string().min(32),
  OXCLOUD_RUNNER_SECRET: z.string().min(32),
  OXCLOUD_SETUP_TOKEN: optional,
  PANEL_URL: z.url().default('http://localhost:3000'),
  API_URL: z.url().default('http://localhost:4000'),
  RUNNER_URL: z.url().default('http://127.0.0.1:4100'),
  APPS_DOMAIN: z.string().default('apps.localhost'),
  APPS_HTTP_PORT: port.default(8080),
  APPS_LOOPBACK_PORT_START: port.default(9100),
  APPS_LOOPBACK_PORT_END: port.default(9119),
  OXCLOUD_ALLOW_SIGNUP: bool,
  OXCLOUD_BUILDER: z.string().default('default'),
  OXCLOUD_DATA_DIR: z.string().default('.oxcloud'),
  OXCLOUD_RESOURCE_PREFIX: z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,20}$/)
    .default('oxc'),
  OXCLOUD_SUBNET_POOL: z
    .string()
    .regex(/^10\.\d{1,3}\.0\.0\/16$/, 'use um bloco 10.x.0.0/16')
    .default('10.213.0.0/16'),
  /** "auto" installs firewall rules when the runner has the privileges to do it. */
  OXCLOUD_EGRESS_FILTER: z.enum(['auto', 'off']).default('auto'),
  GITHUB_APP_ID: optional,
  GITHUB_APP_SLUG: optional,
  GITHUB_APP_CLIENT_ID: optional,
  GITHUB_APP_CLIENT_SECRET: optional,
  GITHUB_APP_PRIVATE_KEY_BASE64: optional,
  GITHUB_WEBHOOK_SECRET: optional,
  GITHUB_API_URL: z.url().default('https://api.github.com'),
  GITHUB_WEB_URL: z.url().default('https://github.com'),
  GITHUB_LOGIN_CLIENT_ID: optional,
  GITHUB_LOGIN_CLIENT_SECRET: optional,
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_PRICE_PRO: optional,
  STRIPE_PRICE_TEAM: optional,
  /** Points the billing client at another server; used by contract tests. */
  STRIPE_API_BASE: optional,
});

export type Env = z.infer<typeof envSchema>;

/** Parses the process environment and refuses to start with missing or weak settings. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuração inválida. Rode "pnpm setup:local" ou ajuste o .env:\n${problems}`);
  }
  const env = parsed.data;
  if (env.OXCLOUD_MODE === 'production') {
    if (!env.PANEL_URL.startsWith('https://') || !env.API_URL.startsWith('https://')) {
      throw new Error('O modo de produção exige PANEL_URL e API_URL com HTTPS.');
    }
    if (env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET) {
      throw new Error('STRIPE_WEBHOOK_SECRET é obrigatório quando STRIPE_SECRET_KEY está definido.');
    }
  }
  return env;
}

/** True for an address that only this machine can reach. */
export function isLoopbackUrl(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
}

export function githubAppConfigured(env: Env): boolean {
  return githubAppMissing(env).length === 0;
}

export function githubAppMissing(env: Env): string[] {
  const required = [
    'GITHUB_APP_ID',
    'GITHUB_APP_SLUG',
    'GITHUB_APP_CLIENT_ID',
    'GITHUB_APP_CLIENT_SECRET',
    'GITHUB_APP_PRIVATE_KEY_BASE64',
    'GITHUB_WEBHOOK_SECRET',
  ] as const;
  return required.filter((key) => !env[key]);
}

export function stripeConfigured(env: Env): boolean {
  return Boolean(
    env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_PRO && env.STRIPE_PRICE_TEAM,
  );
}
