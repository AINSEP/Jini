import { createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { describe, expect, it, vi } from 'vitest';
import { withAiTracing } from '../ai-trace-lifecycle.js';
import { createInMemoryEventLog, type EventLog } from '../event-log.js';
import { createRunLifecycle } from '../run-lifecycle.js';

const failure = { status: 'failed', code: 1, signal: null, resumable: true } as const;
const success = { status: 'succeeded', code: 0, signal: null, resumable: false } as const;
const traceIdPattern = /^(?!0{32}$)[a-f0-9]{32}$/;
const spanIdPattern = /^(?!0{16}$)[a-f0-9]{16}$/;

function traceFixture({ eventLog }: { eventLog: EventLog }, { maxTerminalRuns = 100 }: { maxTerminalRuns?: number } = {}) {
  const sink = createRecordingAiTraceSink({});
  const lifecycle = createRunLifecycle({ eventLog }, { maxTerminalRuns, slowRunThresholdMs: null });
  const traced = withAiTracing({ lifecycle, sink }, { capture: 'full' });
  return { lifecycle, traced, sink };
}

describe('AI trace continuation', () => {
  it('opens fresh segments linked to the original after eviction and restart', async () => {
    const eventLog = createInMemoryEventLog({}, { maxRuns: null, terminalRetentionMs: null });
    const original = traceFixture({ eventLog }, { maxTerminalRuns: 1 });
    const { run: { id: runId } } = await original.traced.start({ contextRef: 'session' }, { agentId: 'cli', runId: 'durable-run' });
    const root = original.sink.events.find(event => event.kind === 'run_started')!;
    expect(root.traceId).toMatch(traceIdPattern);
    expect(root.spanId).toMatch(spanIdPattern);
    await original.traced.finish({ runId, ...failure });
    const other = await original.lifecycle.start({ contextRef: 'other' });
    await original.lifecycle.finish({ runId: other.run.id, ...success });
    expect(await original.traced.get({ runId })).toBeUndefined();

    const resumes = await Promise.all([original.traced.resume({ runId }), original.traced.resume({ runId })]);
    expect(resumes.map(result => result.resumed)).toEqual([true, false]);
    const [first] = original.sink.events.filter(event => event.kind === 'run_started' && event.traceId !== root.traceId);
    expect(first).toMatchObject({
      traceId: expect.stringMatching(traceIdPattern), runId, sessionId: 'session', agentId: 'cli',
      link: { traceId: root.traceId, spanId: root.spanId }, attributes: { runId, resumeSeq: 1 },
    });
    original.traced.dispose();

    const restarted = traceFixture({ eventLog });
    try {
      await restarted.traced.rehydrate({});
      expect(await restarted.traced.get({ runId })).toMatchObject({ state: 'failed' });
      expect(await restarted.traced.resume({ runId })).toMatchObject({ resumed: true });
      const second = restarted.sink.events[0]!;
      expect(second).toMatchObject({ kind: 'run_started', traceId: expect.stringMatching(traceIdPattern), runId,
        link: { traceId: root.traceId, spanId: root.spanId }, attributes: { runId, resumeSeq: 2 },
      });
      expect(second.traceId).not.toBe(root.traceId);
      expect(second.traceId).not.toBe(first!.traceId);
      await restarted.traced.finish({ runId, ...success });
      await restarted.traced.finish({ runId, ...success });
      expect(await restarted.traced.resume({ runId })).toMatchObject({ resumed: false });
      await vi.waitFor(() => expect(restarted.sink.events).toMatchObject([
        { kind: 'run_started', traceId: second.traceId },
        { kind: 'run_finished', traceId: second.traceId, outcome: 'succeeded' },
      ]));
    } finally {
      restarted.traced.dispose();
    }
  });

  it('replays public events without checkpoints and records only new output in the continuation', async () => {
    const eventLog = createInMemoryEventLog({});
    const { traced, sink } = traceFixture({ eventLog });
    const { run: { id: runId } } = await traced.start({ contextRef: 'session' });
    const emit = (required: { delta: string }) => traced.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', ...required } } });
    try {
      await emit({ delta: 'before' });
      await traced.finish({ runId, ...failure });
      await traced.resume({ runId });
      await emit({ delta: 'after' });
      await traced.finish({ runId, ...success });
      const received = vi.fn();
      await traced.stream({ runId, onEvent: received });
      expect(received.mock.calls.map(([event]) => event.kind)).toEqual(['start', 'agent', 'end', 'agent', 'end']);
      for (const [event] of received.mock.calls) expect(event.payload).not.toHaveProperty('aiTraceCheckpoint');
      const turns = sink.events.filter(event => event.kind === 'model_turn');
      expect(turns.map(turn => turn.output?.text)).toEqual(['before', 'after']);
      expect(sink.events.filter(event => event.kind === 'run_finished').map(event => event.outcome)).toEqual(['failed', 'succeeded']);
    } finally {
      traced.dispose();
    }
  });

  it('keeps a failed checkpoint write retryable without consuming a continuation number', async () => {
    const eventLog = createInMemoryEventLog({});
    const { traced, sink } = traceFixture({ eventLog });
    const { run: { id: runId } } = await traced.start({ contextRef: 'session' });
    try {
      await traced.finish({ runId, ...failure });
      vi.spyOn(eventLog, 'append').mockRejectedValueOnce(new Error('storage unavailable'));
      await expect(traced.resume({ runId })).rejects.toThrow('storage unavailable');
      expect(await traced.get({ runId })).toMatchObject({ state: 'failed' });
      expect(sink.events.filter(event => event.kind === 'run_started')).toHaveLength(1);
      await expect(traced.resume({ runId })).resolves.toMatchObject({ resumed: true });
      expect(sink.events.at(-1)).toMatchObject({ kind: 'run_started', attributes: { runId, resumeSeq: 1 } });
      await traced.finish({ runId, ...success });
    } finally {
      traced.dispose();
    }
  });
});
