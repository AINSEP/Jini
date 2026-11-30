import { describe, expect, it } from 'vitest';
import type { PinnedFetch } from '../connection-guard.js';
import { runOllamaToolTurn, type OllamaToolCall, type OllamaTurnEvent } from '../ollama-chat.js';

type Chunk = string | Uint8Array;
const apiKey = 'fixture-private-key';
const done = JSON.stringify({ done: true }) + '\n';
const pendingCall = { id: 'call-1', function: { name: 'lookup', arguments: { city: 'Paris' } } };

function line({ frame }: { frame: Record<string, unknown> }): string {
  return JSON.stringify(frame) + '\n';
}

/** Inject the transport only: DNS policy, NDJSON decoding and the provider loop stay real. */
function createTransport({ responses }: { responses: readonly (readonly Chunk[])[] }) {
  const state = { requests: [] as string[], chunksRead: 0, streamsClosed: 0 };
  const fetchImpl: PinnedFetch = async ({ init }) => {
    const chunks = responses[state.requests.length] ?? [];
    state.requests.push(init.body);
    return { ok: true, status: 200, text: async () => '', body: {
      async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
        try {
          for (const chunk of chunks) {
            state.chunksRead += 1;
            yield typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
          }
        } finally { state.streamsClosed += 1; }
      },
    } };
  };
  return { fetchImpl, state };
}

async function runStream({ responses, withExecutor = true, maxToolTurns = 2 }: {
  responses: readonly (readonly Chunk[])[]; withExecutor?: boolean; maxToolTurns?: number;
}) {
  const { fetchImpl, state } = createTransport({ responses });
  const events: OllamaTurnEvent[] = [];
  const executed: OllamaToolCall[] = [];
  const executeTool = async (call: OllamaToolCall) => {
    executed.push(call);
    return { content: 'Paris weather' };
  };
  const result = await runOllamaToolTurn({
    apiKey, model: 'fixture-model', messages: [{ role: 'user', content: 'Weather?' }],
    onEvent: event => events.push(event),
  }, {
    fetchImpl, dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }], maxToolTurns,
    ...(withExecutor ? { executeTool } : {}),
  });
  return { events, executed, result, state };
}

describe('Ollama native NDJSON stream errors', () => {
  it.each([
    { withExecutor: false, maxToolTurns: 0 },
    { withExecutor: true, maxToolTurns: 0 },
    { withExecutor: true, maxToolTurns: 2 },
  ])('ends an HTTP 200 error stream once, ahead of loop policy %j', async options => {
    const { events, executed, result, state } = await runStream({ ...options, responses: [[
      line({ frame: { error: `runner rejected ${apiKey}` } }), done,
    ]] });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'error', message: 'runner rejected [REDACTED:exact_secret]' },
      { type: 'end', reason: 'error' },
    ]);
    expect(result).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(executed).toEqual([]);
    expect(state.requests).toHaveLength(1);
    expect(state.chunksRead).toBe(1);
    expect(state.streamsClosed).toBe(1);
  });

  it('keeps earlier text but never dispatches calls from a request that later fails', async () => {
    const { events, executed, result, state } = await runStream({ responses: [[
      line({ frame: { message: { content: 'Checking Paris', tool_calls: [pendingCall] } } }),
      line({ frame: { error: 'runner ran out of memory' } }),
      line({ frame: { message: { content: 'must not appear' }, done: true } }),
    ]] });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'text_delta', delta: 'Checking Paris' },
      { type: 'error', message: 'runner ran out of memory' },
      { type: 'end', reason: 'error' },
    ]);
    expect(executed).toEqual([]);
    expect(result).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(state.requests).toHaveLength(1);
    expect(state.chunksRead).toBe(2);
    expect(state.streamsClosed).toBe(1);
  });

  it('gives an error priority over content, tool calls and done in the same frame', async () => {
    const { events, executed, result } = await runStream({ responses: [[line({ frame: {
      error: 'runner unavailable', message: { content: 'must not appear', tool_calls: [pendingCall] }, done: true,
    } })]] });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'error', message: 'runner unavailable' },
      { type: 'end', reason: 'error' },
    ]);
    expect(executed).toEqual([]);
    expect(result).toEqual({ finishReason: 'error', toolTurns: 0 });
  });

  it('decodes and redacts an unterminated error line split across UTF-8 byte boundaries', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ error: `échec ${apiKey}` }));
    const { events, result, state } = await runStream({ responses: [[
      ...Array.from(bytes, byte => Uint8Array.of(byte)),
    ]] });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'error', message: 'échec [REDACTED:exact_secret]' },
      { type: 'end', reason: 'error' },
    ]);
    expect(result).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(state.requests).toHaveLength(1);
    expect(state.streamsClosed).toBe(1);
  });

  it('preserves completed tool results when the continuation request fails', async () => {
    const { events, executed, result, state } = await runStream({ responses: [
      [line({ frame: { message: { tool_calls: [pendingCall] }, done: true } })],
      [line({ frame: { error: 'runner stopped on continuation' } }), done],
    ] });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'tool_use', id: 'call-1', name: 'lookup', input: { city: 'Paris' } },
      { type: 'tool_result', toolUseId: 'call-1', content: 'Paris weather', isError: false },
      { type: 'status', label: 'requesting' },
      { type: 'error', message: 'runner stopped on continuation' },
      { type: 'end', reason: 'error' },
    ]);
    expect(executed).toEqual([{ id: 'call-1', name: 'lookup', input: { city: 'Paris' } }]);
    expect(result).toEqual({ finishReason: 'error', toolTurns: 1 });
    expect(state.requests).toHaveLength(2);
    expect(JSON.parse(state.requests[1]!).messages).toEqual([
      { role: 'user', content: 'Weather?' },
      { role: 'assistant', content: null, tool_calls: [{ function: pendingCall.function }] },
      { role: 'tool', content: 'Paris weather', tool_name: 'lookup' },
    ]);
    expect(state.chunksRead).toBe(2);
    expect(state.streamsClosed).toBe(2);
  });

  it.each(['', '   '])('reports a blank error field as an Ollama stream failure (%j)', async error => {
    const { events, result } = await runStream({ responses: [[line({ frame: { error } })]] });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'error', message: 'Ollama reported an error while streaming the response without error details' },
      { type: 'end', reason: 'error' },
    ]);
    expect(result).toEqual({ finishReason: 'error', toolTurns: 0 });
  });
});
