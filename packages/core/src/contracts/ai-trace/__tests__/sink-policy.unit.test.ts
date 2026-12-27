import { describe, expect, it, vi } from 'vitest';
import { createAiTraceRecorder } from '../recorder.js';
import { createFanOutAiTraceSink, createLazyAiTraceSink, createRecordingAiTraceSink, traceQueueEventCount } from '../sinks.js';
import type { AiTraceEvent, AiTraceSink } from '../types.js';

const text = { chars: 6, text: 'secret', truncated: true, redactions: { exact: 1 } };
const totals = { turns: 1, toolCalls: 1, toolErrors: 1, inputTokens: null, outputTokens: null, costUsd: null };
const events = [
  { kind: 'run_started', traceId: 'r', runId: 'r', at: 0, agentId: 'a', provider: null, model: null, sessionId: null, input: text, tags: [] },
  { kind: 'model_turn', traceId: 'r', turnId: 't', index: 0, startedAt: 0, endedAt: 1, model: null,
    input: text, output: text, reasoning: text, usage: null, costUsd: null, costSource: null, ttftMs: null,
    stopReason: null, error: 'sensitive model error', errorContent: text },
  { kind: 'tool_call', traceId: 'r', turnId: 't', toolCallId: 'c', name: 'lookup', input: text, output: null,
    isError: true, errorClass: 'execution', startedAt: 0, endedAt: 1 },
  { kind: 'run_finished', traceId: 'r', at: 1, outcome: 'failed', error: { message: 'sensitive run error', code: 'E', content: text }, totals },
] as const satisfies readonly AiTraceEvent[];

