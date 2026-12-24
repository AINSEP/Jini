/** The Langfuse provider plugin: event mapping through the real agent-runtime recorder, and the factory (recording client, no network). Moved from `@jini-ai/agent-runtime`. */
import { describe, expect, it, vi } from 'vitest';
import { Langfuse } from 'langfuse';
import {
  createAiTraceRecorder,
  createFanOutAiTraceSink,
  createRecordingAiTraceSink,
  type AiTraceSink,
} from '@jini-ai/core/contracts/ai-trace';
import { createLangfuseAiTraceSink, createLangfuseClient, toLangfuseCall, type LangfuseCall, type LangfuseClientPort } from '../ai-trace-langfuse/langfuse.js';
import plugin, { createLangfuseProvider } from '../ai-trace-langfuse/index.js';
import { SCENARIO_EVENTS, steppingClock } from './ai-trace-scenario.js';

it('maps the request trace to metadata and retains the AI run trace ID', () => {
  const parentTrace = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  const sink = createRecordingAiTraceSink({});
  const recorder = createAiTraceRecorder({ sink, runId: 'run-1', agentId: 'claude' }, { parentTrace });
  recorder.start({});
  expect(toLangfuseCall({ event: sink.events[0]! })).toMatchObject({
    method: 'trace',
    body: { id: 'run-1', metadata: { parentTraceId: parentTrace.traceId, parentSpanId: parentTrace.spanId } },
  });
});

it('revoked Langfuse queued traces are dropped on shutdown while a fresh client still sends', async () => {
  const send = vi.spyOn(Langfuse.prototype, 'fetch').mockResolvedValue({ status: 200, text: async () => '{}', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) });
  try {
    for (const revoked of [true, false]) {
      const retirement = new AbortController();
      const client = createLangfuseClient({ publicKey: 'pk-fixture', secretKey: 'sk-fixture', baseUrl: 'https://langfuse.invalid' }, { signal: retirement.signal });
      client.trace({ id: revoked ? 'revoked' : 'fresh' });
      if (revoked) retirement.abort();
      await client.shutdownAsync();
      expect(send).toHaveBeenCalledTimes(revoked ? 0 : 1);
    }
    expect(JSON.parse(String(send.mock.calls[0]![1].body)).batch[0].body.id).toBe('fresh');
  } finally { send.mockRestore(); }
});

function fakeLangfuseClient(): LangfuseClientPort & { calls: LangfuseCall[]; flushed: number } {
  const calls: LangfuseCall[] = [];
  const client = {
    calls,
    flushed: 0,
    trace: (body: Record<string, unknown>) => void calls.push({ method: 'trace', body }),
    generation: (body: Record<string, unknown>) => void calls.push({ method: 'generation', body }),
    span: (body: Record<string, unknown>) => void calls.push({ method: 'span', body }),
    flushAsync: async () => void (client.flushed += 1),
    shutdownAsync: async () => {},
  };
  return client;
}

function runScenario(sink: AiTraceSink, capture: 'off' | 'metadata' | 'full' = 'metadata'): void {
  const recorder = createAiTraceRecorder({ sink, runId: 'run-1', agentId: 'claude' }, { provider: 'anthropic', sessionId: 'chat-9', capture, now: steppingClock() });
  recorder.start({ input: 'Write a post titled Hi' });
  for (const event of SCENARIO_EVENTS) recorder.observe(event);
  recorder.finish({ outcome: 'succeeded' });
}

