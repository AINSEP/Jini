import { afterEach, describe, expect, it, vi } from 'vitest';
import { createJsonEventStreamHandler, createClaudeStreamHandler } from '@jini-ai/agent-runtime';
import { createRecordingAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { readTraceTimeline } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';
import { createSqliteObservabilityProvider, createSqliteTraceProvider } from '@jini-ai/provider-plugins/observability-sqlite-trace/server';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../event-log.js';
import { createRunLifecycle, type RunLifecycle } from '../run-lifecycle.js';
import { withAiTracing, type AiTracingOptions } from '../ai-trace-lifecycle.js';
import { openTestTraceDatabase } from './trace-database.js';
import { translateAgentRuntimeEvent } from '../agent-executor/event-translation.js';

function fixture(options: AiTracingOptions = {}, overrideSink?: AiTraceSink) {
  const sink = createRecordingAiTraceSink();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}, { terminalRetentionMs: null, maxRuns: null }) }, { slowRunThresholdMs: null, recordStopRequests: true });
  const unsubscribed = vi.fn();
  let listener: ((event: RunProtocolEvent) => void) | undefined;
  const observed: RunLifecycle = { ...lifecycle, async stream(args, optional = {}) {
    listener = args.onEvent;
    const subscription = await lifecycle.stream(args, optional);
    if (subscription.kind !== 'ok') return subscription;
    return { kind: 'ok', unsubscribe: () => { unsubscribed(); subscription.unsubscribe(); } };
  } };
  return { sink, lifecycle, unsubscribed, deliverAgain: (event: RunProtocolEvent) => listener?.(event), traced: withAiTracing({ lifecycle: observed, sink: overrideSink ?? sink }, options) };
}

/** The real SQLite recorders on one in-memory database, read back after a flush. */
function savedTrace() {
  const database = openTestTraceDatabase();
  const settings = { app: 'test', scenario: 'lifecycle', commit: 'one', path: ':memory:' };
  const options = { open: () => database.db };
  const trace = createSqliteTraceProvider(settings, options);
  const observability = createSqliteObservabilityProvider(settings, options);
  return {
    db: database.db, sink: trace.port, port: observability.port,
    /** The observability port has no flush; closing both recorders writes everything they hold. */
    async close() { await Promise.all([trace.dispose({}), observability.dispose({})]); },
    async rows(sql: string) {
      await trace.port.flush?.();
      return database.db.query({ sql }) as Record<string, unknown>[];
    },
    async [Symbol.asyncDispose]() {
      await this.close();
      database[Symbol.dispose]();
    },
  };
}

const success = { status: 'succeeded' as const, code: 0, signal: null, resumable: false };

