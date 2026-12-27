/**
 * @module components/mcp-ui-surface-state
 *
 * Whether an MCP-UI card in a chat transcript is closed, and with which label. Kept out of
 * `McpUiSurfaceCard.tsx` so the component only renders; moved here from that file 2026-10-04 when
 * the card's own deadline (`useSurfaceExpiry`) became a second reason to close it.
 */
import { questionAnswerText } from '../../core/question-answer.js';
import type { McpUiToolCallHandler } from '@jini-ai/protocol/mcp-ui';
import type { ExtEventCall } from '../ext-event-renderer-registry.js';
import type { useT } from '../hooks/context.js';

type Translate = ReturnType<typeof useT>;

/** Words in a finished call's result that mean nobody answered in time. */
const UNANSWERED_RESULT = /\b(expired|abandoned|did not respond|run ended)\b/i;

/**
 * A confirmation the person cancelled ends with `{"cancelled":true,...}`; that is not an answer.
 * The agent CLI's own result of a delegated call carries the same object one level down, under the
 * daemon's `{executionId, status, output}` envelope, and a card can belong to that call. @complexity O(r).
 */
function wasCancelled({ content }: { content: string }, _options = {}): boolean {
  try {
    const parsed = JSON.parse(content) as { cancelled?: unknown; output?: { cancelled?: unknown } | null } | null;
    return parsed?.cancelled === true || parsed?.output?.cancelled === true;
  } catch { return false; }
}

/**
 * The label of a failed call's card. Nothing shows that anyone answered it, so it never reads
 * "Answered": a stopped run's result is only its error text. @complexity O(r).
 */
function failedLabel(t: Translate, { content }: { content: string }): string {
  if (UNANSWERED_RESULT.test(content)) return t('This question expired');
  return /\bcancell?ed\b/i.test(content) ? t('Cancelled') : t('Done');
}

/** One entry of a batched call's `results`. */
interface BatchItemOutcome {
  readonly index?: unknown;
  readonly ok?: unknown;
  readonly error?: unknown;
  readonly result?: { readonly cancelled?: unknown; readonly reason?: unknown } | null;
}

type ResultBody = { batch?: unknown; results?: unknown; output?: ResultBody | null } | null;

/** The per-item outcomes of a batched call, at the top or under the daemon's envelope. @complexity O(r). */
function batchItems({ content }: { content: string }, _options = {}): readonly BatchItemOutcome[] | undefined {
  try {
    const parsed = JSON.parse(content) as ResultBody;
    const body = [parsed, parsed?.output].find((value) => value?.batch === true);
    return Array.isArray(body?.results) ? body.results as BatchItemOutcome[] : undefined;
  } catch { return undefined; }
}

function isCancelledItem(item: BatchItemOutcome): boolean {
  return item.result?.cancelled === true;
}

/**
 * The label of one card of a batched call, judged by its own item: one call can show several cards
 * with different answers. A card with no item index (saved before cards carried one) reads
 * "Cancelled" only when no other reading is possible: every item was cancelled, or exactly as many
 * were cancelled as the call showed cards. Otherwise it reads "Done", never "Answered".
 * @complexity O(n) for n items.
 */
function batchLabel(t: Translate, items: readonly BatchItemOutcome[], { itemIndex, callSurfaceCount }: CardIdentity): string {
  const own = typeof itemIndex === 'number' ? items.find((item) => item.index === itemIndex) : undefined;
  if (own === undefined) {
    const cancelled = items.filter(isCancelledItem).length;
    return cancelled > 0 && (cancelled === items.length || cancelled === callSurfaceCount) ? t('Cancelled') : t('Done');
  }
  return batchItemLabel(t, own);
}

/** The label of the one item a card belongs to. @complexity O(r) for its result text. */
function batchItemLabel(t: Translate, own: BatchItemOutcome): string {
  if (isCancelledItem(own)) return t('Cancelled');
  if (own.ok !== true) return UNANSWERED_RESULT.test(String(own.error)) ? t('This question expired') : t('Done');
  return UNANSWERED_RESULT.test(String(own.result?.reason)) ? t('This question expired') : t('Answered');
}

