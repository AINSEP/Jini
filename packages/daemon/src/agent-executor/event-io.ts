import type { TerminalRunOutcome } from '../close-status.js';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { RunByteJournal } from '../continuation/journal.js';
import { appendSerialTask } from '@jini-ai/core/primitives';
import { createMessageRelay } from './message-relay.js';
import { keepTextEnd } from '@jini-ai/core/redaction';
import { createToolResultDiagnosticProjection, sliceWholeTail } from '../tool-result-diagnostics.js';
import type { RunMessageRelay } from './message-relay.js';
import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { JournalEntry, RunAgentPayload } from '@jini-ai/protocol';

// Omit absent metadata so all child transports hand the lifecycle the same finish options.
export function childFinishOptions(sessionRef: string | undefined, reason: string | undefined, status?: TerminalRunOutcome) {
  // Cancel wins over a turn cap: a host offers "Continue" from the reason.
  if (status === 'cancelled') reason = undefined;
  return {
    ...(sessionRef !== undefined ? { sessionRef } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
}

// A late emit can race a terminal run. Keep later events/cleanup ordered even after failure;
// lifecycle exceptions can contain provider text, so report only this fixed diagnostic.
function reportDroppedEmit(): void {
  console.warn('[daemon] Queued lifecycle event could not be delivered.');
}

/**
 * Gap 1's byte-journal record for bytes the host sent to the child's stdin — always `trust:
 * 'trusted'`, since these are bytes this driver itself composed and wrote, not agent output. See
 * `packages/daemon/src/continuation/journal.ts`'s module doc.
 */
export function sentJournalEntry({ content }: { content: string }, _optional: Record<string, never> = {}): JournalEntry {
  return { content, provenance: { source: 'host', channel: 'stdin' }, trust: 'trusted' };
}

/**
 * Gap 1's byte-journal record for bytes a child agent process produced on `channel` — always
 * `trust: 'untrusted'`, since this is attacker-influenceable agent output the kernel does not
 * control (see `@jini-ai/protocol`'s `JournalEntry` doc on why `trust` exists).
 */
export function receivedJournalEntry({ channel, content }: { channel: 'stdout' | 'stderr'; content: string }, _optional: Record<string, never> = {}): JournalEntry {
  return { content, provenance: { source: 'agent', channel }, trust: 'untrusted' };
}

/** Install once on a driver's FIFO; close synchronously before any terminal handler yields.
 * Native runs omit registration, so they allocate no relay and emit only CLI receipts. */
export function attachMessageRelay({ register, emit, child }: {
  register: ((relay: RunMessageRelay) => void) | undefined;
  emit: (payload: RunAgentPayload) => void; child: ChildProcess;
}, _options = {}): RunMessageRelay | undefined {
  if (!register) return undefined;
  const relay = createMessageRelay({ emit });
  register(relay);
  child.once('close', () => relay.close());
  return relay;
}

export function createRunEventQueue(_required: Record<string, never>, _options = {}) {
  let emitQueue: Promise<void> = Promise.resolve();

  function enqueueEmit(task: () => Promise<unknown>): void {
    emitQueue = appendSerialTask({ previous: emitQueue, task, onError: reportDroppedEmit });
  }

  return { enqueueEmit, getTail: () => emitQueue };
}

/**
 * Most bytes of one run's stderr the run log keeps from the start. stderr is free text the CLI writes
 * for people: warnings, progress, and, when it dies, the reason. Nothing parses it into typed events,
 * so every byte kept here is the only copy, which is why it is bounded rather than projected away.
 * 1 MiB holds thousands of warning lines; a CLI run with verbose tracing (e.g. `RUST_LOG=debug`)
 * can write hundreds of MB, and all of it used to stay in the live log and the saved chat.
 */
export const STDERR_LOG_MAX_BYTES = 1024 * 1024;

/** Characters of stderr kept from after the limit, so the dying reason at the end is not lost. */
export const STDERR_LOG_TAIL_CHARS = 16 * 1024;

/** Wider than one pipe read, so the read that crosses the limit always follows one whose unfinished word waited. */
const WORD_HOLD_MARGIN_BYTES = 128 * 1024;

/** Where the unfinished word at the end of `text` starts; `text.length` when it ends between words or that word is over `max`. */
function unfinishedWordStart(text: string, max: number): number {
  const floor = Math.max(0, text.length - max - 1);
  let at = text.length;
  while (at > floor && !/\s/.test(text.charAt(at - 1))) at -= 1;
  return text.length - at > max ? text.length : at;
}

/** Head-and-tail bound on one channel: the first `maxBytes` pass, then one notice, then only the last
 * `tailChars` characters are kept and released by `flush` with the count of bytes left out. Neither
 * cut leaves part of a word: near the limit an unfinished word waits for the next chunk. */
function createHeadTailBound({ maxBytes, tailChars }: { maxBytes: number; tailChars: number }, _options = {}) {
  let kept = 0;
  let dropped = 0;
  let held = '';
  let tail = '';
  return {
    take(chunk: string): string {
      const text = held + chunk;
      held = '';
      const bytes = Buffer.byteLength(text, 'utf8');
      if (dropped === 0 && kept + bytes <= maxBytes) {
        const ready = kept + bytes > maxBytes - WORD_HOLD_MARGIN_BYTES ? text.slice(0, unfinishedWordStart(text, tailChars)) : text;
        held = text.slice(ready.length);
        kept += Buffer.byteLength(ready, 'utf8');
        return ready;
      }
      const first = dropped === 0;
      dropped += bytes;
      // Two more than is shown, so the final cut can see whether it broke a word.
      tail = sliceWholeTail(tail + text, tailChars + 2);
      return first
        ? `\n[jini] agent stderr passed the ${maxBytes}-byte run log limit; later stderr is left out except its last ${tailChars} characters, kept when the process exits.\n`
        : '';
    },
    flush(): string {
      if (dropped === 0) {
        const rest = held;
        held = '';
        return rest;
      }
      const last = keepTextEnd({ text: tail, max: tailChars });
      const out = `\n[jini] ${dropped} bytes of agent stderr were left out of the run log; the last ${last.length} characters follow.\n${last}`;
      dropped = 0; tail = '';
      return out;
    },
  };
}

/**
 * Journal before forwarding on the same FIFO, preserving untrusted byte provenance. The journal
 * keeps every byte; the run log does not:
 * - `stdout` (ACP and pi-rpc JSON-RPC streams) goes through the same line framing and media
 *   projection as structured stdout, so a screenshot in a session update is not stored a second time
 *   in 64 KiB slices;
 * - `stderr` keeps its first {@link STDERR_LOG_MAX_BYTES} and its last {@link STDERR_LOG_TAIL_CHARS}.
 * Call `flush` when the child closes, before the run ends, to release a held line or tail.
 */
/**
 * Decodes one channel's chunks as UTF-8. A read boundary can fall inside a multi-byte character;
 * `chunk.toString('utf8')` would turn each half into U+FFFD, while a `StringDecoder` holds the
 * partial bytes until the next read completes them. String chunks (an encoding set upstream) pass
 * through. `end` releases bytes still held when the channel closes.
 */
export function createUtf8ChunkDecoder() {
  const decoder = new StringDecoder('utf8');
  return {
    write: (chunk: Buffer | string): string => (typeof chunk === 'string' ? chunk : decoder.write(chunk)),
    end: (): string => decoder.end(),
  };
}

export function createRawChannelListener({ runId, lifecycle, journal, enqueueEmit, channel }: {
  runId: string; lifecycle: RunLifecycle; journal: RunByteJournal | undefined;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit']; channel: 'stdout' | 'stderr';
}, _options = {}) {
  const projection = channel === 'stdout' ? createToolResultDiagnosticProjection({}) : undefined;
  const bound = createHeadTailBound({ maxBytes: STDERR_LOG_MAX_BYTES, tailChars: STDERR_LOG_TAIL_CHARS });
  const emit = (text: string): void => {
    if (text) enqueueEmit(() => lifecycle.emit({ runId, input: { event: channel, data: { chunk: text } } }));
  };
  const decoder = createUtf8ChunkDecoder();
  const take = (text: string): void => {
    if (!text) return;
    if (journal) enqueueEmit(() => journal.record({ runId, entry: receivedJournalEntry({ channel, content: text }) }));
    emit(projection ? projection.feed({ chunk: text }) : bound.take(text));
  };
  const listener = (chunk: Buffer | string): void => take(decoder.write(chunk));
  return Object.assign(listener, { flush: (): void => {
    take(decoder.end());
    emit(projection ? projection.flush({}) : bound.flush());
  } });
}
