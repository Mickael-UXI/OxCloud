/**
 * The whole platform for one browser run: its own database, ports and containers,
 * plus a production build of the panel. Removed again when Playwright stops it.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestApi } from '../integration/api-client.ts';
import { probeServices, startPlatform } from '../integration/harness.ts';
import { API_URL, PANEL_PORT, PANEL_URL } from './settings.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const next = `${root}/apps/web/node_modules/.bin/next`;

const services = await probeServices();
if (!services.data || !services.docker) {
  console.error('PostgreSQL, Redis e Docker são necessários. Rode "pnpm setup:local" antes.');
  process.exit(1);
}

const webEnv = {
  ...process.env,
  NODE_ENV: 'production' as const,
  NEXT_PUBLIC_API_URL: API_URL,
  NEXT_TELEMETRY_DISABLED: '1',
};

const run = (args: string[]) => {
  const child = spawn(next, args, { cwd: `${root}/apps/web`, env: webEnv, stdio: 'inherit' });
  const exited = new Promise<number>((resolve) => child.once('exit', (code) => resolve(code ?? 1)));
  return { child, exited };
};

if ((await run(['build']).exited) !== 0) process.exit(1);

const platform = await startPlatform();
const api = await startTestApi(platform, { PANEL_URL, API_URL });
const web: ChildProcess = run(['start', '-H', '127.0.0.1', '-p', String(PANEL_PORT)]).child;

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  web.kill('SIGTERM');
  await api.close();
  await platform.destroy();
  process.exit(0);
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
