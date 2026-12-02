import { mergeRunEvents } from '../../core/durable-projection.js';
import type { ChatMessage } from '../../core/messages.js';
import type { RunStreamState } from './useRunStream.js';

/** Pure checkpoint projection shared by live starts and reattachment. */
export function applyRunCheckpoint({ previous, message }: {
  previous: RunStreamState; message: ChatMessage;
}, _options = {}): RunStreamState {
  const statuses = { queued: 'streaming', running: 'streaming', succeeded: 'done', failed: 'error', canceled: 'canceled' } as const;
  return { ...previous, runId: message.runId ?? previous.runId,
    status: message.runStatus ? statuses[message.runStatus] : previous.status,
    events: mergeRunEvents({ saved: previous.events, incoming: message.events ?? [] }, {}),
  };
}
