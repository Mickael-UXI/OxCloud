/**
 * Prepares a fresh checkout: writes .env with random secrets, starts PostgreSQL and
 * Redis with Compose and applies the migrations. Safe to run again.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '@oxcloud/db/migrate';

const root = fileURLToPath(new URL('..', import.meta.url));
const envPath = `${root}/.env`;

const secrets: Record<string, () => string> = {
  POSTGRES_PASSWORD: () => randomBytes(24).toString('base64url'),
  OXCLOUD_MASTER_KEY: () => randomBytes(32).toString('base64'),
  OXCLOUD_AUTH_SECRET: () => randomBytes(32).toString('base64url'),
  OXCLOUD_RUNNER_SECRET: () => randomBytes(32).toString('base64url'),
  OXCLOUD_SETUP_TOKEN: () => randomBytes(18).toString('base64url'),
};

function fail(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

/** Fills only the secrets that are still empty, so existing values are never replaced. */
function writeEnvFile(): boolean {
  const existed = existsSync(envPath);
  const lines = readFileSync(existed ? envPath : `${root}/.env.example`, 'utf8').split('\n');
  const values = new Map<string, string>();
  for (const line of lines) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) values.set(match[1]!, match[2]!);
  }
  for (const [key, generate] of Object.entries(secrets)) {
    if (!values.get(key)) values.set(key, generate());
  }
  const database = values.get('DATABASE_URL') ?? '';
  if (!database || database.includes(':SENHA@')) {
    const password = encodeURIComponent(values.get('POSTGRES_PASSWORD')!);
    values.set('DATABASE_URL', `postgres://oxcloud:${password}@127.0.0.1:55432/oxcloud`);
  }
  const written = new Set<string>();
  const output = lines.map((line) => {
    const match = /^([A-Z0-9_]+)=/.exec(line);
    if (!match) return line;
    written.add(match[1]!);
    return `${match[1]}=${values.get(match[1]!)}`;
  });
  for (const [key, value] of values) if (!written.has(key)) output.push(`${key}=${value}`);
  writeFileSync(envPath, output.join('\n'), { mode: 0o600 });
  chmodSync(envPath, 0o600);
  return !existed;
}

function requireDocker() {
  const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' });
  if (result.status !== 0) {
    fail('O Docker não está disponível. Instale o Docker Engine (ou Desktop) e inicie o serviço.');
  }
  if (spawnSync('docker', ['compose', 'version']).status !== 0) {
    fail('O plugin "docker compose" não foi encontrado.');
  }
}

requireDocker();
const created = writeEnvFile();
console.log(created ? '.env criado com segredos novos.' : '.env existente mantido.');

console.log('Iniciando PostgreSQL e Redis...');
execFileSync(
  'docker',
  ['compose', '--env-file', envPath, '-f', `${root}/infra/compose.yml`, 'up', '-d', '--wait'],
  {
    stdio: 'inherit',
  },
);

process.loadEnvFile(envPath);
try {
  await runMigrations(process.env.DATABASE_URL!);
} catch (error) {
  const message = error instanceof Error ? `${error.message} ${String(error.cause ?? '')}` : String(error);
  if (message.includes('password authentication failed')) {
    fail(
      'O volume do PostgreSQL foi criado com outra senha. Restaure o .env anterior ou, se os dados\n' +
        'locais puderem ser apagados, rode: docker compose --env-file .env -f infra/compose.yml down -v',
    );
  }
  throw error;
}
console.log('Banco atualizado.');

console.log('Baixando as imagens base usadas nas publicações...');
for (const image of ['caddy:2-alpine', 'node:22-alpine', 'python:3.13-alpine']) {
  if (spawnSync('docker', ['pull', '--quiet', image], { stdio: 'inherit' }).status !== 0) {
    console.warn(`Não foi possível baixar ${image}; o download será tentado na primeira publicação.`);
  }
}

console.log(`
Pronto. Próximos passos:
  1. pnpm dev
  2. Abra http://localhost:3000 e crie a primeira conta.
     O código de configuração está no .env, na variável OXCLOUD_SETUP_TOKEN.
  3. Em outro terminal, "pnpm demo" publica a API de exemplo e testa falha e reversão.
`);
