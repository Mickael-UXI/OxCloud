import { copyFile, lstat, mkdir, readdir, readlink, realpath, symlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { LIMITS } from '@oxcloud/config';
import { RunnerProblem } from './state.ts';

const EXCLUDED = /^(\.git|node_modules|\.env(\..*)?)$/;

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
};

/**
 * Copies an untrusted source tree into a clean build context, refusing links that
 * escape it, special files and excessive size.
 */
export async function copyContext(sourceRoot: string, rootDir: string, target: string): Promise<void> {
  const root = await realpath(sourceRoot);
  let base: string;
  try {
    base = await realpath(resolve(root, rootDir || '.'));
  } catch {
    throw new RunnerProblem('CONFIG_INVALID', `O diretório raiz "${rootDir}" não existe na origem.`);
  }
  if (!inside(root, base)) {
    throw new RunnerProblem('CONFIG_INVALID', 'O diretório raiz aponta para fora do projeto.');
  }

  let files = 0;
  let bytes = 0;
  async function walk(from: string, to: string): Promise<void> {
    await mkdir(to, { recursive: true });
    for (const name of await readdir(from)) {
      if (EXCLUDED.test(name)) continue;
      const source = join(from, name);
      const destination = join(to, name);
      const info = await lstat(source);
      files += 1;
      if (files > LIMITS.build.maxContextFiles) {
        throw new RunnerProblem('CONTEXT_TOO_LARGE', 'O projeto tem arquivos demais para o build.');
      }
      if (info.isSymbolicLink()) {
        const link = await readlink(source);
        if (isAbsolute(link) || !inside(base, resolve(dirname(source), link))) {
          throw new RunnerProblem('UNSAFE_SOURCE', `O link "${name}" aponta para fora do projeto.`);
        }
        await symlink(link, destination);
      } else if (info.isDirectory()) {
        await walk(source, destination);
      } else if (info.isFile()) {
        bytes += info.size;
        if (bytes > LIMITS.build.maxContextBytes) {
          throw new RunnerProblem('CONTEXT_TOO_LARGE', 'O projeto excede o tamanho máximo de build.');
        }
        await copyFile(source, destination);
      } else {
        throw new RunnerProblem('UNSAFE_SOURCE', `O arquivo "${name}" não é um arquivo comum.`);
      }
    }
  }
  await walk(base, target);
}
