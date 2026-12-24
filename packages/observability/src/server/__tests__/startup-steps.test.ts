import { createNoopObservabilityPort, type FinishedOperation } from '@jini-ai/core/contracts/observability';
import { expect, it, vi } from 'vitest';
import { createStartupStepRecorder } from '../startup-steps.js';

it('pairs stages by name under the run trace and forgets the run when it completes', () => {
  const saved: FinishedOperation[] = [];
  const port = { ...createNoopObservabilityPort({}), recordFinished: (operation: FinishedOperation) => { saved.push(operation); } };
  const now = vi.fn(() => 5_000);
  const sink = createStartupStepRecorder({ port, now });
  sink({ runId: 'r', name: 'run.start', phase: 'point', elapsedMs: 0 });
  sink({ runId: 'r', name: 'process.spawn', phase: 'start', elapsedMs: 10 });
  sink({ runId: 'r', name: 'process.spawn', phase: 'end', elapsedMs: 40 });
  sink({ runId: 'r', name: 'mcp.initialize', phase: 'start', elapsedMs: 45 });
  sink({ runId: 'r', name: 'run.complete', phase: 'point', elapsedMs: 90 });
  sink({ runId: 'r', name: 'stream.first-text', phase: 'point', elapsedMs: 95 });
  expect(saved.map(({ name, traceId, startedAt, durationMs, outcome }) => [name, traceId, startedAt, durationMs, outcome])).toEqual([
    ['run.start', 'r', 5_000, 0, 'ok'], ['process.spawn', 'r', 5_010, 30, 'ok'], ['run.complete', 'r', 5_090, 0, 'ok'],
    ['mcp.initialize', 'r', 5_045, 45, 'unfinished'],
  ]);
  expect(now).toHaveBeenCalledTimes(1);
});
