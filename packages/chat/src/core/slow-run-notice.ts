/**
 * @module slow-run-notice
 *
 * The daemon's `slow_running` run event: a run went quiet for a while but is still going. It is a
 * status about right now, not part of the reply, so it never splits text and lasts only until the
 * agent produces something new.
 */
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/** The ext event name the daemon's `slow_running` run event arrives under. */
export const SLOW_RUN_EVENT_NAME = 'slow_running';

type SlowRunNoticeEvent = Extract<AgentEvent, { kind: 'ext' }>;

/** Whether this event is the daemon's slow-run notice. O(1). */
export function isSlowRunNotice({ event }: { event: AgentEvent }, _options = {}): boolean {
  return event.kind === 'ext' && event.name === SLOW_RUN_EVENT_NAME;
}

/** Output shows the run moved on; heartbeats, usage and a message the person sent do not. */
function isAgentOutput(event: AgentEvent): boolean {
  if (event.kind === 'text' || event.kind === 'thinking') return event.text.length > 0;
  if (event.kind === 'ext') return !isSlowRunNotice({ event }) && event.name !== 'user_message';
  return event.kind === 'tool_use' || event.kind === 'tool_result';
}

/** The slow-run notice that is still true: the newest one, unless output arrived after it.
 * @complexity O(events after the newest notice or output). */
export function currentSlowRunNotice({ events }: { events: readonly AgentEvent[] | undefined }, _options = {}): SlowRunNoticeEvent | undefined {
  for (let index = (events?.length ?? 0) - 1; index >= 0; index -= 1) {
    const event = events![index]!;
    if (event.kind === 'ext' && isSlowRunNotice({ event })) return event;
    if (isAgentOutput(event)) return undefined;
  }
  return undefined;
}
