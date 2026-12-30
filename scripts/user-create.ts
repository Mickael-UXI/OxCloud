/** Creates a local account while public sign up stays closed. */
import { createAuth } from '@oxcloud/api/auth';
import { LIMITS, loadEnv } from '@oxcloud/config';
import { createDatabase } from '@oxcloud/db';
import { ask } from './lib/prompt.ts';

const env = loadEnv();
const [emailArgument, ...nameParts] = process.argv.slice(2);
const email = emailArgument ?? (await ask('E-mail: '));
const name = nameParts.join(' ') || (await ask('Nome: '));
const password = process.env.OXCLOUD_NEW_PASSWORD ?? (await ask('Senha: ', { hidden: true }));

if (!email.includes('@') || !name || password.length < LIMITS.auth.minPasswordLength) {
  console.error(
    `Informe um e-mail, um nome e uma senha com ${LIMITS.auth.minPasswordLength} caracteres ou mais.`,
  );
  process.exit(1);
}

const { db, close } = createDatabase(env.DATABASE_URL);
try {
  await createAuth(env, db).api.signUpEmail({ body: { email, name, password } });
  console.log(`Conta criada para ${email}.`);
} catch (error) {
  console.error(`Não foi possível criar a conta: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await close();
}
