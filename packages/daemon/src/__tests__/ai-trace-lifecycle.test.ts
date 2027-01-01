import { describe, expect, it, vi } from 'vitest';
import { createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createInMemoryEventLog } from '../event-log.js';
import { createRunLifecycle } from '../run-lifecycle.js';
import { withAiTracing } from '../ai-trace-lifecycle.js';

function tracedLifecycle(capture: 'metadata' | 'full' = 'metadata') {
  const sink = createRecordingAiTraceSink();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}, { terminalRetentionMs: null, maxRuns: null }) }, { slowRunThresholdMs: null });
  return { sink, traced: withAiTracing({ lifecycle, sink }, { capture, providerOf: ({ agentId }) => (agentId === 'claude' ? 'anthropic' : agentId) }) };
}

describe('withAiTracing(RunLifecycle)', () => {
  it('records start → agent events → finish as one trace, and the run itself is unchanged', async () => {
    const { sink, traced } = tracedLifecycle('full');
    const { run } = await traced.start({ contextRef: 'chat-7' }, { agentId: 'claude' });
    traced.noteRunInput({ runId: run.id, input: 'Write a post titled Hi' });
    const emit = (data: Record<string, unknown>) => traced.emit({ runId: run.id, input: { event: 'agent', data: data as never } });
    await emit({ type: 'status', label: 'starting_model', model: 'claude-sonnet-4-5' });
    await emit({ type: 'tool_use', id: 't1', name: 'content_post_create', input: { body: 'x' } });
    await emit({ type: 'tool_result', toolUseId: 't1', content: "Unknown input 'body'", isError: true });
    await emit({ type: 'usage', usage: { input_tokens: 10, output_tokens: 2 }, costUsd: 0.001 });
    await traced.emit({ runId: run.id, input: { event: 'stdout', data: { chunk: 'ignored' } } });
    const status = await traced.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });

    expect(status.state).toBe('succeeded');
    expect(sink.events.map((e) => e.kind)).toEqual(['run_started', 'tool_call', 'model_turn', 'run_finished']);
    expect(sink.events[0]).toMatchObject({ runId: run.id, agentId: 'claude', provider: 'anthropic', sessionId: 'chat-7' });
    expect(sink.events[1]).toMatchObject({ errorClass: 'input_validation' });
    expect(sink.events[2]).toMatchObject({ model: 'claude-sonnet-4-5', input: { text: 'Write a post titled Hi' }, costUsd: 0.001 });
    expect(sink.events[3]).toMatchObject({ outcome: 'succeeded', totals: { toolErrors: 1 } });
  });

  it('a driver error event marks the failed outcome', async () => {
    const { sink, traced } = tracedLifecycle();
    const { run } = await traced.start({ contextRef: 'c' }, { agentId: 'codex' });
    await traced.emit({ runId: run.id, input: { event: 'error', data: { message: 'codex exited 1' } } });
    await traced.finish({ runId: run.id, status: 'failed', code: 1, signal: null, resumable: false });
    expect(sink.events.at(-1)).toMatchObject({ outcome: 'failed', error: { message: 'run_error', code: 'AGENT_EXIT_1', content: { chars: 14 } } });
  });

  it('an idempotent replay start does not open a second trace', async () => {
    const { sink, traced } = tracedLifecycle();
    await traced.start({ contextRef: 'c' }, { agentId: 'a', idempotencyKey: 'k' });
    await traced.start({ contextRef: 'c' }, { agentId: 'a', idempotencyKey: 'k' });
    expect(sink.events.filter((e) => e.kind === 'run_started')).toHaveLength(1);
  });
  it('metadata capture records only allow-listed fields: no prompt, tool input, tool output or streamed text', async () => {
    const { sink, traced } = tracedLifecycle('metadata');
    const { run } = await traced.start({ contextRef: 'chat-9' }, { agentId: 'claude' });
    traced.noteRunInput({ runId: run.id, input: 'SECRET-PROMPT' });
    const emit = (data: Record<string, unknown>) => traced.emit({ runId: run.id, input: { event: 'agent', data: data as never } });
    await emit({ type: 'status', label: 'starting_model', model: 'claude-sonnet-4-5' });
    await emit({ type: 'tool_use', id: 't1', name: 'content_post_create', input: { body: 'SECRET-INPUT' } });
    await emit({ type: 'tool_result', toolUseId: 't1', content: 'SECRET-OUTPUT', isError: false });
    await emit({ type: 'text_delta', delta: 'SECRET-ANSWER' });
    await traced.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });

    expect(sink.events.map((e) => e.kind)).toContain('run_finished');
    expect(JSON.stringify(sink.events)).not.toMatch(/SECRET/);
  });
});

