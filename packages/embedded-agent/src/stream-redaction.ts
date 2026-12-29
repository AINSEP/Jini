import type { AssistantMessageEvent } from '@earendil-works/pi-ai';
import { createStreamingRedactor, redactValue, type StreamingRedactor } from '@jini-ai/core/redaction';

export function scrubValue<T>(value: T, key: string): T {
  return redactValue({ value }, { policy: 'exact-only', exactSecrets: [key] }) as T;
}

function contentRedactors(key: string) {
  const active = new Map<number, StreamingRedactor>();
  return {
    push(index: number, delta: string) {
      let stream = active.get(index);
      if (!stream) {
        stream = createStreamingRedactor({ policy: 'exact-only', exactSecrets: [key], maxHold: key.length + 2 });
        active.set(index, stream);
      }
      return stream.push(delta);
    },
    flush(index: number) {
      const stream = active.get(index);
      active.delete(index);
      return stream?.flush() ?? '';
    },
  };
}

type ContentEnd = Extract<AssistantMessageEvent, { type: 'text_end' | 'thinking_end' | 'toolcall_end' }>;

function finalDelta(event: ContentEnd, delta: string): AssistantMessageEvent {
  const type = ({ text_end: 'text_delta', thinking_end: 'thinking_delta', toolcall_end: 'toolcall_delta' } as const)[event.type];
  return { type, delta, contentIndex: event.contentIndex, partial: event.partial };
}

type ContentDelta = Extract<AssistantMessageEvent, { type: 'text_delta' | 'thinking_delta' | 'toolcall_delta' }>;

function isDelta(event: AssistantMessageEvent): event is ContentDelta {
  return event.type === 'text_delta' || event.type === 'thinking_delta' || event.type === 'toolcall_delta';
}

function isContentEnd(event: AssistantMessageEvent): event is ContentEnd {
  return event.type === 'text_end' || event.type === 'thinking_end' || event.type === 'toolcall_end';
}

function terminalEvent(event: AssistantMessageEvent, key: string) {
  return event.type === 'done' || event.type === 'error' ? scrubValue(event, key) : event;
}

function* scrubContentEnd(event: ContentEnd, remainder: string, key: string) {
  if (remainder) yield finalDelta(event, remainder);
  yield scrubValue(event, key);
}

/** Pi parses provider frames into deltas before they become tool arguments or telemetry. */
export async function* scrubProviderEvents(source: AsyncIterable<AssistantMessageEvent>, key: string) {
  const content = contentRedactors(key);
  for await (const event of source) {
    if (isDelta(event)) {
      const delta = content.push(event.contentIndex, event.delta);
      if (delta) yield { ...event, delta };
    } else if (isContentEnd(event)) {
      yield* scrubContentEnd(event, content.flush(event.contentIndex), key);
    } else {
      yield terminalEvent(event, key);
    }
  }
}
