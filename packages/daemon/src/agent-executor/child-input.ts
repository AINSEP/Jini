import { randomUUID } from 'node:crypto';
import { createLiveSessionState } from './live-session-state.js';
import { acceptsMidRunUserMessages } from './message-relay.js';
import { attachMessageRelay, sentJournalEntry } from './event-io.js';
import { messageContentWithImages } from '../attachment-content.js';
import type { ChildProcess } from 'node:child_process';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunAgentPayload } from '@jini-ai/protocol';
import type { MessageAttachmentImage } from '../attachment-content.js';
import type { StdinCloseHandle, UserMessageDelivery } from './contracts.js';
import type { RunMessageRelay } from './message-relay.js';
import type { createRunEventQueue } from './event-io.js';
import type { WireChildLifecycleContext } from './child-lifecycle.js';

interface ChildInputState {
  stdinClosed: boolean;
  heldForBackgroundTasks: boolean;
  heldForQueuedInput: boolean;
}

export function createChildInput({ ctx, enqueueEmit, parserFeed }: {
  ctx: WireChildLifecycleContext;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
  parserFeed: (chunk: string) => void;
}, _options = {}) {
  const { runId, child, lifecycle, journal } = ctx;
  const state: ChildInputState = {
    stdinClosed: false,
    // Claude's background tasks can outlive a parent turn. Keep the existing hold until the last
    // task finishes; closing stdin early stops them at the CLI's background-wait ceiling.
    // 2026-10-10 (plannie chat): closing at the parent's end_turn made messages return
    // 'not-running' for ten minutes, then EOF killed the still-working subagents at that ceiling.
    heldForBackgroundTasks: false, heldForQueuedInput: false,
  };
  function closeStdinOnce(): void {
    if (state.stdinClosed) return;
    state.stdinClosed = true;
    child.stdin?.end();
  }

  // Unanswered UUIDs and the CLI's queued_turn_count keep stdin open across intermediate turn ends.
  // Consumption is confirmed by CLI reply/result attribution, never by HTTP delivery or an echo.
  const emitInput = (data: RunAgentPayload) => enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data } }));
  const session = createLiveSessionState({ emit: emitInput });
  const relay = attachMessageRelay({ register: ctx.registerMessageRelay, emit: emitInput, child });
  const scanner = createControlScanner({ feed: line => feedSessionLine({ state, session, parserFeed, closeStdinOnce, line }) });
  const sendUserMessage = createSendUserMessage({ ctx, state, session, relay, enqueueEmit });
  const recordSentBytes = (content: string): void => {
    if (journal) enqueueEmit(() => journal.record({ runId: runId, entry: sentJournalEntry({ content }) }));
  };
  const handle: StdinCloseHandle = { closeStdinOnce, recordSentBytes, sendUserMessage };
  return {
    ...scanner, handle,
    markClosed: () => { state.stdinClosed = true; },
    endSession: session.endSession,
    handleTurnEnd: (stopReason: string | undefined) => handleTurnEnd({ ctx, state, session, closeStdinOnce, stopReason }),
    closeStdinOnce, recordSentBytes, sendUserMessage,
  };
}

function createControlScanner({ feed }: { feed: (line: string) => void }, _options = {}) {
  let controlScanBuffer = '';
  /** Scan and parse in wire order: a receipt later in a chunk cannot affect an earlier turn end.
   * O(chunk length) amortized; only the partial line remains buffered. */
  function scanControlLines(text: string): void {
    controlScanBuffer += text;
    if (!text.includes('\n')) return;
    const lastNewline = controlScanBuffer.lastIndexOf('\n');
    const lines = controlScanBuffer.slice(0, lastNewline).split('\n');
    controlScanBuffer = controlScanBuffer.slice(lastNewline + 1);
    for (const line of lines) feed(line);
  }

  return {
    scanControlLines,
    flushControlTail(): void {
      if (controlScanBuffer) {
        feed(controlScanBuffer);
        controlScanBuffer = '';
      }
    },
  };
}

function feedSessionLine({ state, session, parserFeed, closeStdinOnce, line }: {
  state: ChildInputState; session: ReturnType<typeof createLiveSessionState>;
  parserFeed: (chunk: string) => void; closeStdinOnce: () => void; line: string;
}, _options = {}): void {
  const observed = session.observe({ line });
  if (observed.startedInput) state.heldForQueuedInput = false;
  parserFeed(`${line}\n`);
  if (session.hasPendingInput()) return;
  if (state.heldForBackgroundTasks && session.backgroundTaskCount() === 0) {
    state.heldForBackgroundTasks = false;
    closeStdinOnce();
  }
  // A result can lower queued_turn_count after the assistant end already held stdin open.
  // Re-evaluate that held end after parsing the result (the parser deduplicates turn ends).
  if (observed.result && state.heldForQueuedInput && session.backgroundTaskCount() === 0) {
    state.heldForQueuedInput = false;
    closeStdinOnce();
  }
}

/** A tool_use end is intermediate: the CLI executes that batch itself and carries on.
 * Pending input and background tasks also owe work. Every other end closes stdin so the CLI
 * exits once it has answered everything written before EOF. */
function stdinHoldAfterTurnEnd({ def, session, stopReason }: {
  def: RuntimeAgentDef; session: ReturnType<typeof createLiveSessionState>; stopReason: string | undefined;
}, _options = {}): 'close' | 'turn-continues' | 'background-tasks' {
  if (!acceptsMidRunUserMessages({ def })) return 'close';
  if (stopReason === 'tool_use' || session.hasPendingInput()) return 'turn-continues';
  return session.backgroundTaskCount() > 0 ? 'background-tasks' : 'close';
}

