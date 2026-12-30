import { loadEnv } from '@oxcloud/config';
import { runnerConfigFromEnv, startRunner } from './app.ts';

const config = runnerConfigFromEnv(loadEnv());
const runner = await startRunner(config);
console.log(`[runner] agente privado em http://${config.host}:${config.port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    runner.close().finally(() => process.exit(0));
  });
}
