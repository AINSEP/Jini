import { describe, expect, it, vi } from 'vitest';
import { createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { withAiTracing, type AiTracingOptions } from '../ai-trace-lifecycle.js';
import { createInMemoryEventLog } from '../event-log.js';
import { createRunLifecycle } from '../run-lifecycle.js';

function tracedLifecycle({ observability, onSinkError }: Pick<AiTracingOptions, 'observability' | 'onSinkError'>) {
  const sink = createRecordingAiTraceSink({});
  const eventLog = createInMemoryEventLog({}, { terminalRetentionMs: null, maxRuns: null });
  const lifecycle = createRunLifecycle({ eventLog }, { slowRunThresholdMs: null });
  return { sink, traced: withAiTracing({ lifecycle, sink }, { observability, ...(onSinkError ? { onSinkError } : {}) }) };
}

describe('withAiTracing request correlation', () => {
  it('correlates two runs with one host request while each run keeps its trace ID', async () => {
    const parentTrace = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
    const activeTraceIds = vi.fn(() => parentTrace);
    const { sink, traced } = tracedLifecycle({ observability: { activeTraceIds } });
    try {
      const first = await traced.start({ contextRef: 'chat-1' }, { agentId: 'claude' });
      const second = await traced.start({ contextRef: 'chat-2' }, { agentId: 'claude' });
      expect(first.run.id).not.toBe(second.run.id);
      expect(sink.events).toMatchObject([
        { kind: 'run_started', traceId: first.run.id, parentTrace },
        { kind: 'run_started', traceId: second.run.id, parentTrace },
      ]);
      expect(activeTraceIds).toHaveBeenCalledTimes(2);
    } finally {
      traced.dispose();
    }
  });

  it.each([undefined, { activeTraceIds: () => undefined }])('omits the correlation field without an active request', async (observability) => {
    const { sink, traced } = tracedLifecycle({ observability });
    try {
      await traced.start({ contextRef: 'chat-1' });
      expect(sink.events[0]).toMatchObject({ kind: 'run_started' });
      expect(sink.events[0]).not.toHaveProperty('parentTrace');
    } finally {
      traced.dispose();
    }
  });

  it('records the run even when the host trace reader throws', async () => {
    const failure = new Error('trace reader failed');
    const onSinkError = vi.fn();
    const { sink, traced } = tracedLifecycle({ observability: { activeTraceIds: () => { throw failure; } }, onSinkError });
    try {
      const { run } = await traced.start({ contextRef: 'chat-1' });
      expect(sink.events[0]).toMatchObject({ kind: 'run_started', traceId: run.id });
      expect(onSinkError).toHaveBeenCalledWith(failure);
    } finally {
      traced.dispose();
    }
  });
});