describe('fan-out preserves destination capture policies', () => {
  it.each(['off', 'metadata'] as const)('strips every text surface for a %s destination beside a full sink', mode => {
    const full = createRecordingAiTraceSink();
    const limited = createRecordingAiTraceSink();
    const sink = createFanOutAiTraceSink({ sinks: [{ ...full, capture: 'full' }, { ...limited, capture: mode }] });
    for (const event of events) sink.record(event);
    const captured = mode === 'off' ? null : { chars: 6 };
    expect(sink.capture).toBe('full');
    expect(full.events).toEqual(events);
    expect(full.events[0]).toBe(events[0]);
    expect(limited.events).toEqual([
      { ...events[0], input: captured },
      { ...events[1], input: captured, output: captured, reasoning: captured, errorContent: captured, error: 'model_error' },
      { ...events[2], input: captured, output: null },
      { ...events[3], error: { message: 'run_error', code: 'E', content: captured } },
    ]);
    expect(events[1]).toHaveProperty('error', 'sensitive model error');
  });

  it('keeps the stderr of a run that only exited out of an error-text destination', () => {
    const full = createRecordingAiTraceSink();
    const narrow = createRecordingAiTraceSink();
    const sink = createFanOutAiTraceSink({ sinks: [
      { ...full, capture: 'full' }, { ...narrow, capture: 'off', keepsErrorText: true },
    ] });
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' });
    recorder.start({});
    recorder.finish({ outcome: 'failed' }, { failure: { code: 'E_EXIT', exitCode: 9, stderrTail: 'orchard-marker' } });
    expect(JSON.stringify(narrow.events)).not.toContain('orchard-marker');
    expect(narrow.events.at(-1)).toMatchObject({ error: { message: 'E_EXIT', code: 'E_EXIT', failure: { exitCode: 9 } } });
    expect(full.events.at(-1)).toMatchObject({ error: { failure: { stderrTail: 'orchard-marker' } } });
  });

  it('reports a tool still waiting on its result, under the same capture policy', () => {
    const recorded = createRecordingAiTraceSink();
    const started: unknown[] = [];
    const sink = createFanOutAiTraceSink({ sinks: [{ ...recorded, toolStarted: call => started.push(call) }] });
    const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' }, { capture: 'full' });
    recorder.observe({ type: 'tool_use', id: 'choice', name: 'ask_choice', input: { question: 'orchard-marker' } });
    expect(started).toMatchObject([{ kind: 'tool_call', name: 'ask_choice', endedAt: null, output: null, isError: false }]);
    expect(JSON.stringify(started)).not.toContain('orchard-marker');
    expect(recorded.events.filter(event => event.kind === 'tool_call')).toEqual([]);
    recorder.observe({ type: 'tool_result', toolUseId: 'choice', content: 'yes', isError: false });
    const finished = recorded.events.filter(event => event.kind === 'tool_call');
    expect(finished).toMatchObject([{ toolCallId: (started[0] as { toolCallId: string }).toolCallId }]);
  });

  it('keeps payload byte sizes when the text itself is stripped', () => {
    const limited = createRecordingAiTraceSink();
    const sink = createFanOutAiTraceSink({ sinks: [limited] });
    sink.record({ ...events[0], input: { chars: 6, bytes: 9, text: 'secret' } });
    expect(limited.events).toEqual([{ ...events[0], input: { chars: 6, bytes: 9 } }]);
  });

  it('keeps turn starts in event order across lazy loading and isolates failing listeners', async () => {
    const received: string[] = [];
    const onSinkError = vi.fn();
    const sink = createLazyAiTraceSink({ load: async () => createFanOutAiTraceSink({ sinks: [
      { record() {}, turnStarted() { throw new Error('meter failed'); } },
      { record: event => received.push(event.kind), turnStarted: input => received.push(input.turnId),
        recordPayload: input => received.push('payload:' + input.rawFrames) },
    ] }, { onSinkError }) });
    sink.record(events[0]);
    sink.turnStarted?.({ traceId: 'r', turnId: 't' });
    sink.record(events[1]);
    sink.recordPayload?.({ traceId: 'r', turnId: 't', rawFrames: 0 });
    await sink.ready;
    sink.recordPayload?.({ traceId: 'r', turnId: 't', rawFrames: null });
    expect(received).toEqual(['run_started', 't', 'model_turn', 'payload:0', 'payload:null']);
    expect(onSinkError).toHaveBeenCalledExactlyOnceWith(new Error('meter failed'));
  });

  it('forwards host-measured payload sizes to every sink that accepts them', () => {
    const received: unknown[] = [];
    const sink = createFanOutAiTraceSink({ sinks: [createRecordingAiTraceSink(), { record() {}, recordPayload: input => received.push(input) }] });
    sink.recordPayload?.({ traceId: 'r', turnId: 't', rawFrames: 1, rawBytes: 20, eventsJsonBytes: 300 });
    expect(received).toEqual([{ traceId: 'r', turnId: 't', rawFrames: 1, rawBytes: 20, eventsJsonBytes: 300 }]);
  });

  it('defaults to metadata, preserving null errors and absent text as null', async () => {
    const limited = createRecordingAiTraceSink();
    const sink = createFanOutAiTraceSink({ sinks: [limited] });
    const { errorContent: _errorContent, ...baseTurn } = events[1];
    const turn: AiTraceEvent = { ...baseTurn, input: null, output: null, reasoning: null, error: null };
    const finished: AiTraceEvent = { ...events[3], error: null };
    sink.record(turn);
    sink.record(finished);
    expect(sink.capture).toBe('metadata');
    expect(limited.events).toEqual([{ ...turn, errorContent: null }, finished]);
    await expect(sink.flush!()).resolves.toBeUndefined();
    await expect(sink.shutdown!()).resolves.toBeUndefined();
  });
});

