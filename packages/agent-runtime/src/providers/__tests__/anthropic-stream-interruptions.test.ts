import { describe, expect, it } from 'vitest';
import type { PinnedFetch } from '../connection-guard.js';
import {
  runAnthropicToolTurn, type AnthropicToolCall, type AnthropicTurnEvent,
} from '../anthropic-messages.js';

interface ResponsePlan {
  readonly chunks: readonly (string | Uint8Array)[];
  readonly failure?: { readonly value: unknown };
}

const apiKey = 'fixture-private-key';
const call: AnthropicToolCall = { id: 'call-1', name: 'lookup', input: { city: 'Paris' } };
const incompleteMessage = 'Anthropic response stream ended before message_stop';
const readFailureMessage = 'Anthropic response stream failed: socket closed for [REDACTED:exact_secret]';

function frame({ type, ...data }: { type: string; [key: string]: unknown }): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

const text = frame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  + frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checking Paris' } })
  + frame({ type: 'content_block_stop', index: 0 });
const tool = frame({ type: 'content_block_start', index: 1,
  content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } })
  + frame({ type: 'content_block_delta', index: 1,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } })
  + frame({ type: 'content_block_stop', index: 1 });
const delta = frame({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 3 } });
const pending = text + tool + delta;
const stop = frame({ type: 'message_stop' });
const initialEvents: AnthropicTurnEvent[] = [
  { type: 'status', label: 'requesting' },
  { type: 'text_delta', delta: 'Checking Paris' },
  { type: 'tool_use', ...call },
  { type: 'usage', usage: { output_tokens: 3 } },
];

