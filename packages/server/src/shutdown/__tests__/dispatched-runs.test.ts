import { describe, expect, it, vi } from 'vitest';
import { createInMemoryEventLog, createRunLifecycle, type AgentExecutor } from '@jini-ai/daemon';
import { createDispatchedRuns } from '../dispatched-runs.js';

/** A real lifecycle behind a stand-in executor whose CLI only does what `onCancel` says. */
async function dispatchedRun({ onCancel }: { onCancel: 'exits' | 'ignores' }) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const runs = createDispatchedRuns({ lifecycle });
  const executor = runs.track({ executor: {
    async run({ runId }: { runId: string }): Promise<void> {
      runs.lifecycle.onCancelRequested({ runId, listener: () => {
        if (onCancel === 'ignores') return;
        setImmediate(() => void runs.lifecycle.finish({ runId, status: 'cancelled', code: null, signal: 'SIGTERM', resumable: false }));
      } });
    },
  } as unknown as AgentExecutor });
  const { run } = await lifecycle.start({ contextRef: 'shutdown' });
  await executor.run({ runId: run.id, agentId: 'stub', prompt: 'work', cwd: '/' });
  return { lifecycle, runs, runId: run.id };
}

describe('createDispatchedRuns', () => {
  it('stops a run the executor holds and records it as failed and resumable', async () => {
    const { lifecycle, runs, runId } = await dispatchedRun({ onCancel: 'exits' });

    await runs.end({ signal: AbortSignal.timeout(5_000) });

    expect(await lifecycle.get({ runId })).toMatchObject({ state: 'failed' });
    expect(await lifecycle.resume({ runId })).toMatchObject({ resumed: true });
  });

  it('neither waits for nor ends a run no executor was handed', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const runs = createDispatchedRuns({ lifecycle });
    const { run } = await lifecycle.start({ contextRef: 'no-driver' });

    // The signal never aborts, so this resolves only if nothing is waited for.
    await runs.end({ signal: new AbortController().signal });

    expect(await lifecycle.get({ runId: run.id })).toMatchObject({ state: 'running' });
  });

  it.each(['external finish', 'dispatch rejection'] as const)('forgets a dispatch after %s', async (outcome) => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const get = vi.spyOn(lifecycle, 'get');
    const runs = createDispatchedRuns({ lifecycle });
    const error = new Error('Could not dispatch');
    const executor = runs.track({ executor: {
      async run(): Promise<void> {
        if (outcome === 'dispatch rejection') throw error;
      },
    } as unknown as AgentExecutor });
    const { run } = await lifecycle.start({ contextRef: 'shutdown' });
    const dispatch = executor.run({ runId: run.id, agentId: 'stub', prompt: 'work', cwd: '/' });
    if (outcome === 'dispatch rejection') {
      await expect(dispatch).rejects.toBe(error);
    } else {
      await dispatch;
      await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    await runs.end({ signal: AbortSignal.abort() });
    expect(get).not.toHaveBeenCalled();
  });

  it('records a run that has not stopped by the deadline without waiting further', async () => {
    const { lifecycle, runs, runId } = await dispatchedRun({ onCancel: 'ignores' });

    await runs.end({ signal: AbortSignal.timeout(20) });

    expect(await lifecycle.get({ runId })).toMatchObject({ state: 'failed' });
    expect(await lifecycle.resume({ runId })).toMatchObject({ resumed: true });
  });
});

it('still records shutdown at the deadline when a stop callback throws', async () => {
  const { lifecycle, runs, runId } = await dispatchedRun({ onCancel: 'ignores' });
  const error = new Error('Stop failed');
  lifecycle.onCancelRequested({ runId, listener: () => { throw error; } });
  await expect(runs.end({ signal: AbortSignal.abort() })).rejects.toBe(error);
  expect(await lifecycle.get({ runId })).toMatchObject({ state: 'failed' });
  expect(await lifecycle.resume({ runId })).toMatchObject({ resumed: true });
});