it.each([
  { status: 'failed', code: 137, signal: null, expected: 'AGENT_EXIT_137' },
  { status: 'failed', code: null, signal: 'SIGTERM', expected: 'AGENT_SIGNAL_SIGTERM' },
  { status: 'failed', code: 0, signal: null, expected: 'AGENT_TERMINATED_UNKNOWN' },
  { status: 'failed', code: null, signal: 'SIGPRIVATE', expected: 'AGENT_TERMINATED_UNKNOWN' },
  { status: 'cancelled', code: 137, signal: 'SIGTERM', expected: null },
  { status: 'succeeded', code: 0, signal: null, expected: null },
] as const)('records only observed failing process outcomes ($status, $code, $signal)', async ({ status, code, signal, expected }) => {
  const { traced, sink } = tracedLifecycle();
  const { run } = await traced.start({ contextRef: 'chat' }, { agentId: 'codex' });
  await traced.finish({ runId: run.id, status, code, signal, resumable: false });
  expect(sink.events.map(event => event.kind)).toEqual(['run_started', 'run_finished']);
  expect(sink.events.at(-1)).toMatchObject({
    // With no text and no known reason, the code is the only message there is.
    outcome: status, error: expected ? { message: expected === 'AGENT_TERMINATED_UNKNOWN' ? expected : 'run_error', code: expected, content: null } : null,
  });
  expect(JSON.stringify(sink.events)).not.toContain('SIGPRIVATE');
});

it('records a local failure without host tracing and passes evidence only to a full sink', async () => {
  const { traced, sink } = tracedLifecycle('full');
  const { run: { id: runId } } = await traced.start({ contextRef: 'chat' });
  await traced.emit({ runId, input: { event: 'stderr', data: { chunk: 'Budget exhausted' } } });
  await traced.finish({ runId, status: 'failed', code: 17, signal: null, resumable: false });
  const failure = { code: 'AGENT_EXIT_17', runId, exitCode: 17, stderrTail: 'Budget exhausted' };
  expect(traced.readFailureTrace?.({ runId })?.error?.failure).toEqual(failure);
  expect(sink.events.at(-1)).toMatchObject({ kind: 'run_finished', error: { failure } });
});

describe('default session id', () => {
  it.each([
    [JSON.stringify({ conversationId: 'chat-9', userMessage: { content: 'private words' } }), 'chat-9'],
    [JSON.stringify({ userMessage: { content: 'private words' } }), null],
  ])('records only the conversation id of a structured launch ref', async (contextRef, sessionId) => {
    const { sink, traced } = tracedLifecycle();
    const { run } = await traced.start({ contextRef }, { agentId: 'claude' });
    await traced.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
    expect(sink.events[0]).toMatchObject({ sessionId });
  });
});

