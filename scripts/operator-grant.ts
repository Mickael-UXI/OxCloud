/** Grants or revokes the platform operator role, which is separate from workspace roles. */
import { loadEnv } from '@oxcloud/config';
import { audit } from '@oxcloud/core';
import { createDatabase, schema } from '@oxcloud/db';
import { sql } from 'drizzle-orm';

const [email, flag] = process.argv.slice(2);
if (!email || (flag && flag !== '--revoke')) {
  console.error('Uso: pnpm operator:grant <email> [--revoke]');
  process.exit(1);
}

const { db, close } = createDatabase(loadEnv().DATABASE_URL);
const granted = flag !== '--revoke';
const [user] = await db
  .update(schema.user)
  .set({ isOperator: granted })
  .where(sql`lower(${schema.user.email}) = ${email.toLowerCase()}`)
  .returning();
if (user) {
  await audit(db, {
    workspaceId: null,
    actorId: user.id,
    action: granted ? 'operator.grant' : 'operator.revoke',
    targetType: 'user',
    targetId: user.id,
    metadata: { via: 'cli' },
  });
  console.log(`${email}: acesso de operação ${granted ? 'concedido' : 'removido'}.`);
} else {
  console.error('Conta não encontrada.');
  process.exitCode = 1;
}
await close();
