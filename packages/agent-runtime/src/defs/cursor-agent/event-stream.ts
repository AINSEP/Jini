import { getRecord, initializingStatus, optionalNumber, pickUsage } from '../../json-event-stream-shared.js';
import type { JsonObject, ParserState, StreamEventHandler, UsageFields } from '../../json-event-stream-shared.js';

export type CursorStreamState = { textSoFar: string; turnStart: number };
export function createCursorStreamState(): CursorStreamState { return { textSoFar: '', turnStart: 0 }; }

function extractCursorText(message: unknown): string {
  const content = getRecord({ value: message })?.content;
  const blocks = Array.isArray(content) ? content : [];
  return blocks
    .filter((block): block is { type: 'text'; text: string } => {
      const record = getRecord({ value: block });
      return record?.type === 'text' && typeof record.text === 'string';
    })
    .map((block) => block.text)
    .join('');
}

/**
 * Reconcile a Cursor terminal replay against the text already emitted for the
 * CURRENT turn. A terminal replay (either a `model_call_id` message or a
 * non-timestamped final assistant message) carries the full text for the
 * current turn only, so it must be compared against
 * `cursorTextSoFar.slice(cursorTurnStart)` — NOT the whole cross-turn buffer,
 * which would miss the current-turn prefix on later turns and re-append the
 * whole replay (duplicate output like "secondsecond turn").
 *
 * Only a verified prefix permits suffix recovery: if the emitted turn text is
 * a prefix of the replay (including the empty case where no chunk arrived),
 * emit the missing suffix. On divergence (a non-final chunk was dropped, so
 * the emitted text is not a prefix) leave the append-only stream untouched
 * rather than duplicate already-shown text. Always advances the turn boundary.
 */
function reconcileCursorTurnReplay({ text, onEvent, state }: { text: string; onEvent: StreamEventHandler; state: ParserState }): void {
  const emittedTurn = state.cursor.textSoFar.slice(state.cursor.turnStart);
  if (text && text !== emittedTurn && text.startsWith(emittedTurn)) {
    const suffix = text.slice(emittedTurn.length);
    onEvent({ type: 'text_delta', delta: suffix });
    state.cursor.textSoFar += suffix;
  }
  state.cursor.turnStart = state.cursor.textSoFar.length;
}

function handleCursorAssistant({ obj, onEvent, state }: { obj: JsonObject; onEvent: StreamEventHandler; state: ParserState }): boolean {
  // Cursor sends a final assistant message that replays the full text for
  // the current turn — either tagged with `model_call_id`, or (fallback)
  // as a non-timestamped terminal assistant message. Both are reconciled
  // against the current turn's emitted text via reconcileCursorTurnReplay.
  const text = extractCursorText(obj.message);
  if (typeof obj.model_call_id !== 'string') {
    if (!text) return false;
    if (typeof obj.timestamp_ms === 'number') {
      // Timestamped partial output is incremental: repeated chunks are real text.
      // Only terminal replays below may deduplicate or recover a missing suffix.
      state.cursor.textSoFar += text;
      onEvent({ type: 'text_delta', delta: text });
      return true;
    }
  }
  // Both terminal forms mark the current turn boundary, including an empty tagged replay.
  reconcileCursorTurnReplay({ text, onEvent, state });
  return true;
}

const CURSOR_USAGE_FIELDS: UsageFields = [
  ['inputTokens', 'input_tokens'],
  ['outputTokens', 'output_tokens'],
  ['cacheReadTokens', 'cached_read_tokens'],
  ['cacheWriteTokens', 'cached_write_tokens'],
];

export function handleCursorEvent(
  { obj: value, onEvent, state }: { obj: unknown; onEvent: StreamEventHandler; state: ParserState },
  _optional: Record<string, never> = {},
): boolean {
  const obj = getRecord({ value });
  if (!obj) return false;

  if (obj.type === 'system' && obj.subtype === 'init') {
    onEvent(initializingStatus({ obj }));
    return true;
  }

  if (obj.type === 'assistant' && obj.message) return handleCursorAssistant({ obj, onEvent, state });

  if (obj.type === 'result') {
    const usage = getRecord({ value: obj.usage });
    if (!usage) return false;
    onEvent({
      type: 'usage',
      usage: pickUsage({ source: usage, fields: CURSOR_USAGE_FIELDS }),
      durationMs: optionalNumber({ value: obj.duration_ms }),
    });
    return true;
  }

  return false;
}

