import { LIMITS } from '@oxcloud/config';
import type { BuildRequest } from '@oxcloud/contracts';
import { RunnerProblem } from './state.ts';

export interface ProjectFiles {
  packageJson: { dependencies?: object; devDependencies?: object } | null;
  lockfile: 'package-lock.json' | 'pnpm-lock.yaml' | 'yarn.lock' | null;
  hasRequirements: boolean;
}

export interface Recipe {
  dockerfile: string;
  /** True when no step needs the network, so the build runs without it. */
  offline: boolean;
}

const UID = `${LIMITS.container.nonRootUid}`;
const SIMPLE_COMMAND = /^[A-Za-z0-9_\-./=:@, ]+$/;

/** Exec form keeps signals reaching the program; a shell is used only when the command needs one. */
function startInstruction(command: string): string {
  const parts = SIMPLE_COMMAND.test(command) && !command.includes('=') ? command.trim().split(/\s+/) : null;
  return `CMD ${JSON.stringify(parts ?? ['sh', '-c', command])}`;
}

function runInstruction(command: string, secretKeys: string[]): string {
  const mounts = secretKeys.map((key) => `--mount=type=secret,id=${key},env=${key} `).join('');
  return `RUN ${mounts}${JSON.stringify(['sh', '-c', command])}`;
}

function nodeInstall(files: ProjectFiles): string | null {
  const manifest = files.packageJson;
  const hasDependencies =
    Object.keys(manifest?.dependencies ?? {}).length > 0 ||
    Object.keys(manifest?.devDependencies ?? {}).length > 0;
  if (!hasDependencies) return null;
  switch (files.lockfile) {
    case 'pnpm-lock.yaml':
      return 'corepack enable && pnpm install --frozen-lockfile';
    case 'yarn.lock':
      return 'corepack enable && yarn install --frozen-lockfile';
    case 'package-lock.json':
      return 'npm ci --no-audit --no-fund';
    default:
      return 'npm install --no-audit --no-fund';
  }
}

const prepareData = `RUN mkdir -p /data && chown ${UID}:${UID} /data`;

function staticServer(port: number): string[] {
  return [
    'COPY <<"EOF" /etc/oxc-static.Caddyfile',
    '{',
    '  admin off',
    '  auto_https off',
    '  persist_config off',
    '}',
    `:${port} {`,
    '  root * /srv',
    '  respond /healthz "ok" 200',
    '  file_server',
    '}',
    'EOF',
    'ENV XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp',
    `USER ${UID}:${UID}`,
    'CMD ["/usr/local/bin/oxc-static","run","--config","/etc/oxc-static.Caddyfile","--adapter","caddyfile"]',
  ];
}

export function renderRecipe(
  recipe: BuildRequest['recipe'],
  files: ProjectFiles,
  secretKeys: string[] = [],
): Recipe {
  const lines: string[] = [];
  let offline = true;
  const network = (command: string) => {
    offline = false;
    lines.push(runInstruction(command, secretKeys));
  };
  const build = () => {
    if (recipe.buildCommand) network(recipe.buildCommand);
  };

  if (recipe.runtime === 'node') {
    lines.push('FROM node:22-alpine', 'WORKDIR /app', 'COPY . .');
    const install = nodeInstall(files);
    if (install) network(install);
    build();
    lines.push(
      prepareData,
      'ENV NODE_ENV=production',
      `USER ${UID}:${UID}`,
      startInstruction(recipe.startCommand!),
    );
  } else if (recipe.runtime === 'python') {
    lines.push('FROM python:3.13-alpine', 'WORKDIR /app', 'COPY . .');
    if (files.hasRequirements) network('pip install --no-cache-dir -r requirements.txt');
    build();
    lines.push(
      prepareData,
      'ENV PYTHONUNBUFFERED=1',
      `USER ${UID}:${UID}`,
      startInstruction(recipe.startCommand!),
    );
  } else if (recipe.runtime === 'static') {
    if (recipe.buildCommand) {
      lines.push('FROM node:22-alpine AS build', 'WORKDIR /app', 'COPY . .');
      const install = nodeInstall(files);
      if (install) network(install);
      build();
      lines.push('FROM caddy:2-alpine', `COPY --from=build /app/${recipe.outputDir || 'dist'}/ /srv/`);
    } else {
      lines.push('FROM caddy:2-alpine', `COPY ${recipe.outputDir ? `${recipe.outputDir}/` : '.'} /srv/`);
    }
    // Copying drops the file capability, which "no new privileges" would otherwise refuse.
    lines.push('RUN ["cp", "/usr/bin/caddy", "/usr/local/bin/oxc-static"]', ...staticServer(recipe.port!));
  } else {
    throw new RunnerProblem('CONFIG_INVALID', 'Receita desconhecida.');
  }
  return { dockerfile: `${lines.join('\n')}\n`, offline };
}

/**
 * A repository Dockerfile shares the daemon with other environments, so it may not
 * name platform images or raw identifiers, switch frontends or leave the sandbox.
 */
export function validateDockerfile(content: string, prefix: string): void {
  const reject = (message: string) => {
    throw new RunnerProblem('IMAGE_REJECTED', message);
  };
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    if (/^\s*#\s*(syntax|escape)\s*=/i.test(line)) {
      reject('Diretivas "# syntax=" e "# escape=" não são aceitas.');
    }
  }
  const instructions = lines
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
    .replace(/\\[ \t]*\n/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const forbidden = (reference: string) => {
    const value = reference.toLowerCase().replace(/^["']|["']$/g, '');
    if (value.includes('$')) reject('Referências de imagem com variáveis não são aceitas.');
    if (value.includes(`${prefix}-img`) || value.startsWith('sha256:') || /^[a-f0-9]{12,64}$/.test(value)) {
      reject('O Dockerfile não pode referenciar imagens internas da plataforma.');
    }
  };

  let hasFrom = false;
  for (const instruction of instructions) {
    const [keyword, ...rest] = instruction.split(/\s+/);
    const upper = keyword!.toUpperCase();
    if (upper === 'FROM') {
      hasFrom = true;
      const image = rest.find((part) => !part.startsWith('--'));
      if (image) forbidden(image);
    }
    if (upper === 'VOLUME') reject('VOLUME não é aceito. Use o volume configurado na plataforma.');
    if (upper === 'ONBUILD') reject('ONBUILD não é aceito.');
    for (const part of rest) {
      const from = /(?:^--from=|[=,]from=)([^,]+)/.exec(part);
      if (from) forbidden(from[1]!);
      if (part === '--security=insecure' || part === '--network=host') {
        reject(`A opção ${part} não é permitida.`);
      }
    }
  }
  if (!hasFrom) reject('O Dockerfile não tem uma instrução FROM.');
}
