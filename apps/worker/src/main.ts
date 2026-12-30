import { loadEnv } from '@oxcloud/config';
import { startWorker, workerConfigFromEnv } from './app.ts';

const worker = await startWorker(workerConfigFromEnv(loadEnv()));
console.log('[worker] processando a fila');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    worker.close().finally(() => process.exit(0));
  });
}
