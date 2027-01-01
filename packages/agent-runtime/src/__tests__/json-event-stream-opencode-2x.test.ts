/**
 * OpenCode 2.x `run --format json` frames. Shapes are copied from the writer in upstream's published
 * source (`packages/cli/src/run/noninteractive.ts`, tag v2.6.7); values are made up. They have not
 * been checked against a real 2.x run.
 */
import { describe, expect, it } from 'vitest';
import { createJsonEventStreamHandler } from '../json-event-stream.js';

function feed(lines: unknown[]) {
  const events: Record<string, unknown>[] = [];
  const handler = createJsonEventStreamHandler({ kind: 'opencode', onEvent: (event) => events.push(event) });
  for (const line of lines) handler.feed({ chunk: `${JSON.stringify(line)}\n` });
  handler.flush();
  return events;
}

const envelope = { timestamp: 1, sessionID: 'ses_2x' };
const partBase = { sessionID: 'ses_2x', messageID: 'msg_a' };
const time = { start: 1, end: 2 };

// 2.x prints one `tool_use` frame per call, once it has completed or failed: there is no `callID`.
const completed = (id: string, tool: string, output: string) => ({
  type: 'tool_use',
  ...envelope,
  part: {
    partID: `prt_${id}`, ...partBase, type: 'tool', id, tool,
    state: { status: 'completed', input: { command: 'ls' }, output, title: tool, metadata: {}, time },
  },
});
const failed = {
  type: 'tool_use',
  ...envelope,
  part: {
    partID: 'prt_b', ...partBase, type: 'tool', id: 'call_b', tool: 'shell',
    state: { status: 'error', input: { command: 'nope' }, error: 'raw-detail', metadata: {}, time },
  },
};

describe('createJsonEventStreamHandler (opencode 2.x)', () => {
  it('pairs the start with its result or error on the call id, not the part id', () => {
    expect(feed([completed('call_a', 'shell', 'a.txt'), failed, failed])).toEqual([
      { type: 'tool_use', id: 'call_a', name: 'shell', input: { command: 'ls' } },
      { type: 'tool_result', toolUseId: 'call_a', content: 'a.txt', isError: false },
      { type: 'tool_use', id: 'call_b', name: 'shell', input: { command: 'nope' } },
      { type: 'tool_result', toolUseId: 'call_b', content: 'OpenCode reported that this tool call failed.', isError: true },
    ]);
  });

  it('reads a delegated-result marker from blocks joined by one newline', () => {
    const marker = JSON.stringify({ jiniDelegatedResult: { version: 1, toolUseId: 'delegated-1' } });
    const [start] = feed([completed('call_c', 'jini_execute_tool', `${marker}\n{"ok":true}`)]);
    expect(start).toMatchObject({
      id: 'call_c',
      delegatedToolUseId: 'delegated-1',
      delegatedResultContent: [{ type: 'text', text: '{"ok":true}' }],
    });
  });

  it('reports retries and background waits without forwarding raw upstream details', () => {
    expect(feed([
      { type: 'retry', ...envelope, attempt: 2, nextRetryAt: 10, error: { message: 'provider detail' } },
      { type: 'background_wait', ...envelope, jobs: [{ id: 'job', kind: 'codemode', title: 'private title' }] },
      { type: 'retry', ...envelope, attempt: 'unknown' },
      { type: 'background_wait', ...envelope },
    ])).toEqual([
      { type: 'status', label: 'Retrying', sessionId: 'ses_2x', detail: 'Attempt 2 — provider detail' },
      { type: 'status', label: 'Waiting for background work', detail: '1 pending' },
      { type: 'status', label: 'Retrying', sessionId: 'ses_2x', detail: 'provider detail' },
      { type: 'status', label: 'Waiting for background work' },
    ]);
  });

  it('keeps reading the step, text and error frames', () => {
    const events = feed([
      { type: 'step_start', ...envelope, part: { id: 'prt_s', ...partBase, type: 'step-start', snapshot: 'abc' } },
      { type: 'text', ...envelope, part: { id: 'prt_t', ...partBase, type: 'text', text: 'hello', time } },
      {
        type: 'step_finish', ...envelope,
        part: {
          id: 'prt_f', ...partBase, type: 'step-finish', reason: 'stop', snapshot: 'abc', cost: 0.5,
          tokens: { input: 10, output: 4, reasoning: 1, cache: { read: 3, write: 2 } },
        },
      },
      { type: 'error', ...envelope, error: { type: 'unknown', message: 'model unavailable' } },
    ]);
    expect(events).toMatchObject([
      { type: 'status', label: 'running', sessionId: 'ses_2x' },
      { type: 'text_delta', delta: 'hello' },
      {
        type: 'usage', costUsd: 0.5,
        usage: { input_tokens: 10, output_tokens: 4, thought_tokens: 1, cached_read_tokens: 3, cached_write_tokens: 2 },
      },
      { type: 'error', message: 'model unavailable' },
    ]);
  });
});

it('keeps the retry session and redacted provider reason across a stream disconnect', () => {
  const events = feed([
    { type: 'retry', ...envelope, attempt: 1, error: { data: { message: 'provider overloaded Authorization: Bearer abcdefghijklmnopqrstuvwxyz' } } },
    { type: 'retry', attempt: 2 },
    { type: 'error', error: { name: 'APIError', data: { message: 'stream disconnected before completion' } } },
  ]);
  expect.soft(events[0]).toMatchObject({ sessionId: envelope.sessionID });
  expect.soft(events[1]).toMatchObject({ sessionId: envelope.sessionID, detail: expect.stringContaining('provider overloaded') });
  expect.soft(events[2]).toMatchObject({ type: 'error', code: 'STREAM_DISCONNECTED', message: expect.stringContaining('provider overloaded') });
  expect(JSON.stringify(events)).not.toContain('abcdefghijklmnopqrstuvwxyz');
});
