import { describe, expect, it } from 'vitest';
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
    expect(sink.events.at(-1)).toMatchObject({ outcome: 'failed', error: { message: 'run_error', content: { chars: 14 } } });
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

it('finishes the previous process trace once when rehydration commits an abandoned run', async () => {
  const eventLog = createInMemoryEventLog({});
  const sink = createRecordingAiTraceSink();
  const first = withAiTracing({ lifecycle: createRunLifecycle({ eventLog }), sink });
  const { run } = await first.start({ contextRef: 'unfinished' }, { agentId: 'codex' });
  await first.emit({ runId: run.id, input: { event: 'agent', data: { type: 'tool_use', id: 'call', name: 'page.read', input: {} } } });
  await first.emit({ runId: run.id, input: { event: 'agent', data: { type: 'tool_result', toolUseId: 'call', content: 'refused', isError: true } } });
  first.dispose();
  const next = withAiTracing({ lifecycle: createRunLifecycle({ eventLog }, { onInternalError: () => {} }), sink });
  await next.rehydrate({});
  await next.rehydrate({});
  expect(sink.events.filter(e => e.kind === 'run_started')).toHaveLength(1);
  expect(sink.events.filter(e => e.kind === 'run_finished')).toEqual([expect.objectContaining({
    traceId: run.id, outcome: 'failed', at: (await next.get({ runId: run.id }))!.endedAt,
    totals: expect.objectContaining({ toolErrors: 1 }),
  })]);
});
