import type { IdGenerator } from '@jini-ai/core/primitives';

export interface ResumeFence {
  agentId: string;
  model?: string;
  reasoning?: string;
  toolScope: string;
  nativeStateNamespace?: string;
}

export interface ResumeBinding {
  conversationId: string;
  attempt: string;
}

interface ResumeResult {
  replyId: string;
  sessionId: string;
}

export type ResumeBindingRow = { conversationId: string } & (
  | { kind: 'attempt'; attempt: string; fence: string }
  | ({ kind: 'current'; fence: string } & ResumeResult)
  | ({ kind: 'legacy'; key: string } & ResumeResult)
);

/** The host decodes durable data and holds its storage lock across read, change and atomic write.
 * Invalid or unreadable storage must surface as an error. Rows are ordered oldest first.
 */
export interface ResumeBindingPort {
  transact<Result>(change: (rows: readonly ResumeBindingRow[]) => {
    rows: readonly ResumeBindingRow[];
    result: Result;
  }): Result;
}

export interface FencedAgentSessionStore {
  begin(input: { conversationId: string; fence: ResumeFence; previousReplyId?: string }):
    { binding: ResumeBinding; resumeSessionId: string | null };
  finish(input: { binding: ResumeBinding; replyId?: string; sessionId?: string }): void;
}

interface FencedSessionOptions {
  storage: ResumeBindingPort;
  /** IDs must be unique across store instances and process restarts sharing this storage. */
  ids: IdGenerator;
  /** Encode exactly one recognized legacy tuple. Return undefined for unverifiable scopes. */
  legacyKey?(input: { conversationId: string; fence: ResumeFence }): string | undefined;
}

function normalizeFence(fence: ResumeFence): ResumeFence {
  return { ...fence, reasoning: fence.reasoning === '' ? 'default' : fence.reasoning ?? 'default' };
}

function encodeFence(fence: ResumeFence): string {
  return JSON.stringify([fence.agentId, fence.model, fence.reasoning, fence.toolScope, fence.nativeStateNamespace]);
}

function matchingSession(
  row: ResumeBindingRow | undefined,
  input: { conversationId: string; fence: ResumeFence; previousReplyId: string | undefined },
  encoded: string,
  legacyKey: FencedSessionOptions['legacyKey'],
): string | null {
  // An attempt has already consumed its predecessor, including when the previous lookup missed.
  if (!row || row.kind === 'attempt' || !input.previousReplyId || row.replyId !== input.previousReplyId) return null;
  if (typeof row.sessionId !== 'string' || !row.sessionId) return null;
  if (row.kind === 'current') return row.fence === encoded ? row.sessionId : null;
  return matchesLegacyKey(row, legacyKey?.(input)) ? row.sessionId : null;
}

function matchesLegacyKey(row: ResumeBindingRow, expectedKey: string | undefined): boolean {
  // Incomplete or unrecognized durable rows must miss even when the encoder returns undefined.
  return row.kind === 'legacy' && typeof row.key === 'string' && row.key !== '' && row.key === expectedKey;
}

export function createFencedAgentSessionStore({ storage, ids, legacyKey }: FencedSessionOptions): FencedAgentSessionStore {
  return {
    begin({ conversationId, fence, previousReplyId }) {
      const normalized = normalizeFence(fence);
      const encoded = encodeFence(normalized);
      return storage.transact(rows => {
        const previous = rows.find(row => row.conversationId === conversationId);
        const resumeSessionId = matchingSession(previous, { conversationId, fence: normalized, previousReplyId }, encoded, legacyKey);
        const binding = { conversationId, attempt: ids.newId() };
        const remaining = rows.filter(row => row.conversationId !== conversationId).slice(-127);
        return {
          rows: [...remaining, { conversationId, attempt: binding.attempt, kind: 'attempt', fence: encoded }],
          result: { binding, resumeSessionId },
        };
      });
    },
    finish({ binding, replyId, sessionId }) {
      storage.transact(rows => {
        const attempt = rows.find(row => row.conversationId === binding.conversationId);
        // A newer begin or profile eviction invalidates this reservation.
        if (attempt?.kind !== 'attempt' || attempt.attempt !== binding.attempt) return { rows, result: undefined };
        const remaining = rows.filter(row => row !== attempt);
        // A failure or cancellation consumes the attempt without installing a successor.
        if (!replyId || !sessionId) return { rows: remaining, result: undefined };
        return {
          rows: [...remaining, { kind: 'current', conversationId: binding.conversationId, fence: attempt.fence, replyId, sessionId }],
          result: undefined,
        };
      });
    },
  };
}
