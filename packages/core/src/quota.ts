import { LIMITS, type Plan, planById } from '@oxcloud/config';
import { schema, type Transaction } from '@oxcloud/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DomainError } from './errors.ts';

const { resourceReservations: reservations } = schema;

export interface SubscriptionState {
  planId: string;
  status: string;
  graceUntil: Date | null;
}

/** Paid limits survive a failed renewal only during the grace period. */
export function effectivePlan(subscription: SubscriptionState | undefined, now = new Date()): Plan {
  if (!subscription) return planById('free');
  if (subscription.status === 'canceled' || subscription.status === 'pending') return planById('free');
  if (subscription.status === 'past_due' && (!subscription.graceUntil || subscription.graceUntil < now)) {
    return planById('free');
  }
  return planById(subscription.planId);
}

export interface Usage {
  services: number;
  cpuMillis: number;
  memoryMb: number;
}

export async function reservedUsage(
  tx: Transaction,
  workspaceId: string,
  excludingEnvironmentId?: string,
): Promise<Usage> {
  const rows = await tx
    .select()
    .from(reservations)
    .where(
      and(
        eq(reservations.workspaceId, workspaceId),
        eq(reservations.kind, 'service'),
        isNull(reservations.releasedAt),
      ),
    );
  const others = rows.filter((row) => row.environmentId !== excludingEnvironmentId);
  return {
    services: others.length,
    cpuMillis: others.reduce((sum, row) => sum + row.cpuMillis, 0),
    memoryMb: others.reduce((sum, row) => sum + row.memoryMb, 0),
  };
}

async function lockWorkspaceAndNode(tx: Transaction, workspaceId: string) {
  // Fixed order (workspace, then node) so concurrent requests cannot deadlock. "No key" keeps
  // the lock compatible with the share locks that foreign key checks take on the same row.
  await tx.execute(sql`select id from workspaces where id = ${workspaceId} for no key update`);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('oxc:node-capacity'))`);
}

async function nodeUsage(tx: Transaction, excludingEnvironmentId: string) {
  const [row] = await tx
    .select({
      cpu: sql<number>`coalesce(sum(${reservations.cpuMillis}), 0)::int`,
      memory: sql<number>`coalesce(sum(${reservations.memoryMb}), 0)::int`,
    })
    .from(reservations)
    .where(
      and(
        isNull(reservations.releasedAt),
        sql`not (${reservations.environmentId} = ${excludingEnvironmentId} and ${reservations.kind} = 'service')`,
      ),
    );
  return row!;
}

export interface ReservationRequest {
  workspaceId: string;
  environmentId: string;
  deploymentId: string | null;
  cpuMillis: number;
  memoryMb: number;
}

/**
 * Reserves the plan slot of an environment and, when a version is already running,
 * the temporary capacity its replacement needs. Must run inside a transaction.
 */
export async function reserveCapacity(tx: Transaction, request: ReservationRequest): Promise<void> {
  await lockWorkspaceAndNode(tx, request.workspaceId);
  const [subscription] = await tx
    .select()
    .from(schema.subscriptions)
    .where(eq(schema.subscriptions.workspaceId, request.workspaceId));
  const plan = effectivePlan(subscription);

  const [current] = await tx
    .select()
    .from(reservations)
    .where(
      and(
        eq(reservations.environmentId, request.environmentId),
        eq(reservations.kind, 'service'),
        isNull(reservations.releasedAt),
      ),
    );
  const others = await reservedUsage(tx, request.workspaceId, request.environmentId);
  // Publishing again with the same size is never an expansion, even above a downgraded plan.
  const expands = !current || request.cpuMillis > current.cpuMillis || request.memoryMb > current.memoryMb;
  if (expands) {
    const exceeded: string[] = [];
    if (!current && others.services + 1 > plan.maxServices) {
      exceeded.push(`serviços ativos (${plan.maxServices})`);
    }
    if (others.cpuMillis + request.cpuMillis > plan.cpuMillis) {
      exceeded.push(`vCPU (${plan.cpuMillis / 1000})`);
    }
    if (others.memoryMb + request.memoryMb > plan.memoryMb) exceeded.push(`RAM (${plan.memoryMb} MiB)`);
    if (exceeded.length > 0) {
      throw new DomainError(
        'QUOTA_EXCEEDED',
        `O plano ${plan.label} não comporta este serviço. Limite atingido: ${exceeded.join(', ')}. Pare outro serviço, reduza os recursos ou mude de plano.`,
      );
    }
  }

  const node = await nodeUsage(tx, request.environmentId);
  const total = {
    cpu: node.cpu + request.cpuMillis + (current ? request.cpuMillis : 0),
    memory: node.memory + request.memoryMb + (current ? request.memoryMb : 0),
  };
  const headroomCpu = current ? LIMITS.node.candidateHeadroomCpuMillis : 0;
  const headroomMemory = current ? LIMITS.node.candidateHeadroomMemoryMb : 0;
  if (
    total.cpu > LIMITS.node.capacityCpuMillis + headroomCpu ||
    total.memory > LIMITS.node.capacityMemoryMb + headroomMemory
  ) {
    throw new DomainError('NO_CAPACITY', 'O nó não tem capacidade livre para este serviço agora.');
  }

  if (current) {
    await tx.insert(reservations).values({ ...request, kind: 'candidate' });
    await tx
      .update(reservations)
      .set({ cpuMillis: request.cpuMillis, memoryMb: request.memoryMb })
      .where(eq(reservations.id, current.id));
  } else {
    await tx.insert(reservations).values({ ...request, kind: 'service' });
  }
}

export async function releaseCandidate(
  tx: Transaction | import('@oxcloud/db').Database,
  deploymentId: string,
) {
  await tx
    .update(reservations)
    .set({ releasedAt: new Date() })
    .where(
      and(
        eq(reservations.deploymentId, deploymentId),
        eq(reservations.kind, 'candidate'),
        isNull(reservations.releasedAt),
      ),
    );
}

export async function releaseEnvironment(
  tx: Transaction | import('@oxcloud/db').Database,
  environmentId: string,
) {
  await tx
    .update(reservations)
    .set({ releasedAt: new Date() })
    .where(and(eq(reservations.environmentId, environmentId), isNull(reservations.releasedAt)));
}
