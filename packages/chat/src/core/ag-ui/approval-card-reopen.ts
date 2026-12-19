import { APPROVAL_CARD_REOPEN_TTL_MS, readApprovalCardRequest, type ApprovalCardReopenResult, type ApprovalCardRequest } from './approval-cards.js';

/** Bound by the host that parks the call. The request supplies only the old card id and owner. */
export interface ApprovalCardReopenOptions {
  readonly input: unknown;
  readonly isTurnCurrent: (required: Record<string, never>) => boolean;
  readonly checkPrecondition: (required: { input: unknown }) =>
    { ok: true } | { ok: false; message: string } | Promise<{ ok: true } | { ok: false; message: string }>;
  readonly newCardId: (required: Record<string, never>) => string;
}

export interface ParkedApprovalReopen {
  readonly options: Omit<ApprovalCardReopenOptions, 'input'>;
  readonly retainUntilMs: number;
  readonly frozenInput: unknown;
  checking: boolean;
}

export function prepareApprovalCardReopen({ options, expiresAtMs }: {
  options: ApprovalCardReopenOptions; expiresAtMs: number;
}): ParkedApprovalReopen {
  const { input, ...checks } = options;
  return { options: checks, retainUntilMs: expiresAtMs + APPROVAL_CARD_REOPEN_TTL_MS,
    frozenInput: structuredClone(input), checking: false };
}

type ReopenAttempt = {
  readonly previous: ApprovalCardRequest;
  readonly reopen: ParkedApprovalReopen;
  readonly isLive: (required: Record<string, never>) => boolean;
  readonly replace: (required: { card: ApprovalCardRequest; expiresAtMs: number }) => boolean;
};

/** Re-issue the same disclosure only after a fresh precondition check. This never answers the card. */
export async function reopenParkedApprovalCard({ previous, reopen, isLive, replace }: ReopenAttempt): Promise<ApprovalCardReopenResult> {
  const { options, retainUntilMs, frozenInput } = reopen;
  if (reopen.checking || !isLive({}) || !options.isTurnCurrent({})) return { status: 'unavailable' };
  reopen.checking = true;
  try {
    const verdict = await options.checkPrecondition({ input: structuredClone(frozenInput) });
    if (!isLive({}) || !options.isTurnCurrent({})) return { status: 'unavailable' };
    if (!verdict.ok) return { status: 'changed', message: verdict.message };
    const card = newApprovalCard({ previous, options });
    return card && replace({ card, expiresAtMs: retainUntilMs })
      ? { status: 'reopened', card } : { status: 'unavailable' };
  } finally {
    reopen.checking = false;
  }
}

function newApprovalCard({ previous, options }: { previous: ApprovalCardRequest; options: ParkedApprovalReopen['options'] }): ApprovalCardRequest | undefined {
  const id = options.newCardId({});
  return id === previous.id ? undefined : readApprovalCardRequest({ value: { ...previous, id } });
}
