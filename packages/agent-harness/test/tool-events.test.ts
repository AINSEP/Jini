import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToolPart } from '@opencode-ai/sdk/v2';
import { openCodeEvents } from '../src/adapters/opencode/events.js';

test('separate messages can reuse a provider call ID without dropping a tool or replaying results', () => {
  const events: Record<string, unknown>[] = [];
  const mapper = openCodeEvents({ prompt: 'Look up both entries', onEvent: event => events.push(event.payload) }, 'fixture-key');
  const sessionID = 'session';
  for (const name of ['first', 'second']) {
    // The local model fixture numbers tool calls from zero in each completion.
    const part: ToolPart = {
      type: 'tool', id: 'part-' + name, sessionID, messageID: 'message-' + name, callID: 'call_0', tool: 'lookup',
      state: { status: 'completed', input: { name }, title: name, output: name, metadata: {}, time: { start: 1, end: 2 } },
    };
    for (const time of [2, 3]) {
      mapper.map({ id: name + time, type: 'message.part.updated', properties: { sessionID, part, time } }, sessionID);
    }
  }
  assert.deepEqual(events.map(event => event.type), ['tool_use', 'tool_result', 'tool_use', 'tool_result']);
  assert.equal(events[0]?.id, 'call_0');
  assert.equal(typeof events[2]?.id, 'string');
  assert.notEqual(events[0]?.id, events[2]?.id);
  assert.deepEqual(events.map(event => event.toolUseId), [undefined, events[0]?.id, undefined, events[2]?.id]);
  assert.deepEqual(events.map(event => event.content), [undefined, 'first', undefined, 'second']);
});
