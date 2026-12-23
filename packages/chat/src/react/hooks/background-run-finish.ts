import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { isTerminalRunStatus, type ChatMessage } from '../../core/messages.js';
import type { UseAssistantChatsOptions } from './assistant-chats-contracts.js';

type BackgroundPort = NonNullable<UseAssistantChatsOptions['backgroundRuns']>;
interface TrackedRun { conversationId: string; querying: boolean }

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
  const latestPort = useRef(port);
  latestPort.current = port;

  const observe = useCallback((conversationId: string | null, messages: ChatMessage[]) => {
    if (!conversationId || !latestPort.current) return;
    const last = messages.findLast(message => message.role === 'assistant' && message.runId !== undefined);
    const finishedId = terminalRunId(last);
    if (finishedId) {
      if (tracked.get(finishedId)?.conversationId === conversationId) tracked.delete(finishedId);
      settled.add(finishedId);
      return;
    }
    // Legacy rows with an id but no status may have completed before this page opened.
    const runId = pendingRunId(last);
    if (runId && !settled.has(runId) && !tracked.has(runId)) {
      tracked.set(runId, { conversationId, querying: false });
    }
  }, [settled, tracked]);

  useEffect(() => observe(activeId, initialMessages), [activeId, initialMessages, observe]);
  const enabled = port !== undefined;
  useEffect(() => {
    if (!enabled) {
      tracked.clear();
      return;
    }
    let disposed = false;
    async function check(runId: string, run: TrackedRun, current: BackgroundPort) {
      run.querying = true;
      try {
        const outcome = await current.fetchRunStatus(runId);
        if (disposed || tracked.get(runId) !== run) return;
        if (outcome !== 'succeeded' && outcome !== 'failed' && outcome !== 'canceled') return;
        // Claim before the callback. Replays, reconnects, and a host callback throwing cannot
        // deliver the same completion a second time.
        tracked.delete(runId);
        settled.add(runId);
        if (run.conversationId !== activeIdRef.current) {
          latestPort.current?.onRunFinished({ runId, conversationId: run.conversationId, outcome });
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
        if (!run.querying && run.conversationId !== activeIdRef.current) void check(runId, run, current);
      }
    }, CHECK_INTERVAL_MS);
    return () => { disposed = true; clearInterval(timer); };
  }, [activeIdRef, enabled, settled, tracked]);

  return observe;
}

function terminalRunId(message: ChatMessage | undefined): string | undefined {
  return message?.role === 'assistant' && isTerminalRunStatus({ status: message.runStatus })
    ? message.runId : undefined;
}

function pendingRunId(message: ChatMessage | undefined): string | undefined {
  return message?.runStatus === 'queued' || message?.runStatus === 'running' ? message.runId : undefined;
}