describe('Langfuse mapping', () => {
  it('maps the same scenario 1:1 onto Langfuse trace/generation/spans with error levels', async () => {
    const recording = createRecordingAiTraceSink();
    const client = fakeLangfuseClient();
    runScenario(createFanOutAiTraceSink({ sinks: [recording, createLangfuseAiTraceSink({ client })] }));
    expect(client.calls).toEqual(recording.events.map((event) => toLangfuseCall({ event })));
    expect(client.calls.map((c) => c.method)).toEqual(['trace', 'span', 'span', 'generation', 'trace']);
    const [trace, failedSpan, okSpan, generation, final] = client.calls.map((c) => c.body);
    expect(trace).toMatchObject({ id: 'run-1', name: 'agent:claude', tags: ['provider:anthropic'] });
    expect(trace).not.toHaveProperty('sessionId');
    expect(failedSpan).toMatchObject({ traceId: 'run-1', parentObservationId: generation!.id, name: 'tool:content_post_create', level: 'ERROR', statusMessage: 'input_validation' });
    expect(okSpan).toMatchObject({ level: 'DEFAULT', statusMessage: undefined });
    expect(generation).toMatchObject({ traceId: 'run-1', model: 'claude-sonnet-4-5', usageDetails: { input: 1800, output: 75, cache_read_input_tokens: 500 }, costDetails: { total: 0.0123 }, level: 'DEFAULT' });
    expect(final).toMatchObject({ id: 'run-1', tags: ['outcome:succeeded'], metadata: { toolErrors: 1 } });
    await createFanOutAiTraceSink({ sinks: [createLangfuseAiTraceSink({ client })] }).flush!();
    expect(client.flushed).toBe(1);
  });

});

describe('ai-trace-langfuse factory', () => {
  it('plugin setup only registers the ai_trace factory', () => {
    const registered: unknown[] = [];
    plugin.definition.setup({ providers: { register: (value: unknown) => { registered.push(value); } } } as never);
    expect(registered).toEqual([{ contract: 'ai_trace', id: 'langfuse', contractVersion: 1, factory: createLangfuseProvider }]);
  });

  it('records through a borrowed (injected) client and never closes it: dispose and sink shutdown only flush', async () => {
    const client = fakeLangfuseClient();
    let shutdowns = 0;
    client.shutdownAsync = async () => { shutdowns += 1; };
    const resource = createLangfuseProvider({ publicKey: 'pk', secretKey: 'sk' }, { client });
    const sink: AiTraceSink = resource.port;
    runScenario(sink);
    expect(client.calls.map((c) => c.method)).toEqual(['trace', 'span', 'span', 'generation', 'trace']);
    await sink.flush!();
    await sink.shutdown!();
    await resource.dispose({});
    expect(shutdowns).toBe(0);
    expect(client.flushed).toBe(3);
  });

  it('builds a real SDK client from configuration without any network call', async () => {
    const client = createLangfuseClient({ publicKey: 'pk-lf-test', secretKey: 'sk-lf-test', baseUrl: 'http://langfuse.invalid', environment: 'test', release: '1' });
    expect(typeof client.trace).toBe('function');
    expect(typeof client.flushAsync).toBe('function');
    const resource = createLangfuseProvider({ publicKey: 'pk-lf-test', secretKey: 'sk-lf-test', baseUrl: ' http://langfuse.invalid ' });
    await resource.dispose({});
    await (client.shutdownAsync() as Promise<unknown>);
  });

  it.each([
    [{ secretKey: 'sk' }, 'publicKey must be a non-empty string'],
    [{ publicKey: ' ', secretKey: 'sk' }, 'publicKey must be a non-empty string'],
    [{ publicKey: 'pk' }, 'secretKey must be a non-empty string'],
    [{ publicKey: 'pk', secretKey: 3 }, 'secretKey must be a non-empty string'],
    [{ publicKey: 'pk', secretKey: 'sk', baseUrl: '' }, 'baseUrl must be a non-empty string'],
    [{ publicKey: 'pk', secretKey: 'sk', environment: null }, 'environment must be a non-empty string'],
    [{ publicKey: 'pk', secretKey: 'sk', release: 1 }, 'release must be a non-empty string'],
  ])('refuses %j', (input, message) => {
    expect(() => createLangfuseProvider(input, { client: fakeLangfuseClient() })).toThrow(new TypeError(message));
  });
});

