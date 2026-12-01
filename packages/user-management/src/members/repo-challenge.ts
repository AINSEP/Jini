import { MagicLinkTokenRejectedError } from "./types.js";

/** Check before stamping; the adapters still own atomicity and workspace scoping. */
export function requireConsumableChallenge<T extends { expiresAt: string; consumedAt?: string | null | undefined }>({ challenge, id, nowIso }: {
  challenge: T | null | undefined; id: string; nowIso: string;
}, _options: Record<string, never> = {}): T {
  if (!challenge) throw new MagicLinkTokenRejectedError({ id, reason: "not_found" });
  if (challenge.expiresAt <= nowIso) throw new MagicLinkTokenRejectedError({ id, reason: "expired" });
  if (challenge.consumedAt) throw new MagicLinkTokenRejectedError({ id, reason: "already_consumed" });
  return challenge;
}
