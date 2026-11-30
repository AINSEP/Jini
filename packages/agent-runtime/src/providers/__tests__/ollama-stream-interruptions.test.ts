import { describe, expect, it } from 'vitest';
import type { PinnedFetch } from '../connection-guard.js';
import { runOllamaToolTurn, type OllamaToolCall, type OllamaTurnEvent } from '../ollama-chat.js';

interface ResponsePlan {
  readonly chunks: readonly (string | Uint8Array)[];
  readonly failure?: { readonly value: unknown };
}

const apiKey = 'fixture-private-key';
const pendingCall = { id: 'call-1', function: { name: 'lookup', arguments: { city: 'Paris' } } };
const textAndCall = JSON.stringify({ message: { content: 'Checking Paris', tool_calls: [pendingCall] } }) + '\n';
const done = JSON.stringify({ done: true }) + '\n';
const incompleteMessage = 'Ollama response stream ended before done: true';
const streamFailureMessage = 'Ollama response stream failed: socket closed for [REDACTED:exact_secret]';
const initialEvents: OllamaTurnEvent[] = [
  { type: 'status', label: 'requesting' },
  { type: 'text_delta', delta: 'Checking Paris' },
];

/** Inject I/O only; keep native decoding, DNS policy, lifecycle and continuations real. */
function createTransport({ responses }: { responses: readonly ResponsePlan[] }) {
  const state = { requests: [] as string[], signals: [] as (AbortSignal | undefined)[],
    chunksRead: 0, streamsClosed: 0, failuresRead: 0 };
  const fetchImpl: PinnedFetch = async ({ init }) => {
    const plan = responses[state.requests.length] ?? { chunks: [] };
    state.requests.push(init.body);
    state.signals.push(init.signal);
    return { ok: true, status: 200, text: async () => '', body: {
      async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
        try {
          for (const chunk of plan.chunks) {
            state.chunksRead += 1;
            yield typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
          }
          if (plan.failure) {
            state.failuresRead += 1;
            throw plan.failure.value;
          }
        } finally { state.streamsClosed += 1; }
      },
    } };
  };
  return { fetchImpl, state };
}

function createTurn({ responses, withExecutor = true, maxToolTurns = 2, onEvent, signal }: {
  responses: readonly ResponsePlan[]; withExecutor?: boolean; maxToolTurns?: number;
  onEvent?: (event: OllamaTurnEvent) => void; signal?: AbortSignal;
}) {
  const { fetchImpl, state } = createTransport({ responses });
  const events: OllamaTurnEvent[] = [];
  const executed: OllamaToolCall[] = [];
  const executeTool = async (call: OllamaToolCall) => {
    executed.push(call);
    return { content: 'Paris weather' };
  };
  const run = () => runOllamaToolTurn({
    apiKey, model: 'fixture-model', messages: [{ role: 'user', content: 'Weather?' }],
    onEvent: event => { events.push(event); onEvent?.(event); },
  }, { fetchImpl, dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }], maxToolTurns,
    ...(withExecutor ? { executeTool } : {}), ...(signal ? { signal } : {}),
  });
  return { run, events, executed, state };
}