describe('Langfuse mapping edges (pure, no client)', () => {
  const started = { kind: 'run_started', traceId: 't', runId: 'r', at: 0, agentId: 'codex', provider: null, model: null, sessionId: null, input: null, tags: ['x'] } as const;
  const turn = { kind: 'model_turn', traceId: 't', turnId: 'u', index: 0, startedAt: 10, endedAt: 20, model: null, input: null, output: null, reasoning: null,
    usage: null, costUsd: null, costSource: null, ttftMs: null, stopReason: null, error: null } as const;
  const tool = { kind: 'tool_call', traceId: 't', toolCallId: 'c', turnId: 'u', name: 'n', input: null, output: null, isError: false, errorClass: null, startedAt: 1, endedAt: 2 } as const;

  it('run_started without session, input or provider omits them; captured metadata carries truncation and redactions', () => {
    expect(toLangfuseCall({ event: started }).body).toMatchObject({ input: null, tags: ['x'], metadata: { provider: null } });
    expect(toLangfuseCall({ event: started }).body).not.toHaveProperty('sessionId');
    const body = toLangfuseCall({ event: { ...started, input: { chars: 9, text: 'redacted…', truncated: true, redactions: { secret: 1 } } } }).body;
    expect(body).toMatchObject({ input: 'redacted…', metadata: { inputChars: 9, inputTruncated: true, inputRedactions: { secret: 1 } } });
    expect(toLangfuseCall({ event: { ...started, input: { chars: 3 } } }).body.metadata).toEqual({ runId: 'r', agentId: 'codex', provider: null, model: null, inputChars: 3 });
  });

  it('model_turn: absent usage/cost/ttft stay undefined; all-null counters are not zeros; an error is ERROR; reasoning text rides metadata', () => {
    expect(toLangfuseCall({ event: turn }).body).toMatchObject({ model: undefined, usageDetails: undefined, costDetails: undefined, completionStartTime: undefined, level: 'DEFAULT', statusMessage: undefined });
    const nullCounters = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null };
    expect(toLangfuseCall({ event: { ...turn, usage: nullCounters } }).body.usageDetails).toBeUndefined();
    const failed = toLangfuseCall({ event: { ...turn, ttftMs: 5, error: 'overloaded', reasoning: { chars: 4, text: 'hmm.' }, costUsd: 0 } }).body;
    expect(failed).toMatchObject({ completionStartTime: new Date(15).toISOString(), level: 'ERROR', statusMessage: 'overloaded', costDetails: { total: 0 }, metadata: { reasoning: 'hmm.', reasoningChars: 4 } });
    expect(toLangfuseCall({ event: { ...turn, reasoning: { chars: 4 } } }).body.metadata).not.toHaveProperty('reasoning');
  });

  it('tool_call: an error is ERROR with its class; an unfinished tool is a WARNING marked unresolved', () => {
    expect(toLangfuseCall({ event: { ...tool, isError: true, errorClass: 'timeout' } }).body).toMatchObject({ level: 'ERROR', statusMessage: 'timeout' });
    expect(toLangfuseCall({ event: { ...tool, endedAt: null } }).body).toMatchObject({ level: 'WARNING', statusMessage: 'unresolved', endTime: undefined });
  });

  it('adds an optional validation stage without changing the diagnostic error class', () => {
    const validation = { ...tool, isError: true, errorClass: 'input_validation', failureStage: 'invalid_envelope' } as const;
    expect(toLangfuseCall({ event: validation }).body).toMatchObject({
      level: 'ERROR', statusMessage: 'input_validation', metadata: { errorClass: 'input_validation', failureStage: 'invalid_envelope' },
    });
    expect(toLangfuseCall({ event: tool }).body.metadata).not.toHaveProperty('failureStage');
  });

  it('a failed turn or run sends the captured error text, masked, and the label without it', () => {
    const errorContent = { chars: 30, text: 'no reply for someone@example.com' };
    const failed = toLangfuseCall({ event: { ...turn, error: 'model_error', errorContent } }).body;
    expect(failed.statusMessage).toContain('no reply for');
    expect(failed.statusMessage).not.toContain('someone@example.com');
    expect(toLangfuseCall({ event: { ...turn, error: 'model_error', errorContent: { chars: 30 } } }).body.statusMessage).toBe('model_error');
    const finished = { kind: 'run_finished', traceId: 't', at: 0, outcome: 'failed', error: { message: 'run_error', code: 'E_RUN', content: errorContent }, totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } as const;
    const output = toLangfuseCall({ event: finished }).body.output as { error: string };
    expect(output.error).toContain('no reply for');
    expect(output.error).not.toContain('someone@example.com');
  });

  it('run_finished carries the policy-applied error message and code as output', () => {
    const finished = { kind: 'run_finished', traceId: 't', at: 0, outcome: 'failed', error: { message: '[redacted]', code: 'E_RUN' }, totals: { turns: 1, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } as const;
    expect(toLangfuseCall({ event: finished }).body).toMatchObject({ output: { error: '[redacted]', code: 'E_RUN' }, tags: ['outcome:failed'] });
  });

  it('the sink forwards flush and shutdown to the client', async () => {
    const client = fakeLangfuseClient();
    let shutdowns = 0;
    client.shutdownAsync = async () => { shutdowns += 1; };
    const sink = createLangfuseAiTraceSink({ client });
    await sink.flush!();
    await sink.shutdown!();
    expect([client.flushed, shutdowns]).toEqual([1, 1]);
  });

  it('createLangfuseClient omits unset optional settings', async () => {
    const client = createLangfuseClient({ publicKey: 'pk', secretKey: 'sk' });
    expect(typeof client.span).toBe('function');
    await client.shutdownAsync();
  });
});

