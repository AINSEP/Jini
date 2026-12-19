import { randomBytes } from 'node:crypto';
import { timingSafeTokenMatch } from './api-security-middleware.js';
import type { LocalAccessSecretStore } from './local-access-policy.js';

/** Maintains one outstanding pairing code per host session. New links replace old ones. */
export function createLocalAccessPairing(
  { origin, secret, path }: { origin: string; secret: LocalAccessSecretStore; path: string },
  { lifetimeMs = 120_000, now = Date.now }: { lifetimeMs?: number; now?: () => number } = {},
) {
  let pending: { code: string; expires: number } | undefined;
  return {
    link(): string {
      const link = new URL(origin);
      link.pathname = path;
      const code = randomBytes(32).toString('base64url');
      pending = { code, expires: now() + lifetimeMs };
      link.searchParams.set('code', code);
      return link.href;
    },
    redeem({ code }: { code: string | undefined }): string | undefined {
      if (pending === undefined) return undefined;
      // Expiration clears the code even if the injected clock is later moved backwards.
      if (pending.expires <= now()) {
        pending = undefined;
        return undefined;
      }
      if (!code || !timingSafeTokenMatch({ presented: code, expected: pending.code })) return undefined;
      pending = undefined;
      return secret.cookie({ origin });
    },
  };
}