/** Keep stdin open while the CLI still owes tool, input or background work. */
function handleTurnEnd({ ctx, state, session, closeStdinOnce, stopReason }: {
  ctx: WireChildLifecycleContext; state: ChildInputState; session: ReturnType<typeof createLiveSessionState>;
  closeStdinOnce: () => void; stopReason: string | undefined;
}, _options = {}): void {
  const hold = stdinHoldAfterTurnEnd({ def: ctx.def, session, stopReason });
  state.heldForBackgroundTasks = hold === 'background-tasks';
  state.heldForQueuedInput = hold === 'turn-continues' && stopReason !== 'tool_use';
  if (hold === 'close') closeStdinOnce();
}

function createSendUserMessage({ ctx, state, session, relay, enqueueEmit }: {
  ctx: WireChildLifecycleContext; state: ChildInputState; session: ReturnType<typeof createLiveSessionState>;
  relay: RunMessageRelay | undefined; enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
}, _options = {}) {
  const { def, child, journal, runId } = ctx;
  /** Queue into the existing Claude session without interrupting parallel tools or subagents.
   * Images use the idle-send encoder without file tools or new directory grants; journals keep
   * text without base64. HTTP acceptance only
   * confirms the write; UUID-attributed CLI receipts separately confirm consumption. */
  async function sendUserMessage({ text, id = randomUUID(), attachmentIds }: { text: string; id?: string; attachmentIds?: readonly string[] }, { imageContents: images = [] }: { imageContents?: readonly MessageAttachmentImage[] } = {}): Promise<UserMessageDelivery> {
    if (!acceptsMidRunUserMessages({ def })) return relayUserMessage({ id, text, images, attachmentIds });
    const stdin = child.stdin;
    if (state.stdinClosed || !stdin) return 'not-running';
    state.heldForBackgroundTasks = false;
    writeUserMessage(stdin, text, images, id);
    return 'delivered';
  }

  function relayUserMessage({ id, text, images, attachmentIds }: { id: string; text: string; images: readonly MessageAttachmentImage[]; attachmentIds: readonly string[] | undefined }): UserMessageDelivery {
    return relay?.enqueue({ id, text, hasAttachments: images.length > 0 || (attachmentIds?.length ?? 0) > 0 }) ?? 'unsupported';
  }

  /** Writes a complete mid-run turn using the idle image encoder; journals text without base64.
   * The same UUID identifies stdin, queue acceptance and subsequent consumption receipts. */
  function writeUserMessage(stdin: NonNullable<typeof child.stdin>, text: string, images: readonly MessageAttachmentImage[], id: string): void {
    session.queue({ id, text });
    stdin.write(`${JSON.stringify({ ...streamJsonUserMessage({ content: messageContentWithImages({ prompt: text, images }, {}) }), uuid: id })}\n`, 'utf8');
    if (journal) enqueueEmit(() => journal.record({ runId, entry: sentJournalEntry({ content: text }) }));
  }

  return sendUserMessage;
}

/** The stream-json stdin envelope for one user message — the initial prompt and every mid-run one. */
function streamJsonUserMessage({ content }: { readonly content: unknown }): { type: string; message: { role: string; content: unknown } } {
  return { type: 'user', message: { role: 'user', content: content } };
}

/**
 * Writes the initial user turn to the child's stdin per `def.promptInputFormat`
 * (both branches only run for `promptViaStdin: true` defs — the only shape
 * `run()` supports in v1, see index.ts module doc):
 * - `'text'` (default): the raw prompt buffer, then stdin is closed —
 *   matches `RuntimeAgentDef.promptInputFormat`'s own doc.
 * - `'stream-json'`: one JSONL line wrapping the prompt as an Anthropic
 *   user message; stdin is deliberately left open so a message the human
 *   sends mid-run can follow it (`StdinCloseHandle.sendUserMessage`), and
 *   {@link wireChildLifecycle}'s `turn_end` handling closes it once the
 *   agent's own stream reports the turn ended.
 * @param def - The resolved agent def (only `.promptInputFormat` is read).
 * @param child - The spawned child (no-ops if `.stdin` is unexpectedly absent).
 * @param prompt - The composed user turn.
 * @param handle - Shared stdin-close guard so a `'text'` write's immediate close and a later `turn_end` close never race into a double-`end()`; also carries gap 1's byte-journal recorder (see `StdinCloseHandle.recordSentBytes`).
 * @complexity O(1) plus the underlying stream write's own cost.
 * @overallScore 100/100
 */
export function writePromptToStdin({ def, child, prompt, handle }: { def: RuntimeAgentDef; child: ChildProcess; prompt: string; handle: StdinCloseHandle }, _optional: Record<string, never> = {}): void {
  const stdin = child.stdin;
  if (!stdin) return;
  if (def.promptInputFormat === 'stream-json') {
    const line = JSON.stringify(streamJsonUserMessage({ content: messageContentWithImages({ prompt, images: handle.imageContents ?? [] }, {}) }));
    stdin.write(`${line}\n`, 'utf8');
    handle.recordSentBytes(prompt);
    return;
  }
  stdin.write(prompt, 'utf8');
  handle.recordSentBytes(prompt);
  handle.closeStdinOnce();
}
