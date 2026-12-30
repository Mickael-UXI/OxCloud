import type { Duplex } from 'node:stream';
import { LIMITS } from '@oxcloud/config';
import type Docker from 'dockerode';
import type { WebSocket } from 'ws';
import { execIn } from './engine.ts';

const MARKER = '__OXC_SHELL__';
const MAX_INPUT = 16 * 1024;

/** Kills every process of the terminal session, which closing the stream alone does not. */
const KILL_SESSION = `for p in /proc/[0-9]*; do s=$(sed 's/.*) //' "$p/stat" 2>/dev/null | cut -d' ' -f4); [ "$s" = "$1" ] && kill -9 "\${p#/proc/}" 2>/dev/null; done; true`;

const clamp = (value: unknown, fallback: number) =>
  Math.min(500, Math.max(2, Math.floor(Number(value) || fallback)));

export interface TerminalRequest {
  containerName: string;
  cols: unknown;
  rows: unknown;
}

/** Bridges a WebSocket to an unprivileged shell inside exactly one container. */
export async function openTerminal(docker: Docker, socket: WebSocket, request: TerminalRequest) {
  const send = (message: Record<string, unknown>) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const container = docker.getContainer(request.containerName);
  const hasShell = await execIn(docker, request.containerName, ['/bin/sh', '-c', 'true'])
    .then((result) => result.exitCode === 0)
    .catch(() => false);
  if (!hasShell) {
    send({ type: 'unavailable', message: 'Esta imagem não inclui um shell.' });
    socket.close(1000);
    return;
  }

  const exec = await container.exec({
    Cmd: ['/bin/sh', '-c', `echo "${MARKER} $$"; exec /bin/sh -i`],
    Env: ['TERM=xterm-256color'],
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
  });
  const stream = (await exec.start({ hijack: true, stdin: true, Tty: true })) as Duplex;
  await exec.resize({ w: clamp(request.cols, 80), h: clamp(request.rows, 24) }).catch(() => {});

  let shellPid = '';
  let head = '';
  let closed = false;
  const lifetime = setTimeout(
    () => socket.close(1000, 'Tempo máximo da sessão'),
    LIMITS.terminal.maxSessionMs,
  );

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    clearTimeout(lifetime);
    stream.destroy();
    if (shellPid) {
      await execIn(docker, request.containerName, ['/bin/sh', '-c', KILL_SESSION, 'sh', shellPid]).catch(
        () => {},
      );
    }
  };

  stream.on('data', (chunk: Buffer) => {
    let text = chunk.toString('utf8');
    if (!shellPid) {
      head += text;
      const match = new RegExp(`${MARKER} (\\d+)\\r?\\n`).exec(head);
      if (!match) return;
      shellPid = match[1]!;
      text = head.slice(match.index + match[0].length);
      send({ type: 'ready' });
    }
    if (text) send({ type: 'output', data: text });
  });
  stream.on('end', () => {
    send({ type: 'exit' });
    socket.close(1000);
  });
  stream.on('error', () => socket.close(1011));

  socket.on('message', (raw) => {
    let message: { type?: string; data?: unknown; cols?: unknown; rows?: unknown };
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (message.type === 'input' && typeof message.data === 'string') {
      stream.write(message.data.slice(0, MAX_INPUT));
    } else if (message.type === 'resize') {
      exec.resize({ w: clamp(message.cols, 80), h: clamp(message.rows, 24) }).catch(() => {});
    }
  });
  socket.on('close', () => void cleanup());
  if (socket.readyState !== socket.OPEN) await cleanup();
}
