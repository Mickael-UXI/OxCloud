import { type Executor, schema } from '@oxcloud/db';

export interface AuditInput {
  workspaceId: string | null;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  result?: 'success' | 'denied' | 'failure';
  requestId?: string | null;
  /** Never put secret values here. */
  metadata?: Record<string, unknown>;
}

export async function audit(db: Executor, input: AuditInput): Promise<void> {
  await db.insert(schema.auditEvents).values({ ...input, result: input.result ?? 'success' });
}

/** Stores the intention to run a job in the same transaction as the change that needs it. */
export async function enqueue(tx: Executor, type: JobType, payload: Record<string, unknown>): Promise<void> {
  await tx.insert(schema.outboxEvents).values({ type, payload });
}

export type JobType =
  'deployment.run' | 'environment.apply' | 'environment.destroy' | 'webhook.process' | 'domain.apply';
