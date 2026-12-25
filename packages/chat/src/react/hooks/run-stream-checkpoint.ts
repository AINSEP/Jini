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
    ? previous.events.filter(event => !localFailures.has(event))
    : previous.events;
  return { ...previous, runId: message.runId ?? previous.runId,
    status: message.runStatus ? statuses[message.runStatus] : previous.status,
    error: recovered ? null : previous.error,
    events: mergeRunEvents({ saved: events, incoming: message.events ?? [] }, {}),
  };
}

type StreamEvent = RunStreamState['events'][number];
const localFailures = new WeakSet<StreamEvent>();

/** Only notices created by this stream can be removed on recovery. */
export function localFailureNotice(error: Error): StreamEvent {
  const event: StreamEvent = { kind: 'status', code: 'run_terminal', label: error.message };
  localFailures.add(event);
  return event;
}