describe('AI trace lifecycle failure containment and terminal observation', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('passes object arguments to provider/session mappers through the real decorator (#11)', async () => {
    const providerOf = vi.fn(({ agentId }: { agentId: string }) => `provider:${agentId}`);
    const sessionOf = vi.fn(({ contextRef }: { contextRef: string }) => `session:${contextRef}`);
    const { sink, traced } = fixture({ providerOf, sessionOf });
    const { run } = await traced.start({ contextRef: 'chat' }, { agentId: 'agent' });
    await traced.finish({ runId: run.id, ...success });
    expect(providerOf).toHaveBeenCalledWith({ agentId: 'agent' });
    expect(sessionOf).toHaveBeenCalledWith({ contextRef: 'chat' });
    expect(sink.events[0]).toMatchObject({ provider: 'provider:agent', sessionId: 'session:chat' });
  });

  it.each(['providerOf', 'sessionOf'] as const)('preserves a committed start when %s and the error reporter throw (#2)', async (mapper) => {
    const failure = new Error('mapper');
    const onSinkError = vi.fn(() => { throw new Error('logger'); });
    const { traced, lifecycle } = fixture({ [mapper]: () => { throw failure; }, onSinkError });
    const result = await traced.start({ contextRef: 'chat' });
    expect(result.started).toBe(true);
    expect(result.run.state).toBe('running');
    expect(await lifecycle.get({ runId: result.run.id })).toEqual(result.run);
    expect(onSinkError).toHaveBeenCalledWith(failure);
    await expect(traced.finish({ runId: result.run.id, ...success })).resolves.toMatchObject({ state: 'succeeded' });
  });

  it('preserves emit and finish results without a reported price (#2)', async () => {
    const { traced, sink, unsubscribed } = fixture();
    const { run } = await traced.start({ contextRef: 'chat' });
    const data = { type: 'usage' as const, usage: { input_tokens: 10, output_tokens: 2 } };
    await expect(traced.emit({ runId: run.id, input: { event: 'agent', data } })).resolves.toMatchObject({ kind: 'agent', payload: data });
    await expect(traced.finish({ runId: run.id, ...success })).resolves.toMatchObject({ state: 'succeeded' });
    expect(sink.events.at(-1)).toMatchObject({ outcome: 'succeeded', totals: { turns: 1, inputTokens: 10, costUsd: null } });
    expect(unsubscribed).toHaveBeenCalledTimes(1);
  });

  it('saves accepted Stop and process exit evidence in the trace of their run', async () => {
    await using saved = savedTrace();
    const { traced } = fixture({ observability: saved.port }, saved.sink);
    const { run } = await traced.start({ contextRef: 'chat' });
    await traced.cancel({ runId: run.id });
    await traced.cancel({ runId: run.id });
    await traced.finish({ runId: run.id, status: 'cancelled', code: null, signal: 'SIGTERM', resumable: false });

    await saved.close();
    expect(await saved.rows('SELECT trace_id, parent_span_id, name, outcome, failed, attributes FROM spans ORDER BY rowid')).toEqual([
      { trace_id: run.id, parent_span_id: null, name: 'run.stop-requested', outcome: 'accepted', failed: 0, attributes: '{}' },
      { trace_id: run.id, parent_span_id: null, name: 'process.exit', outcome: 'cancelled', failed: 0, attributes: '{"process.exit_signal":"SIGTERM"}' },
    ]);
    expect(await saved.rows('SELECT trace_id, run_id, outcome FROM runs')).toEqual([{ trace_id: run.id, run_id: run.id, outcome: 'cancelled' }]);
  });

  it('saves exit codes without collecting process output in timing spans', async () => {
    await using saved = savedTrace();
    const { traced } = fixture({ observability: saved.port }, saved.sink);
    const { run } = await traced.start({ contextRef: 'chat' });
    await traced.emit({ runId: run.id, input: { event: 'stderr', data: { chunk: 'private diagnostic' } } });
    await traced.finish({ runId: run.id, status: 'failed', code: 23, signal: null, resumable: false });

    await saved.close();
    const spans = await saved.rows('SELECT * FROM spans');
    expect(spans).toMatchObject([{ trace_id: run.id, name: 'process.exit', outcome: 'failed', failed: 1, attributes: '{"process.exit_code":23}' }]);
    expect(JSON.stringify(spans)).not.toContain('private diagnostic');
  });

  it('keeps the host request as the parent of a run and of everything saved about it later', async () => {
    await using saved = savedTrace();
    const { traced } = fixture({ observability: saved.port }, saved.sink);
    const request = saved.port.trackOperation({ name: 'chat.send' });
    const host = request.traceIds!()!;
    const { run } = await request.run(() => traced.start({ contextRef: 'chat' }));
    // The request is over, so nothing is active any more when the run stops.
    request.end({ outcome: 'completed', failed: false });
    await traced.cancel({ runId: run.id });
    await traced.finish({ runId: run.id, status: 'cancelled', code: null, signal: 'SIGTERM', resumable: false });

    await saved.close();
    expect(await saved.rows('SELECT trace_id, parent_trace_id, parent_span_id FROM runs')).toEqual([
      { trace_id: run.id, parent_trace_id: host.traceId, parent_span_id: host.spanId },
    ]);
    expect(await saved.rows("SELECT name, trace_id, parent_span_id FROM spans WHERE kind = 'run' ORDER BY rowid")).toEqual([
      { name: 'run.stop-requested', trace_id: run.id, parent_span_id: host.spanId },
      { name: 'process.exit', trace_id: run.id, parent_span_id: host.spanId },
    ]);
  });

  it('hands other recorders the parent as a traceparent', async () => {
    const recordFinished = vi.fn();
    const host = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
    const { traced } = fixture({ observability: { recordFinished, activeTraceIds: () => host } });
    const { run } = await traced.start({ contextRef: 'chat' });
    await traced.finish({ runId: run.id, ...success });
    expect(recordFinished.mock.calls).toEqual([[expect.objectContaining({
      name: 'process.exit', traceId: run.id, traceparent: `00-${host.traceId}-${host.spanId}-01`,
    })]]);
  });

  it.each([true, false])('saves a resumed attempt as its own trace, read together with the first (host request: %s)', async (hosted) => {
    await using saved = savedTrace();
    const { traced } = fixture({ observability: saved.port }, saved.sink);
    const say = (runId: string, delta: string) => traced.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta } } });
    const start = () => traced.start({ contextRef: 'chat' }, { agentId: 'codex' });
    const { run } = hosted ? await saved.port.trackOperation({ name: 'chat.send' }).run(start) : await start();
    await say(run.id, 'first answer');
    await traced.finish({ runId: run.id, status: 'failed', code: 9, signal: null, resumable: true });
    const before = await saved.rows('SELECT * FROM runs');

    await expect(traced.resume({ runId: run.id })).resolves.toMatchObject({ resumed: true });
    await say(run.id, 'second');
    await traced.finish({ runId: run.id, ...success });

    await saved.close();
    // The first attempt's row is left as it was.
    const runs = await saved.rows('SELECT * FROM runs ORDER BY rowid');
    expect(runs[0]).toEqual(before[0]);
    const resumed = String(runs[1]?.trace_id);
    expect(resumed).not.toBe(run.id);
    expect(runs).toMatchObject([
      { trace_id: run.id, run_id: run.id, agent_id: 'codex', session_id: runs[1]?.session_id, outcome: 'failed', error_code: 'AGENT_EXIT_9', turns: 1 },
      { trace_id: resumed, run_id: run.id, agent_id: 'codex', outcome: 'succeeded', error_code: null, turns: 1 },
    ]);
    expect(await saved.rows('SELECT trace_id, output_chars FROM turns ORDER BY rowid')).toEqual([
      { trace_id: run.id, output_chars: 'first answer'.length }, { trace_id: resumed, output_chars: 'second'.length },
    ]);
    expect(await saved.rows("SELECT trace_id, outcome FROM spans WHERE name = 'process.exit' ORDER BY rowid")).toEqual([
      { trace_id: run.id, outcome: 'failed' }, { trace_id: resumed, outcome: 'succeeded' },
    ]);
    for (const by of [{ runId: run.id }, { traceId: resumed }]) {
      const timeline = await readTraceTimeline({ db: saved.db, by });
      expect(timeline.notice).toBeUndefined();
      expect(timeline.run.map(row => row.trace_id)).toEqual([run.id, resumed]);
    }
  });

  it('traces every further resume, and none that was refused', async () => {
    const { traced, sink } = fixture();
    const { run } = await traced.start({ contextRef: 'chat' });
    const failed = { runId: run.id, status: 'failed', code: 1, signal: null, resumable: true } as const;
    await traced.finish(failed);
    for (let attempt = 0; attempt < 2; attempt++) {
      // Two resumes in one millisecond cannot happen to a real run, whose process has to start and fail.
      await new Promise(resolve => setTimeout(resolve, 2));
      await traced.resume({ runId: run.id });
      await traced.finish({ ...failed, resumable: attempt === 0 });
    }
    await expect(traced.resume({ runId: run.id })).resolves.toMatchObject({ resumed: false });
    const kinds = sink.events.map(event => event.kind);
    expect(kinds).toEqual(['run_started', 'run_finished', 'run_started', 'run_finished', 'run_started', 'run_finished']);
    expect(new Set(sink.events.map(event => event.traceId)).size).toBe(3);
  });

  it('traces a run resumed after a restart without repeating the old attempt', async () => {
    await using saved = savedTrace();
    const eventLog = createInMemoryEventLog({}, { terminalRetentionMs: null, maxRuns: null });
    const open = () => withAiTracing({ lifecycle: createRunLifecycle({ eventLog }, { slowRunThresholdMs: null }), sink: saved.sink }, { observability: saved.port });
    const first = open();
    const { run } = await first.start({ contextRef: 'chat' }, { agentId: 'codex' });
    await first.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'before the restart' } } });
    first.dispose();

    const second = open();
    await second.rehydrate({});
    await new Promise(resolve => setTimeout(resolve, 2));
    await expect(second.resume({ runId: run.id })).resolves.toMatchObject({ resumed: true });
    await second.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'after' } } });
    await second.finish({ runId: run.id, ...success });
    second.dispose();

    await saved.close();
    expect(await saved.rows('SELECT run_id, outcome, error_code FROM runs ORDER BY rowid')).toEqual([
      { run_id: run.id, outcome: 'failed', error_code: 'RUN_INTERRUPTED' }, { run_id: run.id, outcome: 'succeeded', error_code: null },
    ]);
    expect(await saved.rows('SELECT output_chars FROM turns')).toEqual([{ output_chars: 'after'.length }]);
    const timeline = await readTraceTimeline({ db: saved.db, by: { runId: run.id } });
    expect(timeline.run).toHaveLength(2);
  });

  it('contains a recorder failure during emit and releases it even when finalization fails (#2)', async () => {
    let failClock = false;
    const failure = new Error('clock');
    const onSinkError = vi.fn();
    const { traced, lifecycle, unsubscribed, deliverAgain } = fixture({ now: () => { if (failClock) throw failure; return 1; }, onSinkError });
    const { run } = await traced.start({ contextRef: 'chat' });
    failClock = true;
    await expect(traced.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'answer' } } })).resolves.toMatchObject({ kind: 'agent' });
    expect(onSinkError).toHaveBeenCalledTimes(1);
    await expect(traced.finish({ runId: run.id, ...success })).resolves.toMatchObject({ state: 'succeeded' });
    expect(onSinkError).toHaveBeenCalledTimes(2);
    expect(unsubscribed).toHaveBeenCalledTimes(1);
    // Re-delivery of a terminal event cannot reach a retained failed recorder.
    const events: RunProtocolEvent[] = [];
    await lifecycle.stream({ runId: run.id, onEvent: (event) => events.push(event) });
    deliverAgain(events.find((event) => event.kind === 'end')!);
    expect(onSinkError).toHaveBeenCalledTimes(2);
  });

  it('contains backend and reporter failures without changing any run transition (#2)', async () => {
    const sink: AiTraceSink = { record: () => { throw new Error('sink'); } };
    const { traced, unsubscribed } = fixture({ onSinkError: () => { throw new Error('logger'); } }, sink);
    const { run } = await traced.start({ contextRef: 'chat' });
    await expect(traced.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'answer' } } })).resolves.toMatchObject({ kind: 'agent' });
    await expect(traced.finish({ runId: run.id, ...success })).resolves.toMatchObject({ state: 'succeeded' });
    expect(unsubscribed).toHaveBeenCalledTimes(1);
  });

  it('finishes watchdog traces once, releases the subscription, and retains the actual failed outcome (#8)', async () => {
    vi.useFakeTimers();
    const { traced, sink, unsubscribed } = fixture();
    const { run } = await traced.start({ contextRef: 'chat' }, { inactivityTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await traced.get({ runId: run.id })).toMatchObject({ state: 'failed' });
    expect(sink.events.filter((event) => event.kind === 'run_finished')).toMatchObject([{ outcome: 'failed' }]);
    expect(unsubscribed).toHaveBeenCalledTimes(1);
    await expect(traced.finish({ runId: run.id, ...success })).resolves.toMatchObject({ state: 'failed' });
    expect(sink.events.filter((event) => event.kind === 'run_finished')).toHaveLength(1);
  });

  it('observes a terminal transition that races subscription replay (#8)', async () => {
    const { lifecycle, sink } = fixture();
    const raced: RunLifecycle = { ...lifecycle, async stream(args, optional) {
      await lifecycle.finish({ runId: args.runId, ...success });
      return lifecycle.stream(args, optional);
    } };
    const traced = withAiTracing({ lifecycle: raced, sink });
    await expect(traced.start({ contextRef: 'chat' })).resolves.toMatchObject({ started: true });
    await vi.waitFor(() => expect(sink.events.map((event) => event.kind)).toEqual(['run_started', 'run_finished']));
    expect(sink.events.at(-1)).toMatchObject({ outcome: 'succeeded' });
  });

  it('never delays a committed start or emit on a hung trace subscription (#2)', async () => {
    const { lifecycle, sink } = fixture();
    const hung: RunLifecycle = { ...lifecycle, stream: () => new Promise(() => {}) };
    const traced = withAiTracing({ lifecycle: hung, sink });
    const { run } = await traced.start({ contextRef: 'chat' });
    await expect(traced.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'answer' } } })).resolves.toMatchObject({ kind: 'agent' });
    await expect(traced.finish({ runId: run.id, ...success })).resolves.toMatchObject({ state: 'succeeded' });
    expect(sink.events.map((event) => event.kind)).toEqual(['run_started']);
  });

  const failedSubscriptions = [
    ['refused', async () => ({ kind: 'unknown-run' as const })],
    ['rejected', async () => { throw new Error('replay down'); }],
  ] as const;
  const terminalOutcomes = [
    ['succeeded', { status: 'succeeded', code: 0, signal: null }],
    ['failed', { status: 'failed', code: 1, signal: null }],
    ['cancelled', { status: 'cancelled', code: null, signal: 'SIGTERM' }],
  ] as const;

  it.each(failedSubscriptions.flatMap(([label, stream]) => terminalOutcomes.map(([outcome, terminal]) => [label, outcome, stream, terminal] as const)))(
    'recheck #3: a %s subscription still finishes the started trace with the run\'s real outcome (%s)', async (_label, outcome, stream, terminal) => {
      const onSinkError = vi.fn();
      const { lifecycle, sink } = fixture();
      const traced = withAiTracing({ lifecycle: { ...lifecycle, stream }, sink }, { onSinkError });
      const { run } = await traced.start({ contextRef: 'chat' });
      await vi.waitFor(() => expect(onSinkError).toHaveBeenCalledTimes(1));
      await expect(traced.finish({ runId: run.id, ...terminal, resumable: false })).resolves.toMatchObject({ state: outcome });
      await vi.waitFor(() => expect(sink.events.map((event) => event.kind)).toEqual(['run_started', 'run_finished']));
      expect(sink.events.at(-1)).toMatchObject({ outcome });
    });

  it.each(failedSubscriptions)('recheck #3: dispose() cancels the terminal wait after a %s subscription and releases the trace unfinished', async (_label, stream) => {
    const onSinkError = vi.fn();
    const { lifecycle, sink } = fixture();
    let signal: AbortSignal | undefined;
    const waitForTerminal: RunLifecycle['waitForTerminal'] = (args, optional = {}) => {
      signal = optional.signal;
      return lifecycle.waitForTerminal(args, optional);
    };
    const traced = withAiTracing({ lifecycle: { ...lifecycle, stream, waitForTerminal }, sink }, { onSinkError });
    const { run } = await traced.start({ contextRef: 'chat' });
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);
    traced.dispose();
    expect(signal?.aborted).toBe(true);
    // The run ending after teardown must not resurrect the released trace or invent an outcome.
    await traced.finish({ runId: run.id, ...success });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sink.events.map((event) => event.kind)).toEqual(['run_started']);
    expect(onSinkError).toHaveBeenCalledTimes(1);
  });

  it('dispose() releases a live trace subscription without finishing it, and is idempotent', async () => {
    const { traced, sink, unsubscribed } = fixture();
    const { run } = await traced.start({ contextRef: 'chat' });
    await vi.waitFor(() => expect(sink.events.map((event) => event.kind)).toEqual(['run_started']));
    await new Promise((resolve) => setTimeout(resolve, 0));
    traced.dispose();
    traced.dispose();
    expect(unsubscribed).toHaveBeenCalledTimes(1);
    await traced.finish({ runId: run.id, ...success });
    expect(sink.events.map((event) => event.kind)).toEqual(['run_started']);
  });

  it('maps a canceled end to cancelled and an end with no status to failed; an error event without a code is still recorded', async () => {
    // A cancelled run records no failure; a failed one carries the last stream error (no code here),
    // its text replaced by the default metadata capture policy.
    const cases = [
      [{ status: 'canceled' }, { message: 'stream broke' }, 'cancelled', null],
      [{}, { message: 'stream broke' }, 'failed', { message: 'run_error', code: null }],
      [{}, { message: 'stream broke', error: { code: 'E_STREAM' } }, 'failed', { message: 'run_error', code: 'E_STREAM' }],
    ] as const;
    for (const [payload, errorPayload, outcome, error] of cases) {
      const { traced, sink, deliverAgain } = fixture();
      const { run } = await traced.start({ contextRef: 'chat' });
      await vi.waitFor(() => expect(sink.events.map((event) => event.kind)).toEqual(['run_started']));
      await new Promise((resolve) => setTimeout(resolve, 0));
      deliverAgain({ kind: 'error', runId: run.id, payload: errorPayload } as unknown as RunProtocolEvent);
      deliverAgain({ kind: 'end', runId: run.id, payload } as unknown as RunProtocolEvent);
      expect(sink.events.at(-1)).toMatchObject({ kind: 'run_finished', outcome, error });
    }
  });

  it('dispose() during a pending underlying start opens no recorder or subscription afterwards', async () => {
    const { lifecycle, sink, unsubscribed } = fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const stream = vi.fn(lifecycle.stream);
    const start: RunLifecycle['start'] = async (args, optional = {}) => { await gate; return lifecycle.start(args, optional); };
    const traced = withAiTracing({ lifecycle: { ...lifecycle, start, stream }, sink });
    const pending = traced.start({ contextRef: 'chat' });
    traced.dispose();
    release();
    const result = await pending;
    expect(result.started).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream).not.toHaveBeenCalled();
    expect(sink.events).toEqual([]);
    traced.noteRunInput({ runId: result.run.id, input: 'late' });
    await traced.finish({ runId: result.run.id, ...success });
    expect(sink.events).toEqual([]);
    expect(unsubscribed).not.toHaveBeenCalled();
  });

  it('recheck #3: an unreadable terminal state after a failed subscription releases the trace without inventing an outcome', async () => {
    const { lifecycle, sink } = fixture();
    const waited = vi.fn(async () => { throw new Error('unknown run'); });
    const traced = withAiTracing({ lifecycle: { ...lifecycle, stream: async () => ({ kind: 'unknown-run' as const }), waitForTerminal: waited }, sink });
    const { run } = await traced.start({ contextRef: 'chat' });
    await vi.waitFor(() => expect(waited).toHaveBeenCalledWith({ runId: run.id }, { signal: expect.any(AbortSignal) }));
    await expect(traced.finish({ runId: run.id, ...success })).resolves.toMatchObject({ state: 'succeeded' });
    expect(sink.events.map((event) => event.kind)).toEqual(['run_started']);
  });

  it('propagates underlying lifecycle failures without treating them as telemetry failures', async () => {
    const onSinkError = vi.fn();
    const { traced } = fixture({ onSinkError });
    await expect(traced.emit({ runId: 'missing', input: { event: 'agent', data: { type: 'text_delta', delta: 'answer' } } })).rejects.toThrow('RunLifecycle: unknown run "missing"');
    await expect(traced.finish({ runId: 'missing', ...success })).rejects.toThrow('RunLifecycle: unknown run "missing"');
    expect(onSinkError).not.toHaveBeenCalled();
  });
});

