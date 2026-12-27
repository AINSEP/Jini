import { terminalMessageNotice } from '../durable-projection.js';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { isTerminalRunStatus, type ChatMessage } from "../messages.js";
import type { RunHandlers } from "../transport.js";
import { translateRunFrame } from "../run-events/entry.js";
import type { RunNotices } from "../run-events/entry.js";

export interface DurableRunBinding { readonly messageId: string; readonly conversationId: string }


export interface DurableSubscriptionPorts {
  /** Absent recover intent preserves legacy recovery; false requests only the saved checkpoint. */
  readonly read: (required: { runId: string; messageId?: string }, optional: { recover?: boolean }) => Promise<ChatMessage | null | "gone">;
  readonly stream: (required: { runId: string; cursor: string; frame: (kind: string, data: string, cursor: string) => void; dropped: (reason?: string) => void }, optional: {}) => () => void;
  readonly schedule: (required: { work: () => void; delayMs: number }, optional: {}) => () => void;
}

/** Mutable state of one followed run; every helper below reads and writes this one object. */
interface FollowState {
  streamEpoch: number;
  runId: string;
  cursor: string;
  stopped: boolean;
  reading: boolean;
  recoveryPending: boolean;
  /** Set after a failed read is reported, until one applies cleanly again. */
  readFailureReported: boolean;
  /** Tool call ids that a checkpoint has delivered to the host. */
  readonly shownCalls: Set<string>;
  dropped: boolean;
  reconnectDelayMs: number;
  stopStream: (() => void) | undefined;
  stopTimer: (() => void) | undefined;
  messageId: string | undefined;
  /** The abort listener registered on the caller's signal, so teardown can remove exactly it. */
  abortListener: () => void;
}

/** Injected collaborators of one followed run; never mutated. */
interface FollowEnv {
  readonly handlers: RunHandlers;
  readonly signal: AbortSignal | undefined;
  readonly binding: DurableRunBinding | undefined;
  readonly ports: DurableSubscriptionPorts;
  readonly notices: RunNotices;
  readonly bindings: Map<string, DurableRunBinding>;
  readonly report: Pick<Logger, "info">;
}

type FollowCtx = { s: FollowState; env: FollowEnv };

/** Each stream is torn down exactly once: a dropped stream is closed on disconnect, and a later reopen or stop must not close it again. */
function closeStream({ s }: FollowCtx) {
  const close = s.stopStream;
  s.stopStream = undefined;
  close?.();
}

function stopFollowing(ctx: FollowCtx) {
  const { s, env } = ctx;
  s.stopped = true;
  s.streamEpoch += 1;
  closeStream(ctx);
  s.stopTimer?.();
  env.signal?.removeEventListener("abort", s.abortListener);
}

function notifyTerminal({ ctx, message, status, handlers }: {
  ctx: FollowCtx; message: ChatMessage; status: ChatMessage['runStatus']; handlers: FollowCtx['env']['handlers'];
}, _optional = {}): void {
  if (status === 'succeeded' || status === 'failed' || status === 'canceled') {
    handlers.onTerminal?.({ status, runId: message.runId ?? ctx.s.runId, events: message.events ?? [], ...(message.endedAt === undefined ? {} : { endedAt: message.endedAt }) });
  }
}

function savedFailure(message: ChatMessage): string {
  const reason = terminalMessageNotice({ message });
  return reason && reason !== 'This turn failed.' ? reason : 'The assistant could not finish this answer. Saved work is above.';
}

function finish(ctx: FollowCtx, message: ChatMessage) {
  const { handlers } = ctx.env;
  const status = message.runStatus;
  // The durable row proves logical completion. Notify before any stream/process cleanup.
  try {
    handlers.onCheckpoint?.(message);
    notifyTerminal({ ctx, message, status, handlers });
  } finally { stopFollowing(ctx); }
  if (status === 'failed' && !handlers.onCheckpoint) handlers.onError(new Error(savedFailure(message)));
  handlers.onDone(message.events ?? []);
}

function openStream(ctx: FollowCtx) {
  const { s, env } = ctx;
  s.streamEpoch += 1;
  const epoch = s.streamEpoch;
  s.dropped = false;
  closeStream(ctx);
  let close: () => void;
  try {
    close = env.ports.stream({ runId: s.runId, cursor: s.cursor,
      frame: (...args) => { if (epoch === s.streamEpoch) deliverFrame(ctx, ...args); },
      dropped: () => { if (epoch === s.streamEpoch) onDisconnected(ctx); },
    }, {});
  } catch (error) {
    if (epoch === s.streamEpoch) onDisconnected(ctx);
    if (!s.reading && !s.stopped) return;
    throw error;
  }
  if (s.stopped || epoch !== s.streamEpoch) close();
  else s.stopStream = close;
}

/** One timer owns reconnects, including faults during a checkpoint read. No cursor reset. */
function onDisconnected(ctx: FollowCtx) {
  const { s, env } = ctx;
  if (s.stopped || s.dropped) return;
  s.dropped = true;
  s.streamEpoch += 1;
  env.handlers.onTurnState?.("disconnected");
  if (s.stopped) return;
  s.recoveryPending = true;
  s.reconnectDelayMs = Math.min(30_000, Math.max(1_000, s.reconnectDelayMs * 2));
  // Metadata only: neither frame contents nor saved user messages belong in transport logs.
  env.report.info({ message: "[durable-subscription] Stream disconnected; retrying." }, { meta: { runId: s.runId, cursor: s.cursor, retryDelayMs: s.reconnectDelayMs } });
  closeStream(ctx);
  if (!s.reading) scheduleRead(ctx);
}

