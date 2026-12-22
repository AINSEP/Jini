/**
 * @module useExtEventGroups
 *
 * Groups a message's `kind: 'ext'` events by `name`. Groups are ordered by each name's first
 * occurrence; within a group, events keep arrival order regardless of what's interleaved between
 * them in the raw stream — `a2ui`, `a2ui`, `foo`, `a2ui` yields `[{name:'a2ui', events:[e1,e2,e3]},
 * {name:'foo', events:[e2]}]` (indices illustrative), since `ExtEventRenderer` needs the full
 * ordered sequence for a name, not just a contiguous run of it. Pure over `AgentEvent[]` — zero
 * I/O, no React state. A slow-run notice the agent has since answered with new output is left out.
 */
import { useMemo } from 'react';
import { currentSlowRunNotice, isSlowRunNotice } from '../../core/index.js';
import type { ExtEventCall } from '../ext-event-renderer-registry.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

export interface ExtEventGroup {
  name: string;
  /**
   * The render slot this group fills — `name`, or `name:key` for a renderer registered with a slot
   * key (see `ext-event-renderer-registry.ts`'s `ExtEventSlotKey`). One group per slot.
   */
  slot: string;
  events: unknown[];
  /** The tool call open when this group's first event arrived — see `ExtEventCall`. */
  call?: ExtEventCall & { readonly id: string };
}

type CallInfo = { name: string; input: unknown };
type ToolResult = { content: string; isError: boolean };

function attachCalls({ bySlot, results }: { bySlot: Map<string, ExtEventGroup>; results: Map<string, ToolResult> }): ExtEventGroup[] {
  const order = [...bySlot.values()];
  for (const group of order) {
    if (!group.call) continue;
    const result = results.get(group.call.id);
    if (result !== undefined) group.call = { ...group.call, result };
  }
  return order;
}

function collectExtEvent({ bySlot, openCalls, event, slotOf }: {
  bySlot: Map<string, ExtEventGroup>;
  openCalls: Map<string, CallInfo>;
  event: Extract<AgentEvent, { kind: 'ext' }>;
  slotOf: (name: string, data: unknown) => string;
}): void {
  const slot = slotOf(event.name, event.data);
  let group = bySlot.get(slot);
  if (!group) {
    group = { name: event.name, slot, events: [] };
    bySlot.set(slot, group);
    const owner = [...openCalls].at(-1);
    if (owner !== undefined) group.call = { id: owner[0], ...owner[1] };
  }
  group.events.push(event.data);
}

/**
 * @param slotOf - Which render slot an event belongs to. Defaults to its `name`, the one-slot-per-name
 *   grouping this hook always had; `MessageRow` passes the registry's `extEventSlot`.
 */
export function useExtEventGroups({ events }: { events: AgentEvent[] | undefined }, { slotOf = (name) => name }: { slotOf?: ((name: string, data: unknown) => string) | undefined } = {}
): ExtEventGroup[] {
  return useMemo(() => {
    // Maps preserve each slot's first occurrence and the newest still-open owning call.
    const bySlot = new Map<string, ExtEventGroup>();
    const openCalls = new Map<string, CallInfo>();
    const results = new Map<string, ToolResult>();
    const showSlowRun = currentSlowRunNotice({ events }) !== undefined;
    for (const ev of events ?? []) {
      if (!showSlowRun && isSlowRunNotice({ event: ev })) continue;
      if (ev.kind === 'tool_use') {
        openCalls.set(ev.id, { name: ev.name, input: ev.input });
      } else if (ev.kind === 'tool_result') {
        openCalls.delete(ev.toolUseId);
        results.set(ev.toolUseId, { content: ev.content, isError: ev.isError });
      } else if (ev.kind === 'ext') {
        collectExtEvent({ bySlot, openCalls, event: ev, slotOf });
      }
    }
    return attachCalls({ bySlot, results });
  }, [events, slotOf]);
}
