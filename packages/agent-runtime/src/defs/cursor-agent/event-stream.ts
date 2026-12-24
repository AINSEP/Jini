import { getRecord, initializingStatus, optionalNumber, pickUsage, stringifyContent } from '../../json-event-stream-shared.js';
import type { JsonObject, ParserState, StreamEventHandler, UsageFields } from '../../json-event-stream-shared.js';

export type CursorStreamState = { textSoFar: string; turnStart: number; toolUses: Set<string>; toolResults: Set<string> };
export function createCursorStreamState(): CursorStreamState { return { textSoFar: '', turnStart: 0, toolUses: new Set(), toolResults: new Set() }; }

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

function emitCursorToolResult({ id, call, onEvent, state }: {
  id: string; call: JsonObject; onEvent: StreamEventHandler; state: CursorStreamState;
}): void {
  // Cursor can replay completed calls, including in a resumed stream.
  if (state.toolResults.has(id)) return;
  state.toolResults.add(id);
  const result = getRecord({ value: call.result });
  onEvent({ type: 'tool_result', toolUseId: id, content: stringifyContent({ value: call.result ?? '' }),
    isError: result?.error !== undefined || result?.failure !== undefined });
}

const CURSOR_TOOL_NAMES: Readonly<Record<string, string>> = {
  shellToolCall: 'Bash', editToolCall: 'Edit', writeToolCall: 'Write', webFetchToolCall: 'WebFetch',
};

function parseCursorTool(obj: JsonObject) {
  const id = obj.call_id;
  const completed = obj.subtype === 'completed';
  // Keep unfamiliar frames available through the parser's raw-event fallback.
  if (typeof id !== 'string' || (!completed && obj.subtype !== 'started')) return null;
  const [entry] = Object.entries(getRecord({ value: obj.tool_call }) ?? {});
  if (!entry) return null;
  const [key, value] = entry;
  const call = getRecord({ value });
  return call ? { id, key, call, completed } : null;
}

function handleCursorTool({ obj, onEvent, state }: { obj: JsonObject; onEvent: StreamEventHandler; state: CursorStreamState }): boolean {
  const tool = parseCursorTool(obj);
  if (!tool) return false;
  const { id, key, call, completed } = tool;
  // Agent CLI can report completion without a preceding start.
  if (!state.toolUses.has(id)) {
    state.toolUses.add(id);
    const input = getRecord({ value: call.args }) ?? {};
    const name = Object.hasOwn(CURSOR_TOOL_NAMES, key) ? CURSOR_TOOL_NAMES[key]! : key;
    onEvent({ type: 'tool_use', id, name, input });
  }
  if (completed) emitCursorToolResult({ id, call, onEvent, state });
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

  if (obj.type === 'tool_call') return handleCursorTool({ obj, onEvent, state: state.cursor });

  if (obj.type === 'result') {
    const usage = getRecord({ value: obj.usage });
    if (!usage) return false;
    onEvent({
      type: 'usage',
      usage: pickUsage({ source: usage, fields: CURSOR_USAGE_FIELDS }),
      // The result's usage covers every model call of the turn.
      inputSumsModelCalls: true,
      durationMs: optionalNumber({ value: obj.duration_ms }),
    });
    return true;
  }

  return false;
}