describe('lazy sink delivery and cleanup', () => {
  it('waits for initialization before cleanup and uses the loaded backend for live events', async () => {
    let resolve!: (sink: AiTraceSink) => void;
    const recording = createRecordingAiTraceSink();
    const flush = vi.fn(async () => {});
    const shutdown = vi.fn(async () => {});
    const sink = createLazyAiTraceSink({ load: () => new Promise(done => { resolve = done; }) });
    const flushing = sink.flush!();
    const shuttingDown = sink.shutdown!();
    expect(flush).not.toHaveBeenCalled();
    expect(shutdown).not.toHaveBeenCalled();
    resolve({ ...recording, flush, shutdown });
    await Promise.all([flushing, shuttingDown]);
    sink.record(events[0]!);
    expect(recording.events).toEqual([events[0]]);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(sink.dropped()).toBe(0);
  });

  it.each(['flush', 'shutdown'] as const)('isolates a loaded backend %s rejection', async method => {
    const failure = new Error(method);
    const onSinkError = vi.fn();
    const sink = createLazyAiTraceSink({ load: async () => ({ record() {}, [method]: async () => { throw failure; } }) }, { onSinkError });
    await expect(sink[method]!()).resolves.toBeUndefined();
    expect(onSinkError).toHaveBeenCalledTimes(1);
    expect(onSinkError).toHaveBeenCalledWith(failure);
  });

  it('supports a backend without cleanup methods', async () => {
    const recording = createRecordingAiTraceSink();
    const sink = createLazyAiTraceSink({ load: async () => recording });
    await sink.ready;
    sink.record(events[3]!);
    await expect(sink.flush!()).resolves.toBeUndefined();
    await expect(sink.shutdown!()).resolves.toBeUndefined();
    expect(recording.events).toEqual([events[3]]);
  });
});

it('reports a synchronous loader failure once and drops later work without buffering', async () => {
  const failure = new Error('tracing plugin failed during import');
  const load = vi.fn(() => { throw failure; });
  const onLoadError = vi.fn();
  const sink = createLazyAiTraceSink({ load }, { maxQueued: 1, onLoadError });
  sink.record(events[0]);
  await sink.ready;
  sink.record(events[1]);
  sink.record(events[2]);
  await sink.flush!();
  await sink.shutdown!();
  expect(load).toHaveBeenCalledExactlyOnceWith();
  expect(onLoadError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(sink.dropped()).toBe(0);
});

it('counts a recorded event toward the lazy queue budget and skips turn notifications', () => {
  expect(traceQueueEventCount(events[0])).toBe(1);
  expect(traceQueueEventCount({ traceId: 'r', turnId: 't' })).toBe(0);
});


it.each([NaN, Infinity, -Infinity, -1, 0.5])('refuses invalid lazy queue limit %s before loading', maxQueued => {
  const load = vi.fn(async () => createRecordingAiTraceSink());
  expect(() => createLazyAiTraceSink({ load }, { maxQueued })).toThrow(expect.objectContaining({
    code: 'INVALID_AI_TRACE_QUEUE_LIMIT',
    message: 'maxQueued must be a non-negative safe integer',
  }));
  expect(load).not.toHaveBeenCalled();
});

it('bounds mixed lazy notifications and counts only evicted events', async () => {
  const record = vi.fn();
  const turnStarted = vi.fn();
  const recordPayload = vi.fn();
  const sink = createLazyAiTraceSink({ load: async () => ({ record, turnStarted, recordPayload }) }, { maxQueued: 1 });
  const turn = { traceId: 'r', turnId: 't' };
  const payload = { ...turn, rawBytes: 42 };
  sink.record(events[0]);
  sink.record(events[1]);
  sink.recordPayload?.({ ...turn, rawBytes: 1 });
  sink.turnStarted?.(turn);
  sink.recordPayload?.(payload);
  await sink.ready;
  expect(sink.dropped()).toBe(2);
  expect(record).not.toHaveBeenCalled();
  expect(turnStarted).toHaveBeenCalledExactlyOnceWith(turn);
  expect(recordPayload).toHaveBeenCalledExactlyOnceWith(payload);
});

it('reports a rejected lazy load once while containing mixed notifications', async () => {
  const failure = new Error('trace initialization rejected');
  const onLoadError = vi.fn();
  const sink = createLazyAiTraceSink({ load: async () => { throw failure; } }, { maxQueued: 1, onLoadError });
  const turn = { traceId: 'r', turnId: 't' };
  sink.record(events[0]);
  sink.record(events[1]);
  sink.recordPayload?.({ ...turn, rawBytes: 0 });
  await sink.ready;
  sink.turnStarted?.(turn);
  sink.recordPayload?.({ ...turn, rawBytes: null });
  expect(onLoadError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(sink.dropped()).toBe(1);
});
