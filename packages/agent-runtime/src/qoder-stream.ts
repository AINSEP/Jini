/**
 * @module qoder-stream
 *
 * Parses Qoder CLI's `--output-format stream-json` JSONL stream into the
 * small event set consumed by the chat UI. Qoder's top-level records are
 * wrapper objects (`system`, `assistant`, `result`) with adapter-specific
 * fields, so keep this parser separate from Claude/Codex-compatible streams.
 */

import { createBoundedLineStream } from './core/bounded-line-stream.js';
import { Buffer } from 'node:buffer';
import { StringDecoder } from 'node:string_decoder';
import { stringifyContent } from './json-event-stream-shared.js';

type JsonRecord = Record<string, unknown>;

/** Every event `createQoderStreamHandler` can emit, discriminated on `type` — see `claude-stream.ts`'s `ClaudeStreamEvent` doc for why this is exported rather than left as `Record<string, unknown>`. */
export type QoderEvent =
  | {
      type: 'status';
      label: 'initializing';
      model?: string | undefined;
      sessionId?: string | undefined;
      qodercliVersion?: string | undefined;
    }
  | { type: 'text_delta' | 'thinking_delta'; delta: string }
  | { type: 'thinking_start' }
  | { type: 'error'; message: string; raw: string }
  | {
      type: 'usage';
      usage: unknown;
      inputSumsModelCalls: boolean;
      modelUsage?: unknown;
      costUsd: unknown;
      durationMs: number | null;
      stopReason: unknown;
      isError: boolean;
    }
  | { type: 'raw'; line: string };

type QoderEventSink = (event: QoderEvent) => void;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object';
}

function textFromContentBlock(block: unknown): string {
  if (isRecord(block) && typeof block.text === 'string') return block.text;
  return '';
}

function thinkingFromContentBlock(block: unknown): string {
  if (isRecord(block) && block.type === 'thinking' && typeof block.thinking === 'string') return block.thinking;
  return '';
}

function messageFromError(error: unknown): string {
  if (isRecord(error) && typeof error.message === 'string') {
    return error.message;
  }
  if (typeof error === 'string' && error.length > 0) return error;
  return 'Unknown Qoder error';
}

/** First non-empty string among the candidates, or undefined. */
function firstNonEmpty(candidates: unknown[]): string | undefined {
  return candidates.find((value): value is string => typeof value === 'string' && value.length > 0);
}

function messageFromResult(obj: JsonRecord): string {
  const errorMessage = isRecord(obj.error) ? obj.error.message : undefined;
  const message = firstNonEmpty([obj.error, errorMessage, obj.message]);
  if (message !== undefined) return message;
  if (typeof obj.stop_reason === 'string' && obj.stop_reason.length > 0) {
    return `Qoder run failed: ${obj.stop_reason}`;
  }
  return 'Qoder run failed';
}

function initStatusEvent(obj: JsonRecord): QoderEvent {
  return {
    type: 'status',
    label: 'initializing',
    model: typeof obj.model === 'string' ? obj.model : undefined,
    sessionId: typeof obj.session_id === 'string' ? obj.session_id : undefined,
    qodercliVersion: typeof obj.qodercli_version === 'string' ? obj.qodercli_version : undefined,
  };
}

function usageEvent(obj: JsonRecord): QoderEvent {
  return {
    type: 'usage',
    usage: obj.usage ?? null,
    // The result's usage covers every model call of the turn.
    inputSumsModelCalls: true,
    modelUsage: obj.modelUsage ?? undefined,
    costUsd: obj.total_cost_usd ?? null,
    durationMs: typeof obj.duration_ms === 'number' ? obj.duration_ms : null,
    stopReason: obj.stop_reason ?? null,
    isError: Boolean(obj.is_error),
  };
}

/** Parser state that outlives a single record: whether `thinking_start` has already been announced. */
interface QoderTranslationState {
  emittedThinkingStart: boolean;
}

function emitThinking({ thinking, state, onEvent }: { thinking: string; state: QoderTranslationState; onEvent: QoderEventSink }) {
  if (!state.emittedThinkingStart) {
    state.emittedThinkingStart = true;
    onEvent({ type: 'thinking_start' });
  }
  onEvent({ type: 'thinking_delta', delta: thinking });
}

/** Emit one content block's text or thinking; returns whether text was emitted. */
function emitContentBlock({ block, state, onEvent }: { block: unknown; state: QoderTranslationState; onEvent: QoderEventSink }): boolean {
  const text = textFromContentBlock(block);
  if (text.length > 0) {
    onEvent({ type: 'text_delta', delta: text });
    return true;
  }
  const thinking = thinkingFromContentBlock(block);
  if (thinking.length > 0) emitThinking({ thinking, state, onEvent });
  return false;
}

function translateAssistant(
  { obj, message, rawLine, state, onEvent }: { obj: JsonRecord; message: JsonRecord; rawLine: string; state: QoderTranslationState; onEvent: QoderEventSink },
) {
  const content = Array.isArray(message.content) ? message.content : [];
  let emittedText = false;
  for (const block of content) {
    if (emitContentBlock({ block, state, onEvent })) emittedText = true;
  }
  if (!emittedText && typeof message.content === 'string') {
    onEvent({ type: 'text_delta', delta: message.content });
    emittedText = true;
  }
  if (obj.error && !emittedText) {
    onEvent({
      type: 'error',
      message: messageFromError(obj.error),
      raw: rawLine,
    });
  }
}

function translateResult({ obj, rawLine, onEvent }: { obj: JsonRecord; rawLine: string; onEvent: QoderEventSink }) {
  onEvent(usageEvent(obj));
  if (obj.is_error) {
    onEvent({
      type: 'error',
      message: messageFromResult(obj),
      raw: rawLine,
    });
  }
}

function translateObject({ obj, rawLine, state, onEvent }: { obj: unknown; rawLine: string; state: QoderTranslationState; onEvent: QoderEventSink }) {
  if (!isRecord(obj)) return;
  if (obj.type === 'system' && obj.subtype === 'init') {
    onEvent(initStatusEvent(obj));
  } else if (obj.type === 'assistant' && isRecord(obj.message)) {
    translateAssistant({ obj, message: obj.message, rawLine, state, onEvent });
  } else if (obj.type === 'result') {
    translateResult({ obj, rawLine, onEvent });
  } else {
    onEvent({ type: 'raw', line: rawLine });
  }
}

export function createQoderStreamHandler({ onEvent }: { onEvent: QoderEventSink }, _optional: Record<string, never> = {}) {
  const decoder = new StringDecoder('utf8');
  const lines = createBoundedLineStream({
    onLine: line => { const trimmed = line.trim(); if (trimmed) handleLine(trimmed); },
    onOverflow: error => onEvent({ type: 'error', message: error.message, raw: '' }),
  });
  const state: QoderTranslationState = { emittedThinkingStart: false };

  function handleLine(line: string) {
    try {
      translateObject({ obj: JSON.parse(line), rawLine: line, state, onEvent });
    } catch {
      onEvent({ type: 'raw', line });
    }
  }

  function feed({ chunk }: { chunk: unknown }) {
    lines.feed({ chunk: Buffer.isBuffer(chunk) ? decoder.write(chunk) : decoder.end() + stringifyContent({ value: chunk }) });
  }

  function flush() {
    lines.feed({ chunk: decoder.end() });
    lines.flush();
  }

  return { feed, flush };
}
