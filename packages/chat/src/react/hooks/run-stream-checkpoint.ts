import { mergeRunEvents } from '../../core/durable-projection.js';
import type { ChatMessage } from '../../core/messages.js';
import type { RunStreamState } from './useRunStream.js';

/** Pure checkpoint projection shared by live starts and reattachment. */
export function applyRunCheckpoint({ previous, message }: {
  previous: RunStreamState; message: ChatMessage;
}, _options = {}): RunStreamState {
  const statuses = { queued: 'streaming', running: 'streaming', succeeded: 'done', failed: 'error', canceled: 'canceled' } as const;
  const recovered = message.runStatus === 'running' || message.runStatus === 'queued' || message.runStatus === 'succeeded';
  const events = recovered && previous.error
    ? previous.events.filter(event => !isLocalFailureNotice({ event, error: previous.error }))
    : previous.events;
  return { ...previous, runId: message.runId ?? previous.runId,
    status: message.runStatus ? statuses[message.runStatus] : previous.status,
    error: recovered ? null : previous.error,
    events: mergeRunEvents({ saved: events, incoming: message.events ?? [] }, {}),
  };
}

function isLocalFailureNotice({ event, error }: { event: RunStreamState['events'][number]; error: Error | null }): boolean {
  return event.kind === 'status' && event.code === 'run_terminal' && event.label === error?.message;
}
