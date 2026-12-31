import { expect, it } from 'vitest';
import { createJsonEventStreamHandler } from '../json-event-stream.js';

it('links each failed child to its own bounded native event without copying successful output', () => {
  const events: Record<string, unknown>[] = [];
  const stream = createJsonEventStreamHandler({ kind: 'codex', onEvent: event => events.push(event) });
  const item = { type: 'collab_tool_call', id: 'wait', receiver_thread_ids: ['one', 'two', 'three'],
    agents_states: {
      one: { status: 'errored', message: 'first failure' },
      two: { status: 'errored', message: 'second credential=private-value ' + 'x'.repeat(700) },
      three: { status: 'completed', message: 'private output' },
    } };
  stream.feed({ chunk: JSON.stringify({ type: 'item.completed', item }) + '\n' });
  stream.flush();
  const result = events.find(event => event.type === 'tool_result');
  expect(result).toMatchObject({ errorMessage: 'first failure', childThreads: [
    { threadId: 'one', nativeEventType: 'item.completed', nativeEventText: 'first failure' },
    { threadId: 'two', nativeEventType: 'item.completed', nativeEventText: expect.stringContaining('second') },
    { threadId: 'three', status: 'completed' },
  ] });
  const children = result?.childThreads as { nativeEventText?: string }[];
  expect(children[1]?.nativeEventText?.length).toBeLessThanOrEqual(512);
  expect(JSON.stringify(events)).not.toContain('private');
});