describe('Ollama interrupted native streams', () => {
  it.each([
    { withExecutor: false, maxToolTurns: 0 },
    { withExecutor: true, maxToolTurns: 0 },
    { withExecutor: true, maxToolTurns: 2 },
  ])('requires done before releasing pending calls, ahead of loop policy %j', async options => {
    const turn = createTurn({ ...options, responses: [{ chunks: [textAndCall] }] });
    expect(await turn.run()).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([...initialEvents,
      { type: 'error', message: incompleteMessage }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.chunksRead).toBe(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it.each([
    { chunks: [], text: '' }, { chunks: ['\nnot-json\n'], text: '' },
    { chunks: ['{"done":'], text: '' }, { chunks: ['{"done":false}\n'], text: '' },
    { chunks: ['{"done":"true"}\n'], text: '' }, { chunks: ['null\n[]\n'], text: '' },
    { chunks: ['{"message":{"content":"Partial answer"}}'], text: 'Partial answer' },
  ])('reports EOF without native completion for chunks %j', async ({ chunks, text }) => {
    const turn = createTurn({ responses: [{ chunks }] });
    const result = await turn.run();
    const textEvents: OllamaTurnEvent[] = text ? [{ type: 'text_delta', delta: text }] : [];
    expect(turn.events).toEqual([{ type: 'status', label: 'requesting' }, ...textEvents,
      { type: 'error', message: incompleteMessage }, { type: 'end', reason: 'error' },
    ]);
    expect(result).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });
});

describe('Ollama body read and continuation failures', () => {
  it.each([
    { chunks: [], failure: { value: new Error(`socket closed for ${apiKey}`) } },
    { chunks: [textAndCall], failure: { value: new Error(`socket closed for ${apiKey}`) } },
    { chunks: [textAndCall], failure: { value: `socket closed for ${apiKey}` } },
  ])('reports a redacted body read failure and closes the stream %j', async plan => {
    const turn = createTurn({ responses: [plan] });
    expect(await turn.run()).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([
      ...(plan.chunks.length > 0 ? initialEvents : [{ type: 'status', label: 'requesting' }]),
      { type: 'error', message: streamFailureMessage }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.failuresRead).toBe(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it.each([
    { plan: { chunks: [textAndCall] }, message: incompleteMessage },
    { plan: { chunks: [textAndCall], failure: { value: new Error(`socket closed for ${apiKey}`) } },
      message: streamFailureMessage },
  ])('retains completed results without retrying an interrupted continuation %j', async ({ plan, message }) => {
    const turn = createTurn({ responses: [{ chunks: [textAndCall, done] }, plan] });
    expect(await turn.run()).toEqual({ finishReason: 'error', toolTurns: 1 });
    expect(turn.events).toEqual([...initialEvents,
      { type: 'tool_use', id: 'call-1', name: 'lookup', input: { city: 'Paris' } },
      { type: 'tool_result', toolUseId: 'call-1', content: 'Paris weather', isError: false },
      ...initialEvents, { type: 'error', message }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([{ id: 'call-1', name: 'lookup', input: { city: 'Paris' } }]);
    expect(turn.state.requests).toHaveLength(2);
    expect(JSON.parse(turn.state.requests[1]!).messages).toEqual([
      { role: 'user', content: 'Weather?' },
      { role: 'assistant', content: 'Checking Paris', tool_calls: [{ function: pendingCall.function }] },
      { role: 'tool', content: 'Paris weather', tool_name: 'lookup' },
    ]);
    expect(turn.state.streamsClosed).toBe(2);
  });
});

describe('Ollama empty read errors and transport cancellation', () => {
  it.each([new Error('   '), ''])('explains a body read rejection without details %j', async value => {
    const turn = createTurn({ responses: [{ chunks: [], failure: { value } }] });
    expect(await turn.run()).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'error', message: 'Ollama response stream failed: upstream supplied no error details' },
      { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.failuresRead).toBe(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('reports an abort thrown by the transport while reading, without dispatching pending calls', async () => {
    const controller = new AbortController();
    const turn = createTurn({ signal: controller.signal,
      responses: [{ chunks: [textAndCall], failure: { value: new DOMException('read cancelled', 'AbortError') } }],
      onEvent: event => { if (event.type === 'text_delta') controller.abort(); },
    });
    expect(await turn.run()).toEqual({ finishReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([...initialEvents,
      { type: 'error', message: 'Ollama response stream failed: read cancelled' }, { type: 'end', reason: 'error' },
    ]);
    expect(controller.signal.aborted).toBe(true);
    expect(turn.state.signals).toEqual([controller.signal]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });
});

describe('Ollama completion and host failure boundaries', () => {
  it.each([
    { chunks: ['{"done":true}\n'] },
    { chunks: ['{"done":true}'] },
    { chunks: ['{"done":', 'true}\n'] },
  ])('accepts native completion across framing boundaries %j', async plan => {
    const turn = createTurn({ responses: [plan] });
    expect(await turn.run()).toEqual({ finishReason: 'stop', toolTurns: 0 });
    expect(turn.events).toEqual([
      { type: 'status', label: 'requesting' }, { type: 'end', reason: 'stop' },
    ]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('closes immediately on done without reading trailing content or transport failures', async () => {
    const turn = createTurn({ responses: [{ chunks: [done, textAndCall],
      failure: { value: new Error('must not read') } }] });
    expect(await turn.run()).toEqual({ finishReason: 'stop', toolTurns: 0 });
    expect(turn.events).toEqual([
      { type: 'status', label: 'requesting' }, { type: 'end', reason: 'stop' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.chunksRead).toBe(1);
    expect(turn.state.failuresRead).toBe(0);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('propagates a host event callback exception without misreporting a transport failure', async () => {
    const hostError = new Error('host event sink unavailable');
    const turn = createTurn({ responses: [{ chunks: [textAndCall, done] }],
      onEvent: event => { if (event.type === 'text_delta') throw hostError; },
    });
    await expect(turn.run()).rejects.toBe(hostError);
    expect(turn.events).toEqual(initialEvents);
    expect(turn.executed).toEqual([]);
    expect(turn.state.chunksRead).toBe(1);
    expect(turn.state.streamsClosed).toBe(1);
  });
});
