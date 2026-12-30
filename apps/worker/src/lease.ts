import { LIMITS } from '@oxcloud/config';
import { type Database, schema } from '@oxcloud/db';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';

const { environments } = schema;

export interface Lease {
  envId: string;
  token: number;
  /** False once another holder took the environment or renewal failed. */
  held(): boolean;
  release(): Promise<void>;
}

/**
 * Time limited ownership of one environment. Every acquisition raises the fencing
 * token, so commands from a previous holder are refused by the runner.
 */
export async function acquireLease(
  db: Database,
  envId: string,
  owner: string,
  options: { steal?: boolean } = {},
): Promise<Lease | null> {
  const expiry = () => sql`now() + ${LIMITS.deploy.leaseMs} * interval '1 millisecond'`;
  const free = or(isNull(environments.leaseOwner), lt(environments.leaseExpiresAt, sql`now()`));
  const [row] = await db
    .update(environments)
    .set({
      leaseOwner: owner,
      leaseExpiresAt: expiry(),
      fencingToken: sql`${environments.fencingToken} + 1`,
    })
    .where(and(eq(environments.id, envId), options.steal ? undefined : free))
    .returning({ token: environments.fencingToken });
  if (!row) return null;

  let alive = true;
  const mine = and(eq(environments.id, envId), eq(environments.fencingToken, row.token));
  const timer = setInterval(() => {
    db.update(environments)
      .set({ leaseExpiresAt: expiry() })
      .where(mine)
      .returning({ id: environments.id })
      .then((rows) => {
        if (rows.length === 0) alive = false;
      })
      .catch(() => {
        alive = false;
      });
  }, LIMITS.deploy.leaseRenewMs);

  return {
    envId,
    token: row.token,
    held: () => alive,
    async release() {
      clearInterval(timer);
      await db.update(environments).set({ leaseOwner: null, leaseExpiresAt: null }).where(mine);
    },
  };
}
