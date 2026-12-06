import type { ChildProcess } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createStartupTrace, type StartupTrace } from '@jini-ai/core/contracts/runtime';
import type { CreateAgentExecutorOptions } from './contracts.js';

export function traceAgentLaunch<T>({ runId, options, work }: {
  runId: string; options: Pick<CreateAgentExecutorOptions, 'startupSpanSink' | 'startupNowMs'>;
  work: (trace?: StartupTrace) => Promise<T>;
}, _optional: Record<string, never> = {}): Promise<T> {
  const { startupSpanSink, startupNowMs = () => performance.now() } = options;
  if (!startupSpanSink) return work();
  const emit = createStartupTrace({ runId, nowMs: startupNowMs, sink: startupSpanSink });
  const trace = onceComplete({ emit });
  trace({ name: 'run.start', phase: 'point' });
  return work(trace).catch((error: unknown) => {
    trace({ name: 'run.complete', phase: 'point' });
    throw error;
  });
}

function onceComplete({ emit }: { emit: StartupTrace }, _optional: Record<string, never> = {}): StartupTrace {
  let completed = false;
  return mark => {
    // An async spawn error can reject launch and subsequently close the child.
    if (mark.name === 'run.complete') {
      if (completed) return;
      completed = true;
    }
    emit(mark);
  };
}

/** Register synchronously with spawn, before a fast child starts producing stdout. */
export function measureChildSpawn<Result extends { kind: 'error' } | { kind: 'ok'; child: ChildProcess }>(
  { spawn, trace }: { spawn: () => Result; trace: StartupTrace | undefined }, _optional: Record<string, never> = {},
): Result {
  trace?.({ name: 'process.spawn', phase: 'start' });
  const result = spawn();
  if (!trace) return result;
  if (result.kind === 'error') trace({ name: 'process.spawn', phase: 'end' });
  else observeConfirmation({ child: result.child, trace });
  return result;
}

function observeConfirmation({ child, trace }: { child: ChildProcess; trace: StartupTrace }, _optional: Record<string, never> = {}): void {
  const confirmed = (): void => {
    child.off('spawn', confirmed);
    child.off('error', confirmed);
    trace({ name: 'process.spawn', phase: 'end' });
  };
  child.once('spawn', confirmed);
  child.once('error', confirmed);
}
