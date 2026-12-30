/**
 * What a repository seems to be, from the names at its root and its package manifest. The
 * answer only fills in the form: whoever publishes can change every field before building.
 */
export interface Detection {
  runtime: 'node' | 'python' | 'static' | 'dockerfile' | null;
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'pip' | null;
  buildCommand: string | null;
  startCommand: string | null;
  outputDir: string | null;
}

const NOTHING: Detection = {
  runtime: null,
  packageManager: null,
  buildCommand: null,
  startCommand: null,
  outputDir: null,
};

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
] as const;

const NODE_ENTRIES = ['server.js', 'index.js', 'main.js', 'app.js'];
const PYTHON_ENTRIES = ['bot.py', 'main.py', 'app.py', 'server.py'];
/** Scripts this plain can run without npm in between, which keeps signals reaching Node. */
const PLAIN_NODE = /^node [\w./-]+$/;

interface Manifest {
  main?: unknown;
  scripts?: Record<string, unknown>;
}

function parse(text: string): Manifest | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Manifest) : null;
  } catch {
    return null;
  }
}

export function detectProject(
  files: string[],
  packageJson: string | null,
  type: 'api' | 'bot' | 'site',
): Detection {
  const has = (name: string) => files.includes(name);
  if (has('Dockerfile')) return { ...NOTHING, runtime: 'dockerfile' };

  if (has('package.json')) {
    const manifest = packageJson === null ? null : parse(packageJson);
    const packageManager = LOCKFILES.find(([file]) => has(file))?.[1] ?? 'npm';
    // npm runs scripts whatever installed the dependencies, and ships with the base image.
    const buildCommand = manifest?.scripts?.build ? 'npm run build' : null;
    if (type === 'site') {
      return {
        ...NOTHING,
        runtime: 'static',
        packageManager,
        buildCommand,
        outputDir: buildCommand ? 'dist' : null,
      };
    }
    const start = manifest?.scripts?.start;
    const entry = [typeof manifest?.main === 'string' ? manifest.main : null, ...NODE_ENTRIES].find(
      (name) => name !== null && has(name),
    );
    const startCommand =
      typeof start === 'string'
        ? PLAIN_NODE.test(start)
          ? start
          : 'npm start'
        : entry
          ? `node ${entry}`
          : null;
    return { ...NOTHING, runtime: 'node', packageManager, buildCommand, startCommand };
  }

  const entry = PYTHON_ENTRIES.find(has);
  if (type !== 'site' && (entry || has('requirements.txt'))) {
    return {
      ...NOTHING,
      runtime: 'python',
      packageManager: has('requirements.txt') ? 'pip' : null,
      startCommand: entry ? `python -u ${entry}` : null,
    };
  }
  if (type === 'site' && has('index.html')) return { ...NOTHING, runtime: 'static' };
  return NOTHING;
}