describe('site attribution', () => {
  it('every trace call carries the host attribution as metadata and tags; spans and generations are untouched', () => {
    const client = fakeLangfuseClient();
    const resource = createLangfuseProvider({ publicKey: 'pk', secretKey: 'sk',
      attribution: { attributes: { site_id: 'site-123', site_slug: 'blog', environment: 'local', project_id: 'proj-9' }, tags: ['site:blog'] } }, { client });
    runScenario(resource.port);
    const traces = client.calls.filter((c) => c.method === 'trace').map((c) => c.body);
    expect(traces).toHaveLength(2);
    for (const trace of traces) {
      expect(trace.metadata).toMatchObject({ site_id: 'site-123', site_slug: 'blog', environment: 'local', project_id: 'proj-9' });
      expect(trace.tags).toContain('site:blog');
    }
    expect(traces[0]!.tags).toEqual(['provider:anthropic', 'site:blog']);
    expect(client.calls.filter((c) => c.method !== 'trace').every((c) => !('site_id' in ((c.body.metadata as object | undefined) ?? {})))).toBe(true);
  });
});

it('projects real recorder content before SDK transport and reports a failed sibling exactly once', async () => {
  const secret = 'private-draft-sentence';
  const reportTelemetry = vi.fn();
  const onSinkError = vi.fn();
  const send = vi.spyOn(Langfuse.prototype, 'fetch').mockResolvedValue({
    status: 200, text: async () => '{}', json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0),
  });
  const config = { publicKey: 'pk-fixture', secretKey: 'sk-fixture', baseUrl: 'https://langfuse.invalid' };
  const healthy = createLangfuseProvider(config);
  const client = fakeLangfuseClient();
  client.generation = () => { throw new Error('private SDK details'); };
  const failed = createLangfuseProvider(config, { client, reportTelemetry });
  const local = createRecordingAiTraceSink();
  const sink = createFanOutAiTraceSink({ sinks: [{ ...local, capture: 'full' }, failed.port, healthy.port] }, { onSinkError });
  try {
    const recorder = createAiTraceRecorder({ sink, runId: 'run-1', agentId: 'claude' }, { provider: 'anthropic', sessionId: 'chat-9', capture: 'full', now: steppingClock() });
    recorder.start({ input: secret });
    for (const event of SCENARIO_EVENTS) recorder.observe(event);
    recorder.finish({ outcome: 'succeeded' });
    await sink.flush!();
    const batch = send.mock.calls.flatMap(([, request]) => JSON.parse(String(request.body)).batch);
    expect(batch.map(item => item.type)).toEqual(['trace-create', 'span-create', 'span-create', 'generation-create', 'trace-create']);
    expect(batch.map(item => item.body)).toMatchObject([
      { id: 'run-1', input: null, metadata: { inputChars: secret.length } },
      { id: 'run-1:tool:run-1:turn:0:tool:t1', traceId: 'run-1', name: 'tool:content_post_create', level: 'ERROR' },
      { id: 'run-1:tool:run-1:turn:0:tool:t2', traceId: 'run-1', level: 'DEFAULT' },
      { traceId: 'run-1', model: 'claude-sonnet-4-5', output: null, usageDetails: { input: 1800, output: 75 } },
      { id: 'run-1', tags: ['outcome:succeeded'], metadata: { toolErrors: 1 } },
    ]);
    expect(JSON.stringify(local.events)).toContain(secret);
    expect(JSON.stringify(batch)).not.toContain(secret);
  } finally {
    try { await Promise.all([failed.dispose({}), healthy.dispose({})]); } finally { send.mockRestore(); }
  }
  expect(reportTelemetry.mock.calls).toEqual([[{ phase: 'export', outcome: 'failed', host: 'langfuse.invalid', errorClass: 'record' }]]);
  expect(onSinkError).not.toHaveBeenCalled();
});

