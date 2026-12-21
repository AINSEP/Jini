import { expect, it, vi } from 'vitest';
import { createAiTraceRecorder, createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createDefaultLocalObservability } from '../default.js';

vi.mock('node:module', async importOriginal => {
  const module = await importOriginal<typeof import('node:module')>();
  return {
    ...module,
    createRequire: (from: string) => (name: string) => {
      if (name === 'better-sqlite3') throw new Error('Simulated missing optional dependency');
      return module.createRequire(from)(name);
    },
  };
});

it('reports the unavailable driver once and continues with both extra sinks', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const end = vi.fn();
    const ai = createRecordingAiTraceSink({});
    const local = createDefaultLocalObservability({ appName: 'test', dataDir: '.' }, {
      extraSinks: [{ ...createNoopObservabilityPort({}), trackOperation: () => ({ end, run: work => work() }) }],
      aiTraceSinks: [ai],
    });
    await local.tracker.trace({ name: 'studio.publish', run: () => undefined });
    createAiTraceRecorder({ sink: local.aiTraceSink, runId: 'fallback-run', agentId: 'test' }).start({});
    await local.close();
    expect(end).toHaveBeenCalledOnce();
    expect(ai.events).toEqual([expect.objectContaining({ kind: 'run_started', runId: 'fallback-run' })]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^OBSERVABILITY_SQLITE_UNAVAILABLE: .*better-sqlite3/));
  } finally { warn.mockRestore(); }
});