describe('real normalizer → canonical translation → lifecycle → trace (#4)', () => {
  it.each(['codex', 'claude'] as const)('preserves %s cache/reasoning counters and stop reasons', async (provider) => {
    const { traced, sink } = fixture();
    const { run } = await traced.start({ contextRef: 'chat' }, { agentId: provider });
    const pending: Array<Promise<unknown>> = [];
    const onEvent = (rawEvent: unknown) => {
      const translation = translateAgentRuntimeEvent({ rawEvent });
      if (translation.kind === 'agent') pending.push(traced.emit({ runId: run.id, input: { event: 'agent', data: translation.payload } }));
    };
    const handler = provider === 'codex' ? createJsonEventStreamHandler({ kind: 'codex', onEvent }) : createClaudeStreamHandler({ onEvent }, { costBasis: 'run' });
    const frame = provider === 'codex'
      ? { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 3, reasoning_output_tokens: 2 } }
      : { type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } };
    handler.feed({ chunk: JSON.stringify(frame) + '\n' });
    handler.flush();
    await Promise.all(pending);
    await traced.finish({ runId: run.id, ...success });
    const turn = sink.events.find((event) => event.kind === 'model_turn')!;
    expect(turn.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: provider === 'claude' ? 4 : null, reasoningTokens: provider === 'codex' ? 2 : null });
    expect(turn.stopReason).toBe(provider === 'claude' ? 'end_turn' : null);
  });
});
