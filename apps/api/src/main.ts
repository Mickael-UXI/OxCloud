import { loadEnv } from '@oxcloud/config';
import { startApi } from './app.ts';

const env = loadEnv();
const api = await startApi(env);
console.log(`[api] pronta em ${env.API_URL}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    api.close().finally(() => process.exit(0));
  });
}
