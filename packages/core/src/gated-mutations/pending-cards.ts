import { APPROVAL_SELF_RESPONSE, type ApprovalSchedulerPort } from '../approval.js';
import { ToolInputError } from '../tool-registry.js';
import type { Clock } from '../primitives/index.js';
import type { IssuedApproval, IssuedApprovalStore } from './gateway.js';

export interface PendingApprovalCard extends IssuedApproval {
  expiresAt: string;
  /** Snapshot of the reviewed plan details. Details must be structured-cloneable. */
  details: unknown;
}

type Selection = { ownerPrincipalId: string };
type ActivationCards = { ids: Set<string>; stopWatching: () => void };
type CardSelection = Selection & { planId: string };

const WAIT_FAILURES = {
  APPROVAL_CARD_EXPIRED: 'The approval card deadline passed before a reply arrived.',
  APPROVAL_ACTIVATION_REVOKED: 'The approval card activation was revoked before a reply arrived.',
  APPROVAL_CARD_DISMISSED: 'The approval card was dismissed before a reply arrived.',
  APPROVAL_CARD_CLAIMED: 'The approval card was claimed before a reply arrived.',
  APPROVAL_CARD_NOT_FOUND: 'No pending approval card was found for this owner and plan ID.',
} as const;

type WaitFailureCode = keyof typeof WAIT_FAILURES;
type WaitFailure = { ok: false; code: WaitFailureCode; message: string };
type WaitSuccess<TReply> = { ok: true; reply: TReply };
export type PendingApprovalReplyResult<TReply> = WaitSuccess<TReply> | WaitFailure;

type Entry<TReply> = {
  card: PendingApprovalCard;
  signal?: AbortSignal;
  replyResult?: Promise<PendingApprovalReplyResult<TReply>>;
  finishWait?: (result: PendingApprovalReplyResult<TReply>) => void;
};

function waitFailure(code: WaitFailureCode): WaitFailure {
  return { ok: false, code, message: WAIT_FAILURES[code] };
}

function unavailable(entry: Pick<Entry<unknown>, 'card' | 'signal'>, now: number): WaitFailureCode | undefined {
  // Revocation invalidates the activation even when the card deadline has also passed.
  if (entry.signal?.aborted) return 'APPROVAL_ACTIVATION_REVOKED';
  // Expiration is inclusive, matching confirmation-token redemption.
  if (now > Date.parse(entry.card.expiresAt)) return 'APPROVAL_CARD_EXPIRED';
  return undefined;
}

function pendingCardLifecycle<TReply>(clock: Clock) {
  const pending = new Map<string, Entry<TReply>>();
  const activations = new Map<AbortSignal, ActivationCards>();

  function remove(planId: string, reason: WaitFailureCode): boolean {
    const entry = pending.get(planId);
    // Missing cards have already been settled or never existed.
    if (!entry) return false;
    pending.delete(planId);
    entry.finishWait?.(waitFailure(reason));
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
    const clear = () => { for (const id of ids) remove(id, 'APPROVAL_ACTIVATION_REVOKED'); };
    revoked.addEventListener('abort', clear, { once: true });
    activations.set(signal, { ids, stopWatching: () => revoked.removeEventListener('abort', clear) });
  }

  function getPending(planId: string, now: number): PendingApprovalCard | undefined {
    const entry = pending.get(planId);
    if (!entry) return undefined;
    const reason = unavailable(entry, now);
    if (reason) {
      remove(planId, reason);
      return undefined;
    }
    return entry.card;
  }

  function startWait(entry: Entry<TReply>, scheduler: ApprovalSchedulerPort): Promise<PendingApprovalReplyResult<TReply>> {
    const { planId, expiresAt } = entry.card;
    const deadline = Date.parse(expiresAt);
    return new Promise(resolve => {
      let cancelTimer: (() => void) | undefined;
      function checkDeadline() {
        const left = deadline - clock.nowMs();
        // Timers can fire early, and JS timer delays cannot exceed the signed 32-bit range.
        if (left >= 0) {
          const handle = scheduler.schedule({ callback: checkDeadline, delayMs: Math.min(left + 1, 2_147_483_647) });
          cancelTimer = () => scheduler.cancel({ handle });
        } else {
          remove(planId, 'APPROVAL_CARD_EXPIRED');
        }
      }
      entry.finishWait = result => {
        cancelTimer?.();
        delete entry.finishWait;
        resolve(result);
      };
      checkDeadline();
    });
  }

  return { pending, getPending, remove, track, startWait };
}

/** Instance-owned store. Pass it as GatewayDeps.issuedApprovals and use the same clock as the gateway.
 * Hosts must authenticate the owner before exposing list, dismiss, or reply. IDs remain reserved for the
 * life of the store, including after claim, dismissal, expiration or activation revocation.
 * With humanOnly, only the authenticated host reply entry point may pass source: 'human'.
 */
export function createPendingApprovalStore<TReply = unknown>(
  { clock }: { clock: Clock },
  { humanOnly = false }: { humanOnly?: boolean } = {},
): IssuedApprovalStore & {
  list(selection: Selection): PendingApprovalCard[];
  dismiss(selection: CardSelection): boolean;
  /** Record one chat reply. The gateway still owns confirmation and claim. */
  reply(selection: CardSelection & { reply: TReply }, options?: { source?: 'human' }): boolean;
  waitForReply(selection: CardSelection, options: { scheduler: ApprovalSchedulerPort }): Promise<PendingApprovalReplyResult<TReply>>;
} {
  const issuedIds = new Set<string>();
  const { pending, getPending, remove, track, startWait } = pendingCardLifecycle<TReply>(clock);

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
      return !!card && card.expiresAt === expiresAt && remove(planId, 'APPROVAL_CARD_CLAIMED');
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
      return card?.ownerPrincipalId === ownerPrincipalId && remove(planId, 'APPROVAL_CARD_DISMISSED');
    },
    reply({ planId, ownerPrincipalId, reply }, options) {
      // Reject before looking up the card so agent replies cannot probe IDs or consume a human reply.
      if (humanOnly && options?.source !== 'human') {
        const error = new ToolInputError({ message: 'Only an authenticated human can reply to this pending approval card.' });
        throw Object.assign(error, { code: APPROVAL_SELF_RESPONSE.code });
      }
      const card = getPending(planId, clock.nowMs());
      // A reply belongs to the same owner as the issued card.
      if (card?.ownerPrincipalId !== ownerPrincipalId) return false;
      const entry = pending.get(planId)!;
      // An existing result without a live resolver already contains the first reply.
      if (entry.replyResult && !entry.finishWait) return false;
      const result: WaitSuccess<TReply> = { ok: true, reply };
      entry.finishWait?.(result);
      entry.replyResult ??= Promise.resolve(result);
      return true;
    },
    async waitForReply({ planId, ownerPrincipalId }, { scheduler }) {
      const entry = pending.get(planId);
      // Owner mismatches have the same result as an unknown ID.
      if (entry?.card.ownerPrincipalId !== ownerPrincipalId) return waitFailure('APPROVAL_CARD_NOT_FOUND');
      const reason = unavailable(entry, clock.nowMs());
      if (reason) {
        remove(planId, reason);
        return waitFailure(reason);
      }
      // A waiter arriving after the chat reply receives the same result as existing waiters.
      entry.replyResult ??= startWait(entry, scheduler);
      return entry.replyResult;
    },
  };
}
