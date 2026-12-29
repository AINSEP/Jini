import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createAiTraceRecorder } from '@jini-ai/core/contracts/ai-trace';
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
  let now = at;
  const run = createAiTraceRecorder({ sink: recorder.aiTraceSink, runId: 'fixture-run', agentId: 'codex' }, {
    traceId: AI_TRACE, provider: 'codex', model: 'fixture-model', now: () => now,
  });
  run.start({});
  run.observe({ type: 'status', label: 'requesting' });
  now = at + 15;
  run.observe({ type: 'text_delta', delta: 'fixture reply' });
  now = at + 20;
  run.observe({ type: 'tool_use', id: 'call-1', name: 'inspect_status', input: {} });
  now = at + 30;
  run.observe({ type: 'tool_result', toolUseId: 'call-1', isError: true, errorMessage: 'Fixture tool failure' });
  now = at + 60;
  run.observe({ type: 'usage', usage: { input_tokens: 29, output_tokens: 4, cache_read_input_tokens: 11, cache_creation_input_tokens: 0 } });
  run.observe({ type: 'end', reason: 'stop' });
  run.finish({ outcome: 'succeeded' });
}
