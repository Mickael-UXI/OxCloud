import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LIMITS } from '@oxcloud/config';
import { type BuildEvent, type BuildRequest, VARIABLE_KEY_PATTERN } from '@oxcloud/contracts';
import type Docker from 'dockerode';
import type { RunnerConfig } from './config.ts';
import { copyContext } from './context.ts';
import { LABELS } from './engine.ts';
import { type ProjectFiles, renderRecipe, validateDockerfile } from './recipes.ts';
import { RunnerProblem } from './state.ts';

async function exists(path: string) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function inspectProject(context: string): Promise<ProjectFiles> {
  const read = async (name: string) => {
    const path = join(context, name);
    const info = await lstat(path).catch(() => null);
    return info?.isFile() ? readFile(path, 'utf8') : null;
  };
  const manifest = await read('package.json');
  let packageJson: ProjectFiles['packageJson'] = null;
  if (manifest) {
    try {
      packageJson = JSON.parse(manifest);
    } catch {
      throw new RunnerProblem('CONFIG_INVALID', 'package.json não é um JSON válido.');
    }
  }
  let lockfile: ProjectFiles['lockfile'] = null;
  for (const name of ['pnpm-lock.yaml', 'yarn.lock', 'package-lock.json'] as const) {
    if (await exists(join(context, name))) {
      lockfile = name;
      break;
    }
  }
  const requirements = await read('requirements.txt');
  return {
    packageJson,
    lockfile,
    hasRequirements: Boolean(requirements?.split('\n').some((l) => l.trim() && !l.startsWith('#'))),
  };
}

export async function buildImage(
  docker: Docker,
  config: RunnerConfig,
  request: BuildRequest,
  emit: (event: BuildEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const work = join(config.dataDir, 'builds', randomBytes(12).toString('hex'));
  const context = join(work, 'context');
  try {
    const source = join(config.dataDir, 'sources', request.sourceId);
    if (!(await exists(source))) {
      throw new RunnerProblem('SOURCE_UNAVAILABLE', 'O código da publicação não está mais disponível.');
    }
    await mkdir(work, { recursive: true });
    await copyContext(source, request.recipe.rootDir, context);

    const secretKeys = Object.keys(request.buildSecrets).filter((key) => VARIABLE_KEY_PATTERN.test(key));
    let dockerfile = join(context, 'Dockerfile');
    let offline = false;
    if (request.recipe.runtime === 'dockerfile') {
      const info = await lstat(dockerfile).catch(() => null);
      if (!info?.isFile()) {
        throw new RunnerProblem('CONFIG_INVALID', 'Nenhum Dockerfile foi encontrado no diretório raiz.');
      }
      validateDockerfile(await readFile(dockerfile, 'utf8'), config.prefix);
    } else {
      const recipe = renderRecipe(request.recipe, await inspectProject(context), secretKeys);
      dockerfile = join(work, 'Dockerfile');
      await writeFile(dockerfile, recipe.dockerfile);
      offline = recipe.offline;
    }

    // Unguessable tag: another environment cannot name this image in a FROM line.
    const tag = `${config.prefix}-img/${randomBytes(16).toString('hex')}:build`;
    const iidFile = join(work, 'image-id');
    const args = [
      'buildx',
      'build',
      '--builder',
      config.builder,
      '--load',
      '--progress=plain',
      '--provenance=false',
      '--iidfile',
      iidFile,
      '--tag',
      tag,
      '--label',
      `${LABELS.prefix}=${config.prefix}`,
      '--label',
      `${LABELS.env}=${request.envId}`,
      '--build-arg',
      `BUILDKIT_CACHE_MOUNT_NS=${request.envId}`,
      '--file',
      dockerfile,
    ];
    if (offline) args.push('--network', 'none');
    const secretEnv: Record<string, string> = {};
    secretKeys.forEach((key, index) => {
      const holder = `OXC_BUILD_SECRET_${index}`;
      secretEnv[holder] = request.buildSecrets[key]!;
      args.push('--secret', `id=${key},env=${holder}`);
    });
    args.push(context);

    await runBuild(args, secretEnv, emit, signal);

    const imageId = (await readFile(iidFile, 'utf8')).trim();
    const image = await docker.getImage(imageId).inspect();
    if (Object.keys(image.Config.Volumes ?? {}).length > 0) {
      await docker
        .getImage(tag)
        .remove()
        .catch(() => {});
      throw new RunnerProblem(
        'IMAGE_REJECTED',
        'A imagem declara VOLUME, que escaparia do controle de disco. Use uma imagem base sem volumes.',
      );
    }
    emit({ type: 'result', imageId, imageTag: tag, sizeBytes: image.Size });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function runBuild(
  args: string[],
  secretEnv: Record<string, string>,
  emit: (event: BuildEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    // No shell: every value is one argv element.
    const child = spawn('docker', args, {
      env: { ...process.env, ...secretEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let lines = 0;
    let timedOut = false;
    const forward = (stream: NodeJS.ReadableStream) => {
      let buffer = '';
      stream.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const parts = buffer.split('\n');
        buffer = parts.pop()!.slice(-LIMITS.logs.maxLineBytes);
        for (const line of parts) {
          lines += 1;
          if (lines <= LIMITS.build.maxLogLines) emit({ type: 'log', line });
          else if (lines === LIMITS.build.maxLogLines + 1) {
            emit({ type: 'log', line: '[saída do build truncada pelo limite de linhas]' });
          }
        }
      });
    };
    forward(child.stdout);
    forward(child.stderr);
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, LIMITS.build.timeoutMs);
    signal.addEventListener('abort', kill, { once: true });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
      if (code === 0) resolve();
      else if (timedOut) {
        reject(new RunnerProblem('BUILD_TIMEOUT', 'O build ultrapassou o tempo máximo permitido.'));
      } else if (signal.aborted) {
        reject(new RunnerProblem('BUILD_CANCELED', 'O build foi interrompido.'));
      } else {
        reject(
          new RunnerProblem('BUILD_FAILED', 'O build falhou. Confira as linhas de erro nos logs de build.'),
        );
      }
    });
  });
}
