import type { ChildProcess } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createStartupTrace, type StartupSpan, type StartupTrace } from '@jini-ai/core/contracts/runtime';
import type { RunAgentPayload } from '@jini-ai/protocol';
import type { CreateAgentExecutorOptions } from './contracts.js';

function emitStartupTiming({ lifecycle, span }: { lifecycle: CreateAgentExecutorOptions['lifecycle']; span: StartupSpan }): void {
  const { runId, ...data } = span;
  // Finish already records the terminal event. A background catalog refresh may outlive the run.
  if (span.name === 'run.complete') return;
  try {
    void lifecycle.emit({ runId, input: { event: 'startup-timing', data } }).catch(() => {});
  } catch {
    // A host-supplied lifecycle can throw before returning a promise.
  }
}

type LaunchTimingOptions = Pick<CreateAgentExecutorOptions, 'lifecycle' | 'startupSpanSink' | 'startupNowMs'>;
type SelectStartupTrace = (input: { record: boolean }) => StartupTrace | undefined;

function createLaunchTiming({ runId, options }: { runId: string; options: LaunchTimingOptions }) {
  const { lifecycle, startupSpanSink, startupNowMs = () => performance.now() } = options;
  let recordToLog = false;
  let start: StartupSpan | undefined;
  const emit = createStartupTrace({ runId, nowMs: startupNowMs, sink: span => {
    if (span.name === 'run.start') start = span;
    if (recordToLog) emitStartupTiming({ lifecycle, span });
    startupSpanSink?.(span);
  } });
  const trace = onceComplete({ emit });
  const select: SelectStartupTrace = ({ record }) => {
    recordToLog = record;
    // Definition lookup finishes after run.start. Replay that mark with its original timestamp.
    if (record && start) emitStartupTiming({ lifecycle, span: start });
    return record || startupSpanSink ? trace : undefined;
  };
  trace({ name: 'run.start', phase: 'point' });
  return { trace, select };
}

export function traceAgentLaunch<T>({ runId, options, work }: {
  runId: string;
  options: LaunchTimingOptions;
  work: (select: SelectStartupTrace) => Promise<T>;
}, _optional: Record<string, never> = {}): Promise<T> {
  const { trace, select } = createLaunchTiming({ runId, options });
  return work(select).catch((error: unknown) => {
    trace({ name: 'run.complete', phase: 'point' });
    throw error;
  });
}

const RESPONSE_POINTS: ReadonlySet<string> = new Set(['stream.first-tool', 'stream.first-text', 'stream.turn-completed']);
// An async spawn error can reject launch and subsequently close the child.
const ONE_SHOT_POINTS: ReadonlySet<string> = new Set([...RESPONSE_POINTS, 'stream.first-stdout', 'run.complete']);

/** The two halves of the provider wait: the CLI starting up (spawn to first output), then the model
 * (first output to first response). `provider-wait` still covers both. */
function splitProviderWait({ emit }: { emit: StartupTrace }, _optional: Record<string, never> = {}) {
  let open: 'stream.cli-startup' | 'stream.model-wait' | undefined;
  const move = (next: typeof open): void => {
    if (open) emit({ name: open, phase: 'end' });
    open = next;
    if (next) emit({ name: next, phase: 'start' });
  };
  return {
    spawned: () => move('stream.cli-startup'),
    firstOutput: () => { if (open === 'stream.cli-startup') move('stream.model-wait'); },
    stop: () => move(undefined),
  };
}

function onceComplete({ emit }: { emit: StartupTrace }, _optional: Record<string, never> = {}): StartupTrace {
  const seen = new Set<string>();
  const halves = splitProviderWait({ emit });
  let waiting = false;
  const stopWait = () => {
    if (!waiting) return;
    waiting = false;
    halves.stop();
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
    if (ONE_SHOT_POINTS.has(mark.name)) {
      if (seen.has(mark.name)) return;
      seen.add(mark.name);
    }
    if (mark.name === 'run.complete') markCompletion();
    emit(mark);
    if (mark.name === 'stream.provider-wait' && mark.phase === 'start') {
      waiting = true;
      halves.spawned();
    }
    if (mark.name === 'stream.first-stdout') halves.firstOutput();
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