/** What ties one card to its call's result. */
interface CardIdentity {
  /** The batch item whose call raised the card; absent outside a batch and in older chats. */
  readonly itemIndex?: unknown;
  /** How many cards the owning call showed. */
  readonly callSurfaceCount?: number | undefined;
}

/**
 * Why a card can no longer be answered, or `undefined` while it still can.
 *
 * A held-open question (the tool shows the card and waits) is over once its tool call returns, and
 * dead once its run ends without that return. Its first document stays on screen either way, so
 * without this an expired, answered or orphaned question still looked answerable (host stuck-chat
 * investigation, 2026-09-27). A completed tool's follow-up document for the same `ui://` URI remains
 * visible as its outcome; repeated documents without a tool result cannot reopen an orphaned question.
 *
 * The labels are read from the call's result text, so they are a best guess for a producer this
 * package has not seen; the card is closed either way, which is the property that matters.
 */
function settledLabel(
  t: Translate,
  call: ExtEventCall | undefined,
  runStreaming: boolean,
  documentsForUri: number,
  card: CardIdentity,
): string | undefined {
  if (call === undefined) return undefined;
  // MOVE: Replayed surface documents cannot keep an orphaned question live after its run ends.
  if (call.result === undefined) return runStreaming ? undefined : t('This question expired');
  if (documentsForUri > 1) return undefined;
  const items = batchItems(call.result);
  if (items !== undefined) return batchLabel(t, items, card);
  if (wasCancelled(call.result)) return t('Cancelled');
  if (call.result.isError) return failedLabel(t, call.result);
  return UNANSWERED_RESULT.test(call.result.content) ? t('This question expired') : t('Answered');
}

/**
 * Why a card can no longer be answered, or `undefined` while it still can: {@link settledLabel}'s
 * answer first, so a card answered in time still reads "Answered", then the card's own deadline
 * (`useSurfaceExpiry`). The deadline closes the card the moment it passes rather than when the
 * server's expired result arrives, so a person never clicks a card nobody is waiting on.
 *
 * @complexity O(r) in the call result's length (one regex test).
 */
export function closedSurfaceLabel({ t, call, runStreaming, documentsForUri, expired }: {
  t: Translate;
  call: ExtEventCall | undefined;
  runStreaming: boolean;
  documentsForUri: number;
  expired: boolean;
}, card: CardIdentity = {}): string | undefined {
  return settledLabel(t, call, runStreaming, documentsForUri, card) ?? (expired ? t('This question expired') : undefined);
}

/**
 * Whether a View's `tools/call` result is a held-open question's delivery receipt: the host route
 * answers `{delivered: true}` (HTTP 202) the moment the click reaches the parked tool call. That
 * call then keeps running the work the answer started, so this receipt — not its later result — is
 * when the card stops waiting on the person.
 *
 * @complexity O(1).
 */
export function isDeliveredAnswer({ result }: { result: unknown }, _optional: Record<string, never> = {}): boolean {
  return typeof result === 'object' && result !== null && (result as { delivered?: unknown }).delivered === true;
}

/**
 * Wraps a card's tool executor so a delivered answer is reported once it resolves. The result is
 * passed through unchanged; onAnswerText receives readable choice text when available. A rejected call
 * reports nothing (the dialog shows its error and can be answered again). A delivered Cancel click
 * (`decision: "cancel"`) is also reported to onCancelled: the tool's later result does not always say so
 * (a refused write ends as a failed call), and the click itself is what the person did.
 *
 * @complexity O(p + s*m) answer-label mapping, plus `onToolCall`'s own cost (see questionAnswerText).
 */
export function reportDeliveredAnswer(
  { onToolCall, onAnswered, onAnswerText, onCancelled, input }: {
    onToolCall: McpUiToolCallHandler; onAnswered: () => void;
    onAnswerText?: ((answerText: string) => void) | undefined; input?: unknown;
    onCancelled?: (() => void) | undefined;
  },
): McpUiToolCallHandler {
  return async (call) => {
    const result = await onToolCall(call);
    if (isDeliveredAnswer({ result })) {
      const text = questionAnswerText({ answer: call.arguments, input });
      if (text !== undefined) onAnswerText?.(text);
      if (call.arguments?.['decision'] === 'cancel') onCancelled?.();
      onAnswered();
    }
    return result;
  };
}