/** Inject I/O only; exercise real SSE framing, native handlers, DNS policy and tool turns. */
function createTransport({ responses }: { responses: readonly ResponsePlan[] }) {
  const state = { requests: [] as string[], signals: [] as (AbortSignal | undefined)[],
    chunksRead: 0, streamsClosed: 0, failuresRead: 0 };
  const fetchImpl: PinnedFetch = async ({ init }) => {
    const plan = responses[state.requests.length] ?? { chunks: [] };
    state.requests.push(init.body);
    state.signals.push(init.signal);
    return { ok: true, status: 200, text: async () => '', body: {
      async *[Symbol.asyncIterator]() {
        try {
          for (const chunk of plan.chunks) {
            state.chunksRead += 1;
            yield chunk;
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
  onEvent?: (event: AnthropicTurnEvent) => void; signal?: AbortSignal;
}) {
  const { fetchImpl, state } = createTransport({ responses });
  const events: AnthropicTurnEvent[] = [];
  const executed: AnthropicToolCall[] = [];
  const run = () => runAnthropicToolTurn({ apiKey, model: 'fixture-model', maxTokens: 32,
    messages: [{ role: 'user', content: 'Weather?' }],
    onEvent: event => { events.push(event); onEvent?.(event); },
  }, { fetchImpl, dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }], maxToolTurns,
    ...(withExecutor ? { executeTool: async (next: AnthropicToolCall) => {
      executed.push(next);
      return { content: 'Paris weather' };
    } } : {}), ...(signal ? { signal } : {}),
  });
  return { run, events, executed, state };
}

describe('Anthropic incomplete native streams', () => {
  it.each([
    { withExecutor: false, maxToolTurns: 0 },
    { withExecutor: true, maxToolTurns: 0 },
    { withExecutor: true, maxToolTurns: 2 },
  ])('requires message_stop before executing tools, ahead of loop policy %j', async options => {
    const turn = createTurn({ ...options, responses: [{ chunks: [pending] }] });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([...initialEvents,
      { type: 'error', message: incompleteMessage }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it.each([
    { chunks: [] }, { chunks: ['data: not-json\n\ndata: null\n\n'] },
    { chunks: ['event: message_stop\ndata: {"type":'] },
    { chunks: ['data: [DONE]\n\n'] },
    { chunks: [frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })] },
    { chunks: [frame({ type: 'content_block_start', index: 0, content_block: { type: 'text' } })] },
    { chunks: ['event: message_stop\ndata: {"type":"ping"}\n\n'] },
  ])('reports EOF without native completion for chunks %j', async plan => {
    const turn = createTurn({ responses: [plan] });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([{ type: 'status', label: 'requesting' },
      { type: 'error', message: incompleteMessage }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('retains partial text when completion never arrives', async () => {
    const turn = createTurn({ responses: [{ chunks: [text] }] });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([{ type: 'status', label: 'requesting' },
      { type: 'text_delta', delta: 'Checking Paris' },
      { type: 'error', message: incompleteMessage }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });
});

describe('Anthropic response read failures', () => {
  it.each([
    { chunks: [], failure: { value: new Error(`socket closed for ${apiKey}`) } },
    { chunks: [pending], failure: { value: new Error(`socket closed for ${apiKey}`) } },
    { chunks: [pending], failure: { value: `socket closed for ${apiKey}` } },
  ])('reports a redacted body read failure and closes the stream %j', async plan => {
    const turn = createTurn({ responses: [plan] });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([
      ...(plan.chunks.length > 0 ? initialEvents : [{ type: 'status', label: 'requesting' }]),
      { type: 'error', message: readFailureMessage }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.failuresRead).toBe(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it.each([new Error('   '), ''])('explains a body read rejection without details %j', async value => {
    const turn = createTurn({ responses: [{ chunks: [], failure: { value } }] });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([{ type: 'status', label: 'requesting' },
      { type: 'error', message: 'Anthropic response stream failed: upstream supplied no error details' },
      { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.failuresRead).toBe(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('reports a transport AbortError without executing pending tools', async () => {
    const controller = new AbortController();
    const turn = createTurn({ signal: controller.signal,
      responses: [{ chunks: [pending], failure: { value: new DOMException('read cancelled', 'AbortError') } }],
      onEvent: event => { if (event.type === 'text_delta') controller.abort(); },
    });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([...initialEvents,
      { type: 'error', message: 'Anthropic response stream failed: read cancelled' },
      { type: 'end', reason: 'error' },
    ]);
    expect(turn.state.signals).toEqual([controller.signal]);
    expect(controller.signal.aborted).toBe(true);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });
});

describe('Anthropic interrupted continuations', () => {
  it.each([
    { plan: { chunks: [pending] }, message: incompleteMessage },
    { plan: { chunks: [pending], failure: { value: new Error(`socket closed for ${apiKey}`) } },
      message: readFailureMessage },
    { plan: { chunks: [pending, frame({ type: 'error',
      error: { type: 'overloaded_error', message: `overloaded for ${apiKey}` } })] },
      message: 'overloaded for [REDACTED:exact_secret]', code: 'overloaded_error' },
  ])('retains completed results without retrying an interrupted continuation %j', async ({ plan, message, ...rest }) => {
    const turn = createTurn({ responses: [{ chunks: [pending, stop] }, plan] });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 1 });
    expect(turn.events).toEqual([...initialEvents,
      { type: 'tool_result', toolUseId: call.id, content: 'Paris weather', isError: false },
      ...initialEvents, { type: 'error', message, ...rest }, { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([call]);
    expect(turn.state.requests).toHaveLength(2);
    expect(JSON.parse(turn.state.requests[1]!).messages).toEqual([
      { role: 'user', content: 'Weather?' },
      { role: 'assistant', content: [{ type: 'text', text: 'Checking Paris' }, { type: 'tool_use', ...call }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'Paris weather' }] },
    ]);
    expect(turn.state.streamsClosed).toBe(2);
  });
});

describe('Anthropic native completion and host boundaries', () => {
  it.each(['end_turn', 'max_tokens', 'stop_sequence'])(
    'retains native stop reason %s when the message completes', async stopReason => {
      const turn = createTurn({ responses: [{ chunks: [text,
        frame({ type: 'message_delta', delta: { stop_reason: stopReason } }), stop] }] });
      expect(await turn.run()).toEqual({ stopReason, toolTurns: 0 });
      expect(turn.events).toEqual([{ type: 'status', label: 'requesting' },
        { type: 'text_delta', delta: 'Checking Paris' }, { type: 'end', reason: 'stop' },
      ]);
      expect(turn.executed).toEqual([]);
      expect(turn.state.requests).toHaveLength(1);
      expect(turn.state.streamsClosed).toBe(1);
    },
  );

  it.each([
    { chunks: [stop] }, { chunks: [stop.slice(0, 12), stop.slice(12)] },
    { chunks: [new TextEncoder().encode(stop)] },
    { chunks: ['event: message_stop\ndata: {}\n\n'] },
  ])('accepts native completion across framing boundaries %j', async plan => {
    const turn = createTurn({ responses: [plan] });
    expect(await turn.run()).toEqual({ stopReason: null, toolTurns: 0 });
    expect(turn.events).toEqual([{ type: 'status', label: 'requesting' }, { type: 'end', reason: 'stop' }]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('stops at message_stop before buffered trailing frames or further transport reads', async () => {
    const turn = createTurn({ responses: [{ chunks: [stop + pending, pending],
      failure: { value: new Error('must not read') } }] });
    expect(await turn.run()).toEqual({ stopReason: null, toolTurns: 0 });
    expect(turn.events).toEqual([{ type: 'status', label: 'requesting' }, { type: 'end', reason: 'stop' }]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.chunksRead).toBe(1);
    expect(turn.state.failuresRead).toBe(0);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('closes on an in-band error before completion without executing pending tools', async () => {
    const error = frame({ type: 'error', error: { type: 'overloaded_error', message: `overloaded for ${apiKey}` } });
    const turn = createTurn({ responses: [{ chunks: [pending, error + stop, pending] }] });
    expect(await turn.run()).toEqual({ stopReason: 'error', toolTurns: 0 });
    expect(turn.events).toEqual([...initialEvents,
      { type: 'error', message: 'overloaded for [REDACTED:exact_secret]', code: 'overloaded_error' },
      { type: 'end', reason: 'error' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.requests).toHaveLength(1);
    expect(turn.state.chunksRead).toBe(2);
    expect(turn.state.streamsClosed).toBe(1);
  });

  it('propagates a host event callback exception without labelling it a transport failure', async () => {
    const hostError = new Error('host event sink unavailable');
    const turn = createTurn({ responses: [{ chunks: [pending, stop] }],
      onEvent: event => { if (event.type === 'text_delta') throw hostError; },
    });
    await expect(turn.run()).rejects.toBe(hostError);
    expect(turn.events).toEqual([{ type: 'status', label: 'requesting' },
      { type: 'text_delta', delta: 'Checking Paris' },
    ]);
    expect(turn.executed).toEqual([]);
    expect(turn.state.chunksRead).toBe(1);
    expect(turn.state.streamsClosed).toBe(1);
  });
});
