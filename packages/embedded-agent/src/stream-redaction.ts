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
  const type = event.type === 'text_end' ? 'text_delta' : event.type === 'thinking_end' ? 'thinking_delta' : 'toolcall_delta';
  return { type, delta, contentIndex: event.contentIndex, partial: event.partial };
}

/** Pi parses provider frames into deltas before they become tool arguments or telemetry. */
export async function* scrubProviderEvents(source: AsyncIterable<AssistantMessageEvent>, key: string) {
  const content = contentRedactors(key);
  for await (const event of source) {
    switch (event.type) {
      case 'text_delta':
      case 'thinking_delta':
      case 'toolcall_delta': {
        const delta = content.push(event.contentIndex, event.delta);
        if (delta) yield { ...event, delta };
        break;
      }
      case 'text_end':
      case 'thinking_end':
      case 'toolcall_end': {
        const remainder = content.flush(event.contentIndex);
        if (remainder) yield finalDelta(event, remainder);
        yield scrubValue(event, key);
        break;
      }
      case 'done':
      case 'error':
        yield scrubValue(event, key);
        break;
      default:
        yield event;
    }
  }
}
