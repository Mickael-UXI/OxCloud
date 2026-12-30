import { LIMITS } from '@oxcloud/config';
import type { LogSource } from '@oxcloud/contracts';
import { type Database, schema } from '@oxcloud/db';
import { sql } from 'drizzle-orm';
import { detectLevel, sanitizeLine } from './redact.ts';

export interface NewLog {
  environmentId: string;
  applicationId: string;
  deploymentId?: string | null;
  instanceId?: string | null;
  source: LogSource;
  stream: 'stdout' | 'stderr' | 'system';
  message: string;
  ts?: Date;
  truncated?: boolean;
  sourceCursor?: string | null;
}

export type LogNotifier = (environmentId: string) => void;

export const logChannel = (environmentId: string) => `oxc:logs:${environmentId}`;

/**
 * The per-environment advisory lock is held until commit, so identifiers become
 * visible in increasing order and a reader's cursor never skips a late row.
 */
export async function appendLogs(
  db: Database,
  entries: NewLog[],
  redact: (line: string) => string,
  notify?: LogNotifier,
): Promise<void> {
  const byEnvironment = Map.groupBy(entries, (entry) => entry.environmentId);
  for (const [environmentId, group] of byEnvironment) {
    const rows = group.map((entry) => {
      const clean = redact(sanitizeLine(entry.message));
      const truncated = clean.length > LIMITS.logs.maxLineBytes;
      const message = truncated ? clean.slice(0, LIMITS.logs.maxLineBytes) : clean;
      return {
        ...entry,
        ts: entry.ts ?? new Date(),
        message,
        truncated: truncated || Boolean(entry.truncated),
        level: detectLevel(message),
      };
    });
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${environmentId}))`);
      await tx.insert(schema.logEntries).values(rows).onConflictDoNothing();
    });
    notify?.(environmentId);
  }
}
