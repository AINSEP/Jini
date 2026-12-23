import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { isTerminalRunStatus, type ChatMessage } from '../../core/messages.js';
import type { UseAssistantChatsOptions } from './assistant-chats-contracts.js';

type BackgroundPort = NonNullable<UseAssistantChatsOptions['backgroundRuns']>;
type FinishEvent = Parameters<BackgroundPort['onRunFinished']>[0];
interface TrackedRun {
  conversationId: string;
  querying: boolean;
  /** A status lookup has seen it running. Saved history alone may be stale. */
  alive: boolean;
  /** When its chat last left the screen, and when it came back. */
  hiddenAt?: number;
  shownAt?: number;
}

const CHECK_INTERVAL_MS = 2_000;

export function useBackgroundRunFinish({
  port, activeIdRef, initialMessages, activeId,
}: {
  port: BackgroundPort | undefined;
  activeIdRef: RefObject<string | null>;
  initialMessages: ChatMessage[];
  activeId: string | null;
}) {
  const tracked = useRef(new Map<string, TrackedRun>()).current;
  const settled = useRef(new Set<string>()).current;
  const shown = useRef<string | null>(null);
  const latestPort = useRef(port);
  latestPort.current = port;

  const observe = useCallback((conversationId: string | null, messages: ChatMessage[]) => {
    if (!conversationId) return;
    const last = messages.findLast(message => message.role === 'assistant' && message.runId !== undefined);
    const finishedId = terminalRunId(last);
    if (finishedId) {
      const event = claimTracked(tracked, { runId: finishedId, conversationId, message: last! });
      if (event) notify(latestPort.current, event);
      settled.add(finishedId);
      return;
    }
    // Legacy rows with an id but no status may have completed before this page opened.
    const runId = pendingRunId(last);
    if (latestPort.current && runId && !settled.has(runId) && !tracked.has(runId)) {
      tracked.set(runId, { conversationId, querying: false, alive: false });
    }
  }, [settled, tracked]);

  // Before the observe effect, so a returning chat is stamped before its history is read.
  useEffect(() => {
    const left = shown.current;
    shown.current = activeId;
    if (left !== activeId) stampVisibility(tracked, { left, entered: activeId, now: Date.now() });
  }, [activeId, tracked]);
  useEffect(() => observe(activeId, initialMessages), [activeId, initialMessages, observe]);
  const enabled = port !== undefined;
  useEffect(() => {
    // A host may drop the port while disconnected; known runs wait for it to come back.
    if (!enabled) return;
    let disposed = false;
    async function check(runId: string, run: TrackedRun, current: BackgroundPort) {
      run.querying = true;
      try {
        const outcome = await current.fetchRunStatus(runId);
        if (disposed || tracked.get(runId) !== run) return;
        if (!isFinalOutcome(outcome)) {
          if (outcome === 'queued' || outcome === 'running') run.alive = true;
          return;
        }
        // Claim before the callback. Replays, reconnects, and a host callback throwing cannot
        // deliver the same completion a second time.
        tracked.delete(runId);
        settled.add(runId);
        // A run never seen running may have finished before this page opened.
        if (run.alive && run.conversationId !== activeIdRef.current) {
          notify(latestPort.current, { runId, conversationId: run.conversationId, outcome });
        }
      } catch {
        // A connection can go away with the pane. Keep the run until an authoritative status arrives.
      } finally {
        run.querying = false;
      }
    }
    const timer = setInterval(() => {
      const current = latestPort.current;
      if (!current) return;
      for (const [runId, run] of tracked) {
        // A run on screen is asked about only until it is confirmed running.
        if (!run.querying && (!run.alive || run.conversationId !== activeIdRef.current)) void check(runId, run, current);
      }
    }, CHECK_INTERVAL_MS);
    return () => { disposed = true; clearInterval(timer); };
  }, [activeIdRef, enabled, settled, tracked]);

  return observe;
}

/** Whether a status answer says the run is over. */
function isFinalOutcome(outcome: unknown): outcome is FinishEvent['outcome'] {
  return outcome === 'succeeded' || outcome === 'failed' || outcome === 'canceled';
}

/** Stops tracking a run its own transcript shows as finished. Returns the report still owed when
 * the person came back before the next poll saw it. */
function claimTracked(
  tracked: Map<string, TrackedRun>,
  { runId, conversationId, message }: { runId: string; conversationId: string; message: ChatMessage },
): FinishEvent | undefined {
  const run = tracked.get(runId);
  if (run?.conversationId !== conversationId) return undefined;
  tracked.delete(runId);
  return finishedWhileHidden(run, message.endedAt)
    ? { runId, conversationId, outcome: message.runStatus as FinishEvent['outcome'] } : undefined;
}

function stampVisibility(
  tracked: ReadonlyMap<string, TrackedRun>,
  { left, entered, now }: { left: string | null; entered: string | null; now: number },
): void {
  for (const run of tracked.values()) {
    if (run.conversationId === left) {
      run.hiddenAt = now;
      delete run.shownAt;
    } else if (run.conversationId === entered) run.shownAt = now;
  }
}

/** Whether the run ended after its chat left the screen and before it came back. */
function finishedWhileHidden({ hiddenAt, shownAt }: TrackedRun, endedAt: number | undefined): boolean {
  if (hiddenAt === undefined || endedAt === undefined) return false;
  return endedAt >= hiddenAt && (shownAt === undefined || endedAt <= shownAt);
}

function notify(port: BackgroundPort | undefined, event: FinishEvent): void {
  try {
    port?.onRunFinished(event);
  } catch {
    // The run is already claimed; a failing host callback must not break the transcript update.
  }
}

function terminalRunId(message: ChatMessage | undefined): string | undefined {
  return message?.role === 'assistant' && isTerminalRunStatus({ status: message.runStatus })
    ? message.runId : undefined;
}

function pendingRunId(message: ChatMessage | undefined): string | undefined {
  return message?.runStatus === 'queued' || message?.runStatus === 'running' ? message.runId : undefined;
}
