import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { timingSafeTokenMatch } from '@jini-ai/core';

/** Signs and reads credentials under one per-instance key: a payload and its HMAC, expiring by the instance's own clock. */
export function createCredentialCodec({ now }: { now: () => number }, _optional: Record<string, never> = {}) {
  const key = randomBytes(32);
  const sign = (text: string) => createHmac('sha256', key).update(text).digest('base64url');
  const mint = (value: Record<string, unknown>) => { const payload = Buffer.from(JSON.stringify(value)).toString('base64url'); return `${payload}.${sign(payload)}`; };
  function read(value: string): Record<string, unknown> | null {
    if (value.length > 1024) return null;
    const parts = value.split('.');
    if (parts.length !== 2) return null;
    const [payload, signature] = parts;
    if (!payload || !signature) return null;
    const expected = sign(payload);
    // The shared matcher checks UTF-8 byte lengths before native comparison can throw.
    if (!timingSafeTokenMatch({ presented: signature, expected, timingSafeEqual: ({ left, right }) => timingSafeEqual(left, right) })) return null;
    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return typeof parsed.expires === 'number' && parsed.expires > now() ? parsed : null;
    } catch { return null; }
  }
  return { mint, read };
}