it('reports flush and shutdown failures once with the factory ownership of both clients', async () => {
  const reportTelemetry = vi.fn();
  const config = { publicKey: 'pk', secretKey: 'sk', baseUrl: 'https://langfuse.invalid' };
  const client = fakeLangfuseClient();
  const flush = vi.spyOn(client, 'flushAsync').mockRejectedValue(new Error('private flush error'));
  const borrowedShutdown = vi.spyOn(client, 'shutdownAsync');
  const shutdown = Langfuse.prototype.shutdownAsync;
  const ownedShutdown = vi.spyOn(Langfuse.prototype, 'shutdownAsync').mockImplementationOnce(async function (this: Langfuse) {
    await shutdown.call(this);
    throw new Error('private shutdown error');
  });
  try {
    const borrowed = createLangfuseProvider(config, { client, reportTelemetry });
    const owned = createLangfuseProvider(config, { reportTelemetry });
    await borrowed.port.flush!();
    await borrowed.dispose({});
    await owned.dispose({});
    expect(flush).toHaveBeenCalledTimes(2);
    expect(borrowedShutdown).not.toHaveBeenCalled();
    expect(ownedShutdown).toHaveBeenCalledTimes(1);
    expect(reportTelemetry.mock.calls).toEqual([
      [{ phase: 'export', outcome: 'failed', host: 'langfuse.invalid', errorClass: 'flush' }],
      [{ phase: 'shutdown', outcome: 'failed', host: 'langfuse.invalid', errorClass: 'flush' }],
      [{ phase: 'shutdown', outcome: 'failed', host: 'langfuse.invalid', errorClass: 'shutdown' }],
    ]);
  } finally { ownedShutdown.mockRestore(); }
});

it('masks an exported error label when no error text was captured', () => {
  const call = toLangfuseCall({ event: { kind: 'run_finished', traceId: 't', at: 0, outcome: 'failed',
    error: { message: 'Service unavailable for reader@example.test', code: 'E_RUN' },
    totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } } });
  expect(call.body.output).toEqual({ error: expect.stringMatching(/^Service unavailable for \[REDACTED/), code: 'E_RUN' });
});
