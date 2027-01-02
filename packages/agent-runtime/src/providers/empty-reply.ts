/**
 * @file A reply that closes normally with nothing in it. Each tool loop checks for one, so that it ends as a
 * failed turn the person can retry, not as a success with nothing on screen.
 */
import type { TurnEndReason } from './turn-end-guard.js';

export const EMPTY_REPLY_MESSAGE = 'The model returned nothing: no text or tool calls. Try again.';

/** The status event that says the model is reasoning. The reasoning text itself is not forwarded.
 * Not `thinking`: the chat starts a new paragraph at that label, and reasoning can arrive inside one. */
const REASONING_LABEL = 'reasoning';

type StatusEvent = { readonly type: 'status'; readonly label: string };

export function isReasoningStatus({ event }: { event: { readonly type: string; readonly label?: string } }, _optional = {}): boolean {
  return event.type === 'status' && event.label === REASONING_LABEL;
}

/** Records the first reasoning text of a request, and reports it once. */
export function noteReasoning({ state, reasoning, onEvent }: {
  state: { reasoned?: boolean }; reasoning: unknown; onEvent: (event: StatusEvent) => void;
}, _optional = {}): void {
  if (state.reasoned || typeof reasoning !== 'string' || !reasoning.trim()) return;
  state.reasoned = true;
  onEvent({ type: 'status', label: REASONING_LABEL });
}

interface SettledReply {
  /** The provider's own word for why it stopped. */
  readonly reason: string | null;
  readonly text: string;
  readonly toolCalls: readonly unknown[];
  readonly reasoned?: boolean | undefined;
}

/** Ends the turn as an error when its first reply stopped normally without text, tool calls or reasoning.
 * After tools an empty reply is valid: the host may already have acted on them. */
export function failEmptyReply({ reply, toolTurns, guard, onEvent }: {
  reply: SettledReply; toolTurns: number;
  guard: { readonly hasEnded: () => boolean; readonly emitEnd: (reason: TurnEndReason) => void };
  onEvent: (event: { readonly type: 'error'; readonly message: string }) => void;
}, _optional = {}): void {
  if (guard.hasEnded() || toolTurns > 0 || (reply.reason !== 'stop' && reply.reason !== 'end_turn')) return;
  if (reply.reasoned || reply.toolCalls.length > 0 || reply.text.trim()) return;
  onEvent({ type: 'error', message: EMPTY_REPLY_MESSAGE });
  guard.emitEnd('error');
}
