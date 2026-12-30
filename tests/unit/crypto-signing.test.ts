import { randomBytes } from 'node:crypto';
import { createVerifier, signRequest } from '@oxcloud/contracts/signing';
import { decryptSecret, encryptSecret, keyRingFromEnv } from '@oxcloud/core';
import { describe, expect, it } from 'vitest';

const key = () => randomBytes(32).toString('base64');

describe('secret encryption', () => {
  const first = key();
  const ring = keyRingFromEnv({
    OXCLOUD_MASTER_KEY: first,
    OXCLOUD_MASTER_KEY_VERSION: 1,
    OXCLOUD_PREVIOUS_MASTER_KEYS: undefined,
  });

  it('binds the ciphertext to the record it belongs to', () => {
    const sealed = encryptSecret(ring, 'segredo', 'env-1:API_KEY');
    expect(sealed.ciphertext).not.toContain('segredo');
    expect(decryptSecret(ring, sealed.ciphertext, sealed.keyVersion, 'env-1:API_KEY')).toBe('segredo');
    expect(() => decryptSecret(ring, sealed.ciphertext, sealed.keyVersion, 'env-2:API_KEY')).toThrow();
  });

  it('still reads older values after the key is rotated', () => {
    const sealed = encryptSecret(ring, 'antigo', 'ctx');
    const rotated = keyRingFromEnv({
      OXCLOUD_MASTER_KEY: key(),
      OXCLOUD_MASTER_KEY_VERSION: 2,
      OXCLOUD_PREVIOUS_MASTER_KEYS: `1:${first}`,
    });
    expect(decryptSecret(rotated, sealed.ciphertext, sealed.keyVersion, 'ctx')).toBe('antigo');
    expect(encryptSecret(rotated, 'novo', 'ctx').keyVersion).toBe(2);
  });
});

describe('agent channel signature', () => {
  const secret = 'canal-de-teste';
  const path = '/v1/instances';

  it('accepts a signed command once and refuses a replay', () => {
    const verify = createVerifier(secret);
    const headers = signRequest(secret, 'POST', path, '{"a":1}', 1_000_000);
    expect(verify(headers, 'POST', path, '{"a":1}', 1_000_100)).toBe(true);
    expect(verify(headers, 'POST', path, '{"a":1}', 1_000_200)).toBe(false);
  });

  it('refuses a changed body, another path, another secret and old timestamps', () => {
    const verify = createVerifier(secret);
    const headers = signRequest(secret, 'POST', path, 'a', 1_000_000);
    expect(verify(headers, 'POST', path, 'b', 1_000_000)).toBe(false);
    expect(verify(headers, 'POST', '/v1/outro', 'a', 1_000_000)).toBe(false);
    expect(createVerifier('outro')(headers, 'POST', path, 'a', 1_000_000)).toBe(false);
    expect(verify(headers, 'POST', path, 'a', 1_000_000 + 120_000)).toBe(false);
  });
});