it('records a driver cleanup cancellation as a watchdog failure without an HTTP status', async () => {
  vi.useFakeTimers();
  try {
    const { traced, sink } = tracedLifecycle();
    const { run: { id: runId } } = await traced.start({ contextRef: 'chat' }, { inactivityTimeoutMs: 10 });
    traced.onCancelRequested({ runId, listener: () => {
      void traced.finish({ runId, status: 'cancelled', code: null, signal: 'SIGTERM', resumable: true }, { sessionRef: 'thread-1' });
    } });
    await vi.advanceTimersByTimeAsync(10);
    expect(await traced.get({ runId })).toMatchObject({ state: 'failed', failure: {
      code: 'RUN_INACTIVITY_TIMEOUT', nativeEventType: 'inactivity-watchdog', nativeThreadId: 'thread-1',
    } });
    const finished = sink.events.find(event => event.kind === 'run_finished');
    expect(finished).toMatchObject({ outcome: 'failed', error: { failure: {
      code: 'RUN_INACTIVITY_TIMEOUT', nativeEventType: 'inactivity-watchdog', nativeThreadId: 'thread-1',
    } } });
    expect(finished?.error?.failure).not.toHaveProperty('status');
  } finally {
    vi.useRealTimers();
  }
});

it('keeps native failure and child-thread facts in the committed trace and hides protected text', async () => {
  const sink = createRecordingAiTraceSink();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { readExactSecrets: () => ['private-thread', 'sensitive-detail'] });
  const traced = withAiTracing({ lifecycle, sink }, { capture: 'full' });
  const { run: { id: runId } } = await traced.start({ contextRef: 'chat' });
  await traced.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 't', name: 'delegate', input: {} } } });
  await traced.emit({ runId, input: { event: 'agent', data: { type: 'tool_result', toolUseId: 't', content: '',
    childThreads: [{ threadId: 'child-1', status: 'errored' }, { threadId: 'private-thread' }] } } });
  await traced.emit({ runId, input: { event: 'error', data: {
    message: 'Connection ended', failure: { code: 'AGENT_EXECUTION_FAILED', nativeEventType: 'turn.failed',
      nativeThreadId: 'parent-1', nativeEventText: 'Connection ended: sensitive-detail' },
  } } });
  await traced.finish({ runId, status: 'failed', code: 1, signal: null, resumable: false });
  expect(sink.events.find(event => event.kind === 'tool_call')).toMatchObject({ childThreads: [{ threadId: 'child-1', status: 'errored' }] });
  expect(sink.events.at(-1)).toMatchObject({ error: { failure: {
    nativeEventType: 'turn.failed', nativeThreadId: 'parent-1', nativeEventText: expect.stringContaining('Connection ended: [REDACTED:'),
  } } });
  expect(JSON.stringify(sink.events)).not.toMatch(/private-thread|sensitive-detail/);
});

it('keeps each native child failure in the trace after translation and exact masking', async () => {
  const { translateToolResultEvent } = await import('../agent-executor/event-translation.js');
  const result = translateToolResultEvent({ rawEvent: { toolUseId: 'call', isError: true, content: '',
    childThreads: [{ threadId: 'one', status: 'errored', nativeEventType: 'item.completed', nativeEventText: 'failed sensitive-detail' }] } });
  if (result.kind !== 'agent') throw new Error('Missing translated result');
  const sink = createRecordingAiTraceSink();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { readExactSecrets: () => ['sensitive-detail'] });
  const traced = withAiTracing({ lifecycle, sink }, { capture: 'full' });
  const { run: { id: runId } } = await traced.start({ contextRef: 'chat' });
  await traced.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 'call', name: 'wait', input: {} } } });
  await traced.emit({ runId, input: { event: 'agent', data: result.payload } });
  await traced.finish({ runId, status: 'failed', code: 1, signal: null, resumable: false });
  expect(sink.events.find(event => event.kind === 'tool_call')).toMatchObject({ childThreads: [
    { threadId: 'one', nativeEventType: 'item.completed', nativeEventText: expect.stringContaining('failed [REDACTED:') },
  ] });
  expect(JSON.stringify(sink.events)).not.toContain('sensitive-detail');
});
