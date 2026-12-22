/** @module json-event-stream
 * Multi-CLI JSON event parsing with per-handler stream state. */
import { createBoundedLineStream } from './core/bounded-line-stream.js';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import { handleAntigravityEvent } from './defs/antigravity/event-stream.js';
import { codexStartupParser, createCodexStreamState, flushCodexError, handleCodexEvent } from './defs/codex/event-stream.js';
import { createOpenCodeStreamState, emitOpenCodeModelReceipt, handleOpenCodeEvent, openCodeStartupParser } from './defs/opencode/event-stream.js';
import { createLegacyGoogleStreamState, flushPendingArtifactText, handleLegacyGoogleStreamEvent } from './defs/gemini/event-stream.js';
import { handleKimiEvent } from './defs/kimi/event-stream.js';
import { createCursorStreamState, handleCursorEvent } from './defs/cursor-agent/event-stream.js';
import { getRecord } from './json-event-stream-shared.js';
import type { ParserState, StreamEventHandler } from './json-event-stream-shared.js';

const MODEL_RECEIPT_FRAME_TYPES: ReadonlySet<string> = new Set(['session.created', 'thread.started', 'turn.started', 'model.changed']);

// Preserve structured model receipts before vendor event translation. These fields describe
// session/turn/assistant-message metadata; generated text is never used for model identity.
function emitModelReceipts(value: unknown, onEvent: StreamEventHandler): void {
  const obj = getRecord({ value });
  if (!obj) return;
  emitOpenCodeModelReceipt(obj, onEvent);
  if (typeof obj.model === 'string' && MODEL_RECEIPT_FRAME_TYPES.has(String(obj.type))) {
    onEvent({ type: 'status', label: 'model', model: obj.model });
  }
}

const PARSERS_BY_KIND: ReadonlyMap<string, (required: { obj: unknown; onEvent: StreamEventHandler; state: ParserState }) => boolean> = new Map([
  ['antigravity', ({ obj: frame, onEvent: emit, state }) => handleAntigravityEvent({ frame, emit, state: state.antigravity })],
  ['opencode', handleOpenCodeEvent],
  ['legacy-google-stream-json', handleLegacyGoogleStreamEvent],
  ['kimi', handleKimiEvent],
  ['cursor-agent', handleCursorEvent],
  ['codex', handleCodexEvent],
]);

const STARTUP_PARSERS: ReadonlyMap<string, typeof codexStartupParser> = new Map([
  ['codex', codexStartupParser],
  ['opencode', openCodeStartupParser],
]);

function observeOpenCodeTerminal({ value, trace }: { value: unknown; trace: StartupTrace }): void {
  const frame = getRecord({ value });
  // Intermediate tool steps also emit step_finish. Only a provider stop is evidence of a final reply.
  if (frame?.type === 'step_finish' && getRecord({ value: frame.part })?.reason === 'stop') {
    trace({ name: 'stream.turn-completed', phase: 'point' });
  }
}

export function createJsonEventStreamHandler({ kind, onEvent }: { kind: string; onEvent: StreamEventHandler },
  { startupTrace, resumedSession }: {
    startupTrace?: StartupTrace | undefined;
    /** A one-shot run that resumed an earlier session; its usage can cover earlier replies too. */
    resumedSession?: boolean | undefined;
  } = {},
): { feed(required: { chunk: string }): void; flush(): void } {
  const lines = createBoundedLineStream({
    onLine: line => { const trimmed = line.trim(); if (trimmed) handleLine(trimmed); },
    onOverflow: error => onEvent({ type: 'error', message: error.message, raw: '' }),
  });
  const state: ParserState = {
    antigravity: { textEmitted: false, toolUses: new Set<string>(), toolResults: new Set<string>() },
    cursor: createCursorStreamState(),
    opencode: createOpenCodeStreamState(),
    codex: createCodexStreamState({ resumedThread: resumedSession }),
    legacyGoogle: createLegacyGoogleStreamState(),
  };
  const traced = startupTrace ? STARTUP_PARSERS.get(kind)?.({ trace: startupTrace }) : undefined;
  const parse = traced ?? PARSERS_BY_KIND.get(kind);

  function handleLine(line: string): void {
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      onEvent({ type: 'raw', line });
      return;
    }

    if (kind === 'opencode' && startupTrace) observeOpenCodeTerminal({ value: obj, trace: startupTrace });
    emitModelReceipts(obj, onEvent);
    if (parse?.({ obj, onEvent, state })) return;

    onEvent({ type: 'raw', line });
  }

  function feed({ chunk }: { chunk: string }) {
    lines.feed({ chunk: chunk });
  }

  function flush(): void {
    lines.flush();
    flushPendingArtifactText({ state, onEvent });
    flushCodexError({ state, onEvent });
  }

  return { feed, flush };
}