function scheduleRead(ctx: FollowCtx) {
  const { s, env } = ctx;
  s.stopTimer?.();
  s.stopTimer = env.ports.schedule({ work: () => readAndReport(ctx), delayMs: s.dropped ? s.reconnectDelayMs : 1_000 }, {});
}

/** Following stays non-fatal: the next poll retries. Only the first failure of a streak is
 *  reported, so a store that keeps failing does not log on every poll. */
function readAndReport(ctx: FollowCtx) {
  void readSaved(ctx).catch((error: unknown) => {
    const { s, env: { report: logger } } = ctx;
    if (s.readFailureReported) return;
    s.readFailureReported = true;
    logger.info({ message: "[durable-subscription] Could not load or apply the saved reply." }, { meta: { runId: s.runId }, error });
  });
}

function deliverFrame(ctx: FollowCtx, kind: string, data: string, nextCursor: string) {
  const { s, env } = ctx;
  if (s.stopped) return;
  if (nextCursor) {
    if (nextCursor !== s.cursor) s.reconnectDelayMs = 0;
    s.cursor = nextCursor;
  }
  const outcome = translateRunFrame({ kind, raw: data, notices: env.notices }, {});
  // An attempt's error/end may be followed by a continuation. Only the row can finalize it.
  if (outcome.terminal || outcome.error) { s.recoveryPending = true; readAndReport(ctx); return; }
  // With the checkpoint-capable hook, render only durable projections. Replaying a daemon
  // prefix into a seeded bubble would duplicate its text; the server folds those deltas once.
  // The exception is a result for a call that a checkpoint already delivered: Stop detaches
  // before the next read. Any other result waits, so it never lands ahead of its own call.
  const events = env.handlers.onCheckpoint ? outcome.events.filter(event => event.kind === 'tool_result' && s.shownCalls.has(event.toolUseId)) : outcome.events;
  for (const event of events) env.handlers.onEvent(event);
}

async function readSaved(ctx: FollowCtx) {
  const { s, env } = ctx;
  if (s.stopped || s.reading) return;
  s.reading = true;
  s.stopTimer?.();
  s.stopTimer = undefined;
  const recover = s.recoveryPending;
  let retryRecovery = recover;
  // Consume only when a read starts: faults during its await latch one follow-up recovery.
  s.recoveryPending = false;
  try {
    const message = await env.ports.read({ runId: s.runId, ...(s.messageId ? { messageId: s.messageId } : {}) }, { recover });
    if (s.stopped || !message) return;
    retryRecovery = false;
    if (message === "gone") { stopFollowing(ctx); env.handlers.onDone([]); return; }
    applySavedMessage(ctx, message);
    s.readFailureReported = false;
  } finally {
    // Recovery must return a body before conditional polls resume: a failed recovery followed
    // by unchanged (304) polls would otherwise leave a quiet run's dropped stream closed.
    if (retryRecovery) s.recoveryPending = true;
    s.reading = false;
    if (!s.stopped) {
      // Always schedule: an error arriving during read must not create a tight recovery loop.
      scheduleRead(ctx);
    }
  }
}

function applySavedMessage(ctx: FollowCtx, message: ChatMessage) {
  const { s, env } = ctx;
  s.messageId = message.id;
  if (isTerminalRunStatus({ status: message.runStatus })) { finish(ctx, message); return; }
  const reconnecting = s.dropped;
  env.handlers.onCheckpoint?.(message);
  if (s.stopped) return;
  for (const event of message.events ?? []) if (event.kind === 'tool_use') s.shownCalls.add(event.id);
  adoptAttempt(ctx, message.runId);
  if (s.dropped) openStream(ctx);
  if (reconnecting) reportReconnected(ctx);
}

function adoptAttempt({ s, env }: FollowCtx, runId: string | undefined): void {
  if (!runId || runId === s.runId) return;
  s.runId = runId;
  s.cursor = "";
  s.reconnectDelayMs = 0;
  if (env.binding) env.bindings.set(runId, env.binding);
  s.dropped = true;
}

function reportReconnected({ s, env }: FollowCtx): void {
  if (!s.dropped && !s.stopped) env.handlers.onTurnState?.("running");
}

/** SSE is a view of one attempt. The saved message owns terminal state and can point at a new
 * attempt after recovery; neither a browser 404 nor a closed stream may fail the logical run.
 * An explicit "gone" result ends observation and releases the caller's streaming state. */
export function followDurableRun(
  { runId: initialRunId, handlers, signal, binding, ports, notices, bindings }: { runId: string; handlers: RunHandlers; signal?: AbortSignal; binding?: DurableRunBinding; ports: DurableSubscriptionPorts; notices: RunNotices; bindings: Map<string, DurableRunBinding> }, { report = createConsoleLogger({ prefix: '' }) }: { report?: Pick<Logger, "info"> } = {},
): () => void {
  const s: FollowState = {
    streamEpoch: 0, runId: initialRunId, cursor: "", stopped: false, reading: false, recoveryPending: true,
    readFailureReported: false, shownCalls: new Set(), dropped: false, reconnectDelayMs: 0, stopStream: undefined, stopTimer: undefined, messageId: binding?.messageId,
    abortListener: () => stopFollowing(ctx),
  };
  const ctx: FollowCtx = { s, env: { handlers, signal, binding, ports, notices, bindings, report } };
  if (!signal?.aborted) {
    signal?.addEventListener("abort", s.abortListener);
    openStream(ctx);
    // Polling also covers an attempt that dies before a first frame/connection error arrives.
    if (!s.stopped && !s.dropped && !s.reading) scheduleRead(ctx);
  }
  return s.abortListener;
}
