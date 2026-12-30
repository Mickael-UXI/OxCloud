import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Env } from '@oxcloud/config';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface KeyRing {
  currentVersion: number;
  keys: Map<number, Buffer>;
}

/** Master keys live outside the database; older versions stay available during rotation. */
export function keyRingFromEnv(
  env: Pick<Env, 'OXCLOUD_MASTER_KEY' | 'OXCLOUD_MASTER_KEY_VERSION' | 'OXCLOUD_PREVIOUS_MASTER_KEYS'>,
): KeyRing {
  const keys = new Map<number, Buffer>();
  for (const entry of env.OXCLOUD_PREVIOUS_MASTER_KEYS?.split(',') ?? []) {
    const [version, material] = entry.split(':');
    const key = Buffer.from(material ?? '', 'base64');
    if (!version || key.length !== 32) throw new Error('OXCLOUD_PREVIOUS_MASTER_KEYS inválido.');
    keys.set(Number(version), key);
  }
  keys.set(env.OXCLOUD_MASTER_KEY_VERSION, Buffer.from(env.OXCLOUD_MASTER_KEY, 'base64'));
  return { currentVersion: env.OXCLOUD_MASTER_KEY_VERSION, keys };
}

/** `context` is authenticated, so a ciphertext cannot be moved to another record. */
export function encryptSecret(ring: KeyRing, plaintext: string, context: string) {
  const key = ring.keys.get(ring.currentVersion)!;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertext: Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64'),
    keyVersion: ring.currentVersion,
  };
}

export function decryptSecret(
  ring: KeyRing,
  ciphertext: string,
  keyVersion: number,
  context: string,
): string {
  const key = ring.keys.get(keyVersion);
  if (!key) throw new Error(`Chave mestra versão ${keyVersion} indisponível.`);
  const raw = Buffer.from(ciphertext, 'base64');
  const decipher = createDecipheriv(ALGORITHM, key, raw.subarray(0, IV_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString(
    'utf8',
  );
}

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

export const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
