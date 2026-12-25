import { describe, expect, it } from 'vitest';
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

  it('records a run that has not stopped by the deadline without waiting further', async () => {
    const { lifecycle, runs, runId } = await dispatchedRun({ onCancel: 'ignores' });

    await runs.end({ signal: AbortSignal.timeout(20) });

    expect(await lifecycle.get({ runId })).toMatchObject({ state: 'failed' });
    expect(await lifecycle.resume({ runId })).toMatchObject({ resumed: true });
  });
});
