import { LIMITS } from '@oxcloud/config';
import type { LogLine } from '@oxcloud/contracts';

/** "2026-01-01T10:00:00.123456789Z" to the "seconds.nanoseconds" form the engine accepts. */
export function engineSince(ts: string): string {
  const match = /^(.+?)(?:\.(\d+))?Z$/.exec(ts);
  if (!match) return '0';
  const seconds = Math.floor(Date.parse(`${match[1]}Z`) / 1000);
  return `${seconds}.${(match[2] ?? '').padEnd(9, '0').slice(0, 9)}`;
}

/**
 * Parses the engine's multiplexed log frames. Lines longer than one engine buffer
 * arrive as several frames without a newline and are rejoined here.
 */
export function createLogParser(emit: (line: LogLine) => void) {
  let pending = Buffer.alloc(0);
  const partial = new Map<number, { ts: string; text: string; truncated: boolean }>();

  function handle(stream: number, payload: string) {
    const space = payload.indexOf(' ');
    const ts = payload.slice(0, space);
    const content = payload.slice(space + 1);
    const complete = content.endsWith('\n');
    const current = partial.get(stream) ?? { ts, text: '', truncated: false };
    current.text += complete ? content.slice(0, -1) : content;
    if (current.text.length > LIMITS.logs.maxLineBytes) {
      current.text = current.text.slice(0, LIMITS.logs.maxLineBytes);
      current.truncated = true;
    }
    if (!complete) {
      partial.set(stream, current);
      return;
    }
    partial.delete(stream);
    emit({
      ts: current.ts,
      stream: stream === 2 ? 'stderr' : 'stdout',
      line: current.text.replace(/\r$/, ''),
      truncated: current.truncated,
    });
  }

  return (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 8) {
      const size = pending.readUInt32BE(4);
      if (pending.length < 8 + size) break;
      handle(pending[0]!, pending.toString('utf8', 8, 8 + size));
      pending = pending.subarray(8 + size);
    }
  };
}
