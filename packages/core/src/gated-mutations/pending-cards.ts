import type { Clock } from '../primitives/index.js';
import type { IssuedApproval, IssuedApprovalStore } from './gateway.js';

export interface PendingApprovalCard extends IssuedApproval {
  expiresAt: string;
  /** Snapshot of the reviewed plan details. Details must be structured-cloneable. */
  details: unknown;
}

type Selection = { ownerPrincipalId: string };
type ActivationCards = { ids: Set<string>; stopWatching: () => void };
type Entry = { card: PendingApprovalCard; signal?: AbortSignal };

/** Instance-owned store. Pass it as GatewayDeps.issuedApprovals and use the same clock as the gateway.
 * Hosts must authenticate the owner before exposing list or dismiss. IDs remain reserved for the
 * life of the store, including after claim, dismissal, expiration or activation revocation.
 */
export function createPendingApprovalStore({ clock }: { clock: Clock }): IssuedApprovalStore & {
  list(selection: Selection): PendingApprovalCard[];
  dismiss(selection: Selection & { planId: string }): boolean;
} {
  const issuedIds = new Set<string>();
  const pending = new Map<string, Entry>();
  const activations = new Map<AbortSignal, ActivationCards>();

  function remove(planId: string): boolean {
    const entry = pending.get(planId);
    // Missing cards have already been settled or never existed.
    if (!entry) return false;
    pending.delete(planId);
    const signal = entry.signal;
    const group = signal && activations.get(signal);
    group?.ids.delete(planId);
    // An activation may outlive all its currently issued cards.
    if (signal && group?.ids.size === 0) {
      group.stopWatching();
      activations.delete(signal);
    }
    return true;
  }

  function track(signal: AbortSignal, planId: string): void {
    const existing = activations.get(signal);
    // Use one listener per activation even when a host issues many cards.
    if (existing) {
      existing.ids.add(planId);
      return;
    }
    const ids = new Set([planId]);
    const revoked = AbortSignal.any([signal]);
    const clear = () => { for (const id of ids) remove(id); };
    revoked.addEventListener('abort', clear, { once: true });
    activations.set(signal, { ids, stopWatching: () => revoked.removeEventListener('abort', clear) });
  }

  function getPending(planId: string, now: number): PendingApprovalCard | undefined {
    const entry = pending.get(planId);
    if (!entry) return undefined;
    // Expiration is inclusive, matching confirmation-token redemption.
    if (entry.signal?.aborted || now > Date.parse(entry.card.expiresAt)) {
      remove(planId);
      return undefined;
    }
    return entry.card;
  }

  return {
    requiresInputBinding: true,
    async save(card, context) {
      // A pending card without a deadline cannot participate in the issuance lifecycle.
      if (!context) throw new TypeError('Pending cards require issuance context.');
      const signal = context.activation?.signal;
      const snapshot = structuredClone({ ...card, details: context.details, expiresAt: context.expiresAt });
      // Owner resolution can yield while the activation is being revoked.
      signal?.throwIfAborted();
      if (issuedIds.has(card.planId)) throw new Error('Approval card ID already exists.');
      issuedIds.add(card.planId);
      pending.set(card.planId, { card: snapshot, ...(signal && { signal }) });
      if (signal) track(signal, card.planId);
    },
    async find(planId) {
      const card = getPending(planId, clock.nowMs());
      return card ? structuredClone(card) : null;
    },
    async tryClaim({ planId, now, expiresAt }) {
      const timestamp = Date.parse(now);
      const card = getPending(planId, timestamp);
      // The expiry minted for this token must match the originally issued deadline.
      return !!card && card.expiresAt === expiresAt && remove(planId);
    },
    list({ ownerPrincipalId }) {
      const cards: PendingApprovalCard[] = [];
      const now = clock.nowMs();
      for (const id of pending.keys()) {
        const card = getPending(id, now);
        if (card?.ownerPrincipalId === ownerPrincipalId) cards.push(structuredClone(card));
      }
      return cards;
    },
    dismiss({ planId, ownerPrincipalId }) {
      const card = getPending(planId, clock.nowMs());
      // Another owner must not be able to hide or invalidate the card.
      return card?.ownerPrincipalId === ownerPrincipalId && remove(planId);
    },
  };
}
