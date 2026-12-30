/**
 * Bundles the API, the worker and the private agent. Workspace packages are compiled
 * into each bundle; dependencies from the registry stay external and are loaded from
 * node_modules at run time.
 */
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));

const externalRegistryPackages: Plugin = {
  name: 'external-registry-packages',
  setup(bundler) {
    bundler.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path.startsWith('@oxcloud/') ? undefined : { path: args.path, external: true },
    );
  },
};

for (const app of ['api', 'worker', 'runner']) {
  const directory = `${root}apps/${app}`;
  rmSync(`${directory}/dist`, { recursive: true, force: true });
  await build({
    entryPoints: [`${directory}/src/main.ts`],
    outfile: `${directory}/dist/main.js`,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: true,
    plugins: [externalRegistryPackages],
    logLevel: 'warning',
  });
  const size = readFileSync(`${directory}/dist/main.js`).length;
  console.log(`apps/${app}/dist/main.js (${Math.round(size / 1024)} KiB)`);
}
