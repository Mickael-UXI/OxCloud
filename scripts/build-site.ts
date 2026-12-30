/**
 * Builds the public presentation page into apps/web/site/out as plain files that any
 * static host can serve. The panel and the platform are not part of it.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { contactLink } from '../apps/web/site/contact.ts';

const web = fileURLToPath(new URL('../apps/web/', import.meta.url));
const site = `${web}site/`;

try {
  contactLink(process.env.SITE_CONTACT_URL);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

// Read by static hosts such as Cloudflare Pages. The page talks to no other origin.
const HEADERS = `/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
`;

rmSync(`${site}public`, { recursive: true, force: true });
rmSync(`${site}out`, { recursive: true, force: true });
mkdirSync(`${site}public`, { recursive: true });
for (const folder of ['brand', 'screens']) {
  cpSync(`${web}public/${folder}`, `${site}public/${folder}`, { recursive: true });
}
writeFileSync(`${site}public/_headers`, HEADERS);

const next = createRequire(`${web}package.json`).resolve('next/dist/bin/next');
const built = spawnSync(process.execPath, [next, 'build', 'site'], { cwd: web, stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);
console.log('Página pronta em apps/web/site/out');
