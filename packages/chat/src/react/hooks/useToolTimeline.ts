/**
 * @module useToolTimeline
 *
 * Per-tool lifecycle rows for a message's events: pairs each `tool_use` with
 * its `tool_result` (deduped by id via `@jini-ai/chat/core`'s
 * `dedupeToolUsesById`, delegated wrapper calls folded onto their canonical
 * rows via `foldDelegatedWrapperCalls`), derives a four-state status via
 * `deriveToolStatus` for each tool. Pure over
 * `AgentEvent[]` — zero I/O. Per
 * `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §4.
 */
import { useMemo } from 'react';
import { isDiscoveryCall } from '../../core/run-activity.js';
import type { ToolStatus } from '../../core/index.js';
import { dedupeToolUsesById, deriveToolStatus, foldDelegatedWrapperCalls } from '../../core/index.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

type ToolUseEvent = Extract<AgentEvent, { kind: 'tool_use' }>;
type ToolResultEvent = Extract<AgentEvent, { kind: 'tool_result' }>;

export interface ToolTimelineRow {
  id: string;
  name: string;
  use: ToolUseEvent;
  result: ToolResultEvent | undefined;
  status: ToolStatus;
}

export interface UseToolTimelineOptions {
  /** Whether the owning run is still emitting events. */
  runStreaming?: boolean;
  /** Whether the (already-terminal) owning run reached a successful status. Ignored while `runStreaming` is true. */
  runSucceeded?: boolean;
}

export interface UseToolTimelineResult {
  rows: ToolTimelineRow[];
}

export function useToolTimeline({ events }: { events: AgentEvent[] | undefined }, options: UseToolTimelineOptions = {}): UseToolTimelineResult {
  const { runStreaming = false, runSucceeded = false } = options;

  // A delegated call's wrapper row and the daemon's canonical row have different ids, so dedupe
  // alone leaves both; the fold keeps the canonical one (see `foldDelegatedWrapperCalls`).
  const deduped = useMemo(() => foldDelegatedWrapperCalls({ events: dedupeToolUsesById({ events: events }) }), [events]);

  const rows = useMemo<ToolTimelineRow[]>(() => {
    const out: ToolTimelineRow[] = [];
    for (const ev of deduped) {
      // Discovery is represented by the activity line without a separate tool row.
      if (ev.kind !== 'tool_use' || isDiscoveryCall(ev)) continue;
      // The final result, as the reply's end line counts it.
      const result = deduped.findLast((r): r is ToolResultEvent => r.kind === 'tool_result' && r.toolUseId === ev.id);
      const status = deriveToolStatus({ result: result, runStreaming: runStreaming }, { runSucceeded: runSucceeded });
      out.push({
        id: ev.id,
        name: ev.name,
        use: ev,
        result,
        status,
      });
    }
    return out;
  }, [deduped, runStreaming, runSucceeded]);

  return { rows };
}
