import { PassThrough } from 'node:stream';
import Docker from 'dockerode';

export const LABELS = {
  prefix: 'io.oxcloud.prefix',
  env: 'io.oxcloud.env',
  deployment: 'io.oxcloud.deployment',
  role: 'io.oxcloud.role',
  spec: 'io.oxcloud.spec',
} as const;

export function createEngine() {
  return new Docker();
}

export const isNotFound = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
export const isConflict = (error: unknown) => (error as { statusCode?: number }).statusCode === 409;
export const isNotModified = (error: unknown) => (error as { statusCode?: number }).statusCode === 304;

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const MAX_EXEC_OUTPUT = 64 * 1024;

/** Runs a fixed command inside a managed container. Arguments are never shell-interpolated. */
export async function execIn(
  docker: Docker,
  containerName: string,
  command: string[],
  timeoutMs = 10_000,
): Promise<ExecResult> {
  const exec = await docker
    .getContainer(containerName)
    .exec({ Cmd: command, AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({ hijack: true, stdin: false });
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = '';
  let stderr = '';
  out.on('data', (chunk: Buffer) => {
    if (stdout.length < MAX_EXEC_OUTPUT) stdout += chunk.toString('utf8');
  });
  err.on('data', (chunk: Buffer) => {
    if (stderr.length < MAX_EXEC_OUTPUT) stderr += chunk.toString('utf8');
  });
  docker.modem.demuxStream(stream, out, err);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      stream.destroy();
      reject(new Error('Tempo esgotado ao executar comando no container.'));
    }, timeoutMs);
    stream.on('end', () => {
      clearTimeout(timer);
      resolve();
    });
    stream.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  const details = await exec.inspect();
  return { exitCode: details.ExitCode ?? -1, stdout, stderr };
}

export async function ensureImage(docker: Docker, image: string): Promise<void> {
  try {
    await docker.getImage(image).inspect();
  } catch (error) {
    if (!isNotFound(error)) throw error;
    const stream = await docker.pull(image);
    await new Promise<void>((resolve, reject) => {
      docker.modem.followProgress(stream, (failure) => (failure ? reject(failure) : resolve()));
    });
  }
}
