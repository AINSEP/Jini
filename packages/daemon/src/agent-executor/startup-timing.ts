import type { ChildProcess } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createStartupTrace, type StartupTrace } from '@jini-ai/core/contracts/runtime';
import type { RunAgentPayload } from '@jini-ai/protocol';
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

const RESPONSE_POINTS = new Set(['stream.first-tool', 'stream.first-text', 'stream.turn-completed']);
// An async spawn error can reject launch and subsequently close the child.
const ONE_SHOT_POINTS = new Set([...RESPONSE_POINTS, 'stream.first-stdout', 'run.complete']);

function onceComplete({ emit }: { emit: StartupTrace }, _optional: Record<string, never> = {}): StartupTrace {
  const seen = new Set<string>();
  let waiting = false;
  const stopWait = () => {
    if (!waiting) return;
    waiting = false;
    emit({ name: 'stream.provider-wait', phase: 'end' });
  };
  const markCompletion = () => {
    stopWait();
    // Emit terminal absence once, only for protocols that promised terminal evidence.
    if (seen.has('stream.terminal-expected') && !seen.has('stream.turn-completed')) {
      emit({ name: 'stream.terminal-missing', phase: 'point' });
    }
  };
  return mark => {
    // The expected marker is internal metadata. Emit only when the child closes without its terminal event.
    if (mark.name === 'stream.terminal-expected') { seen.add(mark.name); return; }
    if (mark.name === 'stream.provider-wait' && mark.phase === 'start') waiting = true;
    if (ONE_SHOT_POINTS.has(mark.name)) {
      if (seen.has(mark.name)) return;
      seen.add(mark.name);
    }
    if (mark.name === 'run.complete') markCompletion();
    emit(mark);
    if (RESPONSE_POINTS.has(mark.name)) stopWait();
  };
}

/** First provider text or tool activity is distinct from CLI startup/status chatter. */
export function observeStartupPayload({ trace, payload }: { trace?: StartupTrace | undefined; payload: RunAgentPayload }, _options = {}): void {
  if (!trace) return;
  if (payload.type === 'text_delta' && payload.delta) trace({ name: 'stream.first-text', phase: 'point' });
  if (payload.type === 'tool_use') trace({ name: 'stream.first-tool', phase: 'point' });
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
    close();
    trace({ name: 'stream.provider-wait', phase: 'start' });
  };
  function close(): void {
    child.off('spawn', confirmed);
    child.off('error', close);
    trace({ name: 'process.spawn', phase: 'end' });
  }
  child.once('spawn', confirmed);
  child.once('error', close);
}
