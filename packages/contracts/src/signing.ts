import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MAX_SKEW_MS = 60_000;

export const SIGNATURE_HEADERS = {
  timestamp: 'x-oxc-timestamp',
  nonce: 'x-oxc-nonce',
  signature: 'x-oxc-signature',
} as const;

function digest(
  secret: string,
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  body: string,
) {
  const bodyHash = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', secret)
    .update(`${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`)
    .digest('hex');
}

/** Headers that authenticate one command sent to the runner. */
export function signRequest(
  secret: string,
  method: string,
  path: string,
  body = '',
  now = Date.now(),
): Record<string, string> {
  const timestamp = String(now);
  const nonce = randomBytes(16).toString('hex');
  return {
    [SIGNATURE_HEADERS.timestamp]: timestamp,
    [SIGNATURE_HEADERS.nonce]: nonce,
    [SIGNATURE_HEADERS.signature]: digest(secret, method, path, timestamp, nonce, body),
  };
}

export function createVerifier(secret: string) {
  const seen = new Map<string, number>();
  return (
    headers: Record<string, string | string[] | undefined>,
    method: string,
    path: string,
    body: string,
    now = Date.now(),
  ): boolean => {
    const timestamp = headers[SIGNATURE_HEADERS.timestamp];
    const nonce = headers[SIGNATURE_HEADERS.nonce];
    const signature = headers[SIGNATURE_HEADERS.signature];
    if (typeof timestamp !== 'string' || typeof nonce !== 'string' || typeof signature !== 'string') {
      return false;
    }
    const age = Math.abs(now - Number(timestamp));
    if (!Number.isFinite(age) || age > MAX_SKEW_MS) return false;
    const expected = Buffer.from(digest(secret, method, path, timestamp, nonce, body));
    const received = Buffer.from(signature);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return false;
    for (const [key, expiry] of seen) if (expiry < now) seen.delete(key);
    if (seen.has(nonce)) return false;
    seen.set(nonce, now + 2 * MAX_SKEW_MS);
    return true;
  };
}
