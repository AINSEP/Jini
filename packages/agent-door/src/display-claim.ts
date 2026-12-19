export type DisplayClaimResult<T> =
  | { ok: true; requestId: string; plan: T }
  | { ok: false; reason: 'consumed' | 'denied' | 'expired' | 'changed' };

export interface DisplayClaim<T> {
  id: string;
  expiresAt: number;
  claim(input: { current: T; decision: 'confirm' | 'deny' }): DisplayClaimResult<T>;
  close(): void;
}

/** Prepare a private claim when the host displays an authorization for a specific plan. */
export function prepareDisplayClaim<T>(
  input: { plan: T; ttlMs: number; equals(current: T, stored: T): boolean },
  ports: { newId(): string; now(): number },
): DisplayClaim<T> {
  const plan = structuredClone(input.plan);
  const id = ports.newId();
  const expiresAt = ports.now() + input.ttlMs;
  let consumed = false;

  return {
    id,
    expiresAt,
    claim({ current, decision }) {
      if (consumed) return { ok: false, reason: 'consumed' };
      // Even a refusal or an exception in the host's plan comparison spends this card.
      consumed = true;
      if (decision === 'deny') return { ok: false, reason: 'denied' };
      // An invalid clock or non-finite deadline must refuse the claim.
      if (!Number.isFinite(expiresAt) || !(expiresAt - ports.now() > 0)) return { ok: false, reason: 'expired' };
      if (!input.equals(current, structuredClone(plan))) return { ok: false, reason: 'changed' };
      return { ok: true, requestId: id, plan };
    },
    close() { consumed = true; },
  };
}
