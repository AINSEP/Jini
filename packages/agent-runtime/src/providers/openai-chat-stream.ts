import { emitGuardedTextDelta } from '../role-marker-guard.js';
import { noteReasoning } from './empty-reply.js';
import { parseJsonOrUndef } from '@jini-ai/core/contracts/storage';
import { type OpenAiStreamState, type OpenAiTurnEvent, type PendingToolCall, type OpenAiToolCall } from './openai-chat-types.js';
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function applyOpenAiStreamUsage({ state, data, onEvent }: { state: OpenAiStreamState; data: Record<string, unknown>; onEvent: (event: OpenAiTurnEvent) => void }, _optional: Record<string, never> = {}): void {
  if (!isRecord(data.usage)) return;
  state.usage = data.usage;
  onEvent({ type: 'usage', usage: data.usage });
}

/** The chunk's first (and, for Chat Completions, only) choice — `null` when the chunk carries no choice at all (e.g. a usage-only trailer chunk). */
export function firstOpenAiChoice({ data }: { data: Record<string, unknown> }, _optional: Record<string, never> = {}): Record<string, unknown> | null {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const choice = choices[0];
  return isRecord(choice) ? choice : null;
}

/** Builds a fresh `PendingToolCall` from the streaming chunk that first mentions a given tool-call index — OpenAI sends `id`/`function.name` once, on that first chunk, then dribbles `function.arguments` in across subsequent chunks (accumulated separately by the caller). */
export function newPendingOpenAiToolCall({ rawCall, index }: { rawCall: Record<string, unknown>; index: number }, _optional: Record<string, never> = {}): PendingToolCall {
  const id = typeof rawCall.id === 'string' ? rawCall.id : `call_${index}`;
  const fn = isRecord(rawCall.function) ? rawCall.function : {};
  const name = typeof fn.name === 'string' ? fn.name : '';
  return { id, name, argsJson: '' };
}

/** Accumulates one `delta.tool_calls[]` entry from a streaming chunk into its running `PendingToolCall`. */
export function accumulateOpenAiToolCallDelta({ state, rawCall }: { state: OpenAiStreamState; rawCall: unknown }, _optional: Record<string, never> = {}): void {
  if (!isRecord(rawCall) || typeof rawCall.index !== 'number') return;
  let pending = state.toolCalls.get(rawCall.index);
  if (!pending) {
    pending = newPendingOpenAiToolCall({ rawCall: rawCall, index: rawCall.index });
    state.toolCalls.set(rawCall.index, pending);
  }
  const fn = isRecord(rawCall.function) ? rawCall.function : null;
  if (fn && typeof fn.arguments === 'string') {
    pending.argsJson += fn.arguments;
  }
}
function openAiDeltaText(delta: Record<string, unknown>): string | null { return typeof delta.content === 'string' && delta.content.length > 0 ? delta.content : null; }
/** Reduces one chunk's `choices[0]` — `finish_reason`, text content, and tool-call deltas — into `state`. Returns `'break'` when the text-delta guard detects contamination. */
export function handleOpenAiChoiceDelta({ state, choice, onEvent }: { state: OpenAiStreamState; choice: Record<string, unknown>; onEvent: (event: OpenAiTurnEvent) => void }, _optional: Record<string, never> = {}): 'continue' | 'break' {
  if (typeof choice.finish_reason === 'string') {
    state.finishReason = choice.finish_reason;
  }
  const delta = isRecord(choice.delta) ? choice.delta : null;
  if (!delta) return 'continue';

  // OpenAI-compatible servers use either name.
  noteReasoning({ state, reasoning: delta.reasoning_content ?? delta.reasoning, onEvent });
  const text = openAiDeltaText(delta);
  if (text !== null && emitGuardedTextDelta({ state: state, text: text, onEvent: onEvent }) === 'break') return 'break';
  if (Array.isArray(delta.tool_calls)) {
    for (const rawCall of delta.tool_calls) {
      accumulateOpenAiToolCallDelta({ state: state, rawCall: rawCall });
    }
  }
  return 'continue';
}

/** Parses one accumulated tool call's `argsJson`, falling back to `{}` for empty or malformed JSON — mirrors Anthropic's identical fallback for `input_json_delta` accumulation in `anthropic-messages.ts`. */
export function resolveOpenAiToolCalls({ pending }: { pending: ReadonlyMap<number, PendingToolCall> }, _optional: Record<string, never> = {}): OpenAiToolCall[] {
  return Array.from(pending.values()).map((call) => {
    const input: unknown = parseJsonOrUndef({ s: call.argsJson });
    return { id: call.id, name: call.name, input: input === undefined ? {} : input };
  });
}

export { parseSseJsonRecord as parseOpenAiSseData } from './sse-decode.js';
/**
 * Feeds one text delta through the role-marker guard and emits the safe portion. Returns
 * `'break'` once the guard flags contamination (the caller ends the turn immediately), otherwise
 * `'continue'` — same contract as `anthropic-messages.ts#handleAnthropicTextDelta`.
 */
export function handleOpenAiTextContentDelta({ state, content, onEvent }: { state: OpenAiStreamState; content: string; onEvent: (event: OpenAiTurnEvent) => void }, _optional: Record<string, never> = {}): 'continue' | 'break' {
  return emitGuardedTextDelta({ state, text: content, onEvent });
}

export function responseUsage(data: Record<string, unknown>): Record<string, unknown> {
  return data.type === 'response.completed' && isRecord(data.response) ? data.response : {};
}

/** The text of the response's reasoning items. An item without any is only a marker that the model can reason. */
function reasoningText(output: readonly Record<string, unknown>[]): string {
  const parts = output.filter(item => item.type === 'reasoning')
    .flatMap(({ summary, content }) => [summary, content].flatMap(list => Array.isArray(list) ? list as unknown[] : []));
  return parts.map(part => isRecord(part) && typeof part.text === 'string' ? part.text : '').join('');
}

// Act only on finalized calls in the completed response. Argument deltas are provisional.
export function responsesChoice(data: Record<string, unknown>): Record<string, unknown> | null {
  if (data.type === 'response.output_text.delta' || data.type === 'response.refusal.delta') {
    return { delta: { content: data.delta } };
  }
  if (!isRecord(data.response)) return null;
  if (data.type === 'response.incomplete') {
    const detail = data.response.incomplete_details;
    return isRecord(detail) && detail.reason === 'max_output_tokens' ? { finish_reason: 'length' } : null;
  }
  if (data.type !== 'response.completed') return null;
  const output: unknown[] = Array.isArray(data.response.output) ? data.response.output : [];
  const items = output.filter(isRecord);
  const calls = items.filter(item => item.type === 'function_call');
  const reasoning = reasoningText(items);
  const tools = calls.map((item, index) => ({ index, id: item.call_id, function: item }));
  return { finish_reason: tools.length ? 'tool_calls' : 'stop', delta: { tool_calls: tools, ...(reasoning && { reasoning }) } };
}
