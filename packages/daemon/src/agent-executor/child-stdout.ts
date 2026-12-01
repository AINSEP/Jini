import { createToolResultDiagnosticProjection } from '../tool-result-diagnostics.js';
import { createSanitizedLineStream } from './sanitized-line-stream.js';
import { acceptsMidRunUserMessages } from './message-relay.js';
import { receivedJournalEntry } from './event-io.js';
import type { createRunEventQueue } from './event-io.js';
import type { WireChildLifecycleContext, ChildRunSignals } from './child-lifecycle.js';
import type { StreamHandler } from './contracts.js';

/** Maximum bytes retained for one incomplete sanitized stdout line. Hosts may override it. */
export const DEFAULT_BUFFERED_STDOUT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The host-authored note appended to a truncated flush. Written *after* the def's own `sanitize`
 * runs, never before: it is this driver's own text, not agent output, and passing it through a
 * consumer-supplied redactor could silently delete the one line that says output is missing.
 */
function bufferedStdoutTruncationNotice(droppedBytes: number, maxBytes: number): string {
  return `\n[jini] agent stdout truncated: ${droppedBytes} byte(s) dropped after the ${maxBytes}-byte buffer limit was reached.\n`;
}

/** Keeps exact-byte auditing separate from retained diagnostics on the run's existing FIFO.
 * Projection retains at most one bounded frame; ordinary stdout keeps its legacy byte journal. */
export function createStdoutDiagnostics({ ctx, enqueueEmit }: {
  ctx: WireChildLifecycleContext;
  enqueueEmit: (task: () => Promise<unknown>) => void;
}, _options = {}) {
  const { runId, lifecycle, journal, stdoutJournalBlobs } = ctx;
  const projection = ctx.delegatedResultCorrelation && ctx.streamFormat === 'claude-stream-json'
    ? createToolResultDiagnosticProjection({}) : undefined;

  function emit({ text }: { text: string }): void {
    if (text) enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'stdout', data: { chunk: text } } }));
  }

  return {
    record({ chunk, text }: { chunk: Buffer | string; text: string }): void {
      if (!journal) return;
      if (projection && stdoutJournalBlobs) {
        enqueueEmit(() => stdoutJournalBlobs.record({ runId, chunk }));
      } else {
        enqueueEmit(() => journal.record({ runId, entry: receivedJournalEntry({ channel: 'stdout', content: text }) }));
      }
    },
    feed({ text }: { text: string }): void {
      emit({ text: projection ? projection.feed({ chunk: text }) : text });
    },
    flush(): void {
      emit({ text: projection?.flush({}) ?? '' });
    },
  };
}

export function createChildStdout({ ctx, signals, stdoutDiagnostics, enqueueEmit, scanControlLines, getParser }: {
  ctx: WireChildLifecycleContext;
  signals: ChildRunSignals;
  stdoutDiagnostics: ReturnType<typeof createStdoutDiagnostics>;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
  scanControlLines: (text: string) => void;
  getParser: () => StreamHandler | null;
}, _options = {}) {
  const { runId, def, streamFormat, lifecycle } = ctx;
  // `def.stdoutPolicy` read once, up front, so the per-chunk handler below is a single boolean
  // test rather than a repeated union narrowing. `undefined` means
  // live — see this function's own doc.
  const stdoutPolicy = def.stdoutPolicy;
  const lineStdout = stdoutPolicy?.buffering === 'line' ? createSanitizedLineStream({
    maxBytes: ctx.bufferedStdoutMaxBytes, sanitize: stdoutPolicy.sanitize,
    emit: ({ text }) => {
      stdoutDiagnostics.feed({ text });
      if (streamFormat === 'plain') enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: text } } }));
      else getParser()?.feed({ chunk: text });
    },
    onOverflow: ({ bytes }) => enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'error', data: {
      message: bufferedStdoutTruncationNotice(bytes, ctx.bufferedStdoutMaxBytes),
    } } })),
  }) : undefined;
  return {
    onData: (chunk: Buffer | string) => onData({ ctx, signals, lineStdout, stdoutDiagnostics, enqueueEmit, scanControlLines, getParser, chunk }),
    flushLine: () => lineStdout?.flush({}),
  };
}

function onData({ ctx, signals, lineStdout, stdoutDiagnostics, enqueueEmit, scanControlLines, getParser, chunk }: {
  ctx: WireChildLifecycleContext; signals: ChildRunSignals;
  lineStdout: ReturnType<typeof createSanitizedLineStream> | undefined;
  stdoutDiagnostics: ReturnType<typeof createStdoutDiagnostics>;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
  scanControlLines: (text: string) => void; getParser: () => StreamHandler | null; chunk: Buffer | string;
}, _options = {}): void {
  const { runId, def, streamFormat, lifecycle } = ctx;
  const text = chunk.toString('utf8');
  stdoutDiagnostics.record({ chunk, text });
  if (lineStdout) { lineStdout.feed({ chunk: text }); return; }
  if (streamFormat === 'plain' && text.length > 0) signals.userVisibleOutputSeen = true;
  if (streamFormat === 'plain') {
    enqueueEmit(() => lifecycle.emit({ runId: runId, input: { event: 'stdout', data: { chunk: text } } }));
    enqueueEmit(() => lifecycle.emit({ runId: runId, input: { event: 'agent', data: { type: 'text_delta', delta: text } } }));
    return;
  }
  stdoutDiagnostics.feed({ text });
  // Receipts, background membership and turn ends must be processed in the same wire order.
  // streamHandler is non-null here: the plain-format branch returned above.
  if (acceptsMidRunUserMessages({ def })) scanControlLines(text);
  else getParser()!.feed({ chunk: text });
}
