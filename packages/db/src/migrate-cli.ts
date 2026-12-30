/** Applies pending migrations. Kept apart so that importing the library never runs them. */
import { runMigrations } from './migrate.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL não definido. Rode "pnpm setup:local".');
await runMigrations(url);
console.log('Migrations aplicadas.');
