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

test('OpenCode retries retain only the active session and redact the provider message', () => {
  const events: Record<string, unknown>[] = [];
  const mapper = openCodeEvents({ prompt: 'Continue', onEvent: event => events.push(event.payload) }, 'fixture-key');
  for (const sessionID of ['other', 'active']) {
    const status = { type: 'retry' as const, message: 'Busy fixture-key', attempt: 2, next: 100 };
    mapper.map({ id: sessionID, type: 'session.status', properties: { sessionID, status } }, 'active');
  }
  assert.equal(events.length, 1);
  assert.equal(events[0]?.sessionId, 'active');
  assert.match(String(events[0]?.detail), /Busy/);
  assert.doesNotMatch(JSON.stringify(events), /fixture-key/);
  assert.equal(mapper.failed(), false);
});

test('a disconnected OpenCode turn carries the last safe provider reason', async () => {
  const { runOpenCodeTurn } = await import('../src/adapters/opencode/turn.js');
  const events: Record<string, unknown>[] = [];
  const status = { type: 'retry', message: 'Model busy fixture-key', attempt: 1, next: 100 };
  const stream = [{ id: 'retry', type: 'session.status', properties: { sessionID: 'active', status } }];
  const aborted: string[] = [];
  const input = {
    client: {
      session: {
        create: async () => ({ data: { id: 'active' } }),
        abort: async ({ sessionID }: { sessionID: string }) => { aborted.push(sessionID); return {}; },
        delete: async () => ({}),
      },
      event: { subscribe: async () => ({ stream }) },
    },
    slot: {}, cwd: '.', options: { apiKey: 'fixture-key' },
    turn: { prompt: 'Continue', onEvent: ({ payload }: { payload: Record<string, unknown> }) => events.push(payload) },
  };
  const result = await runOpenCodeTurn(input as unknown as Parameters<typeof runOpenCodeTurn>[0]);
  assert.equal(result.reason, 'error');
  assert.deepEqual(aborted, ['active']);
  assert.equal(events.at(-1)?.code, 'STREAM_DISCONNECTED');
  assert.equal(events.at(-1)?.sessionId, 'active');
  assert.match(String(events.at(-1)?.message), /Model busy/);
  assert.doesNotMatch(JSON.stringify(events), /fixture-key/);
});
