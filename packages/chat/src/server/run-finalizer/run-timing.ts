import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { isTimingMs, RUN_ATTEMPT_TIMING_EVENT, timingRecord, type RunTiming, type ToolTiming } from '../../core/run-timing.js';

function wireRecord(raw: string): Record<string, unknown> | undefined {
  try { return timingRecord(JSON.parse(raw)); }
  catch { return undefined; }
}

function matchingFrame(raw: string, runId: string, kind: string): (Record<string, unknown> & { ts: number }) | undefined {
  const frame = wireRecord(raw);
  if (frame?.runId !== runId || frame.kind !== kind || !isTimingMs(frame.ts)) return undefined;
  return { ...frame, ts: frame.ts };
}

/** Sum the wall time spent waiting, even when multiple approvals overlap. */
function approvalClock() {
  const open = new Set<string>();
  let since: number | undefined;
  let total: number | undefined;
  const close = (at: number) => {
    if (since === undefined) return;
    total = (total ?? 0) + Math.max(0, at - since);
    since = undefined;
  };
  return {
    observe(payload: Record<string, unknown> | undefined, at: number) {
      if (typeof payload?.id !== 'string') return;
      if (payload.pending === true) {
        since ??= at;
        open.add(payload.id);
        return;
      }
      if (payload.pending === false && open.delete(payload.id) && open.size === 0) close(at);
    },
    finish(at: number) {
      close(at);
      return total;
    },
  };
}

function toolClock() {
  const calls = new Map<string, ToolTiming>();
  const echoed = new Set<string>();
  return {
    start(event: Extract<AgentEvent, { kind: 'tool_use' }>, payload: Record<string, unknown> | undefined, at: number) {
      if (typeof payload?.delegatedToolUseId === 'string') {
        echoed.add(event.id);
        return;
      }
      if (!calls.has(event.id)) calls.set(event.id, { id: event.id, name: event.name, startedAt: at });
    },
    finish(event: Extract<AgentEvent, { kind: 'tool_result' }>, payload: Record<string, unknown> | undefined, at: number) {
      if (typeof payload?.delegatedToolUseId === 'string') echoed.add(event.toolUseId);
      const call = calls.get(event.toolUseId);
      if (call && event.outcome !== 'unknown' && at >= call.startedAt) call.endedAt ??= at;
    },
    entries() { return [...calls.values()].filter(call => !echoed.has(call.id)); },
  };
}

/** A new collector per stream connection. Replays use the daemon clock and rebuild the same summary. */
export function collectRunTiming({ runId, queuedAt }: { runId: string; queuedAt: number | undefined }) {
  let startedAt: number | undefined;
  let firstTokenAt: number | undefined;
  const approvals = approvalClock();
  const tools = toolClock();

  function summary(at: number): AgentEvent | undefined {
    if (startedAt === undefined || at < startedAt) return undefined;
    const approvalWaitMs = approvals.finish(at);
    const timing: RunTiming = { runId, startedAt, tools: tools.entries(),
      ...(isTimingMs(queuedAt) && queuedAt <= startedAt ? { queuedAt } : {}),
      ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
      ...(approvalWaitMs === undefined ? {} : { approvalWaitMs }),
    };
    return { kind: 'ext', name: RUN_ATTEMPT_TIMING_EVENT, data: timing };
  }

  function observeAgent(event: AgentEvent | undefined, payload: Record<string, unknown> | undefined, at: number): void {
    switch (event?.kind) {
      case 'tool_use': tools.start(event, payload, at); break;
      case 'tool_result': tools.finish(event, payload, at); break;
      case 'text':
      case 'thinking':
        if (event.text.length > 0) firstTokenAt ??= at;
        break;
    }
  }

  function observe({ kind, raw, event }: { kind: string; raw: string; event: AgentEvent | undefined }): AgentEvent | undefined {
    // Skip subsequent token frames before parsing, and never project raw tool input or output.
    if (!timingFrame(kind, event, firstTokenAt)) return undefined;
    const frame = matchingFrame(raw, runId, kind);
    if (!frame) return undefined;
    const { ts } = frame;
    if (kind === 'start') startedAt ??= ts;
    if (startedAt === undefined || ts < startedAt) return undefined;
    if (kind === 'end') return summary(ts);
    if (kind === 'approval-wait') approvals.observe(timingRecord(frame.payload), ts);
    if (kind === 'agent') observeAgent(event, timingRecord(frame.payload), ts);
    return undefined;
  }
  return { observe };
}

function timingFrame(kind: string, event: AgentEvent | undefined, firstTokenAt: number | undefined): boolean {
  if (kind !== 'agent') return kind === 'start' || kind === 'end' || kind === 'approval-wait';
  switch (event?.kind) {
    case 'tool_use':
    case 'tool_result': return true;
    case 'text':
    case 'thinking': return firstTokenAt === undefined;
    default: return false;
  }
}
