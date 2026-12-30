/** Runs the runner, worker, API and panel together, with labelled output. */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '@oxcloud/config';
import { runMigrations } from '@oxcloud/db/migrate';

const root = fileURLToPath(new URL('..', import.meta.url));
if (!existsSync(`${root}/.env`)) {
  console.error('Arquivo .env ausente. Rode "pnpm setup:local" primeiro.');
  process.exit(1);
}
process.loadEnvFile(`${root}/.env`);
const env = loadEnv();

const portOf = (url: string, fallback: number) => Number(new URL(url).port) || fallback;
const panelPort = portOf(env.PANEL_URL, 3000);
const ports = [
  ['painel', panelPort],
  ['API', portOf(env.API_URL, 4000)],
  ['runner', portOf(env.RUNNER_URL, 4100)],
] as const;

const isFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });

for (const [name, port] of ports) {
  if (!(await isFree(port))) {
    console.error(`A porta ${port} (${name}) está ocupada. Feche o processo ou ajuste a URL no .env.`);
    process.exit(1);
  }
}

try {
  await runMigrations(env.DATABASE_URL);
} catch (error) {
  console.error('Não foi possível acessar o PostgreSQL. Rode "pnpm setup:local".', error);
  process.exit(1);
}

const processes: { name: string; command: string; args: string[]; cwd: string }[] = [
  { name: 'runner', command: 'tsx', args: ['apps/runner/src/main.ts'], cwd: root },
  { name: 'worker', command: 'tsx', args: ['apps/worker/src/main.ts'], cwd: root },
  { name: 'api', command: 'tsx', args: ['apps/api/src/main.ts'], cwd: root },
  {
    name: 'web',
    command: 'next',
    args: ['dev', '-H', '127.0.0.1', '-p', String(panelPort)],
    cwd: `${root}/apps/web`,
  },
];

const children: ChildProcess[] = [];
let stopping = false;

function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  const deadline = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 10_000);
  Promise.all(
    children.map((child) =>
      child.exitCode !== null || child.signalCode
        ? null
        : new Promise((resolve) => child.once('exit', resolve)),
    ),
  ).then(() => {
    clearTimeout(deadline);
    process.exit(code);
  });
}

for (const item of processes) {
  const binary = `${item.cwd}/node_modules/.bin/${item.command}`;
  const child = spawn(existsSync(binary) ? binary : `${root}/node_modules/.bin/${item.command}`, item.args, {
    cwd: item.cwd,
    env: { ...process.env, NEXT_PUBLIC_API_URL: env.API_URL, NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const label = `[${item.name}]`.padEnd(9);
  for (const [stream, target] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ] as const) {
    let rest = '';
    stream.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString('utf8')).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) target.write(`${label} ${line}\n`);
    });
  }
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`${label} encerrou com código ${code}. Parando os demais.`);
    stop(code ?? 1);
  });
  children.push(child);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
console.log(`Painel: ${env.PANEL_URL}  ·  API: ${env.API_URL}  ·  Ctrl+C encerra.`);
