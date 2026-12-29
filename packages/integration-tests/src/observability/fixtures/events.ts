import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ObservabilityRecorder } from '@jini-ai/observability/server';

export const AI_TRACE = '529eabd528aa40529bb750967c740e31';
export const AGENT_CRASH = 'fixture-agent-crash';
const DAY = 86_400_000;

export function recordRangeExamples(recorder: ObservabilityRecorder, now: number): void {
  const examples = [
    [0, 'current'], [2 * 3_600_000, 'two-hours'], [2 * DAY, 'two-days'],
    [10 * DAY, 'ten-days'], [40 * DAY, 'forty-days'],
  ] as const;
  for (const [age, name] of examples) {
    recorder.observability.recordFinished!({
      kind: 'fixture.range', name, startedAt: now - age, durationMs: 12, outcome: 'ok', failed: false,
    });
  }
}

export function recordReleaseExample(recorder: ObservabilityRecorder, at: number, durationMs: number): void {
  recorder.observability.recordFinished!({
    kind: 'fixture.release', name: 'render', startedAt: at, durationMs, outcome: 'ok', failed: false,
  });
}

export async function runJobs(recorder: ObservabilityRecorder): Promise<void> {
  for (const state of ['succeeded', 'failed'] as const) {
    const startedAt = Date.now();
    const job = { kind: 'job_run', jobId: state, name: 'index', queue: 'maintenance', attempt: 1,
      maxAttempts: 1, enqueuedAt: startedAt, startedAt, errorCode: null } as const;
    recorder.record({ ...job, at: startedAt, endedAt: null, state: 'running' });
    const result = await Promise.resolve().then(() => {
      if (state === 'failed') throw new Error('Fixture job failure');
      return null;
    }).catch(async (error: unknown) => {
      await recorder.observability.reportError({ error, context: { operation: 'job index', origin: 'job' } });
      return 'index_failed';
    });
    const endedAt = Date.now();
    recorder.record({ ...job, at: endedAt, endedAt, state, errorCode: result });
  }
}

export async function crashAgent(recorder: ObservabilityRecorder): Promise<void> {
  const agent = spawn(process.execPath, ['-e', 'throw new Error("Fixture agent crash")'], { stdio: 'ignore' });
  const [exitCode, signal] = await once(agent, 'exit') as [number | null, string | null];
  if (exitCode === 0) throw new Error('Fixture agent exited cleanly');
  recorder.record({ kind: 'process_crash', crashId: AGENT_CRASH, at: Date.now(), role: 'cli-child',
    launchId: null, appVersion: '2.0.0', reason: signal ?? 'nonzero_exit', exitCode });
}

export function runAi(recorder: ObservabilityRecorder, at: number): void {
  const sink = recorder.aiTraceSink;
  const traceId = AI_TRACE;
  sink.record({ kind: 'run_started', traceId, at, runId: 'fixture-run', agentId: 'codex',
    provider: 'codex', model: 'fixture-model', sessionId: null, input: null, tags: [] });
  sink.record({ kind: 'model_turn', traceId, turnId: 'turn-1', index: 0, startedAt: at,
    endedAt: at + 60, model: 'fixture-model', input: null, output: null, reasoning: null,
    usage: { inputTokens: 29, outputTokens: 4, cacheReadTokens: 11, cacheWriteTokens: 0, reasoningTokens: null },
    costUsd: null, costSource: null, ttftMs: 15, stopReason: null, error: null });
  sink.record({ kind: 'tool_call', traceId, toolCallId: 'call-1', turnId: 'turn-1', name: 'inspect_status',
    input: null, output: null, isError: true, errorClass: 'execution', errorText: 'Fixture tool failure',
    startedAt: at + 20, endedAt: at + 30 });
  sink.record({ kind: 'run_finished', traceId, at: at + 60, outcome: 'succeeded', error: null,
    totals: { turns: 1, toolCalls: 1, toolErrors: 1, inputTokens: 29, outputTokens: 4, costUsd: null } });
}
