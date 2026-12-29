/**
 * Ends the runs this kernel handed to its own executor before the process goes away. Without it a
 * one-shot agent CLI keeps working after `stop()`, until the process itself exits.
 */
import type { AgentExecutor, RunLifecycle } from '@jini-ai/daemon';
import { isTerminalRunState } from '@jini-ai/protocol';

export interface DispatchedRuns {
  /** The lifecycle the executor must report through, so a run ended by shutdown is recorded as one. */
  readonly lifecycle: RunLifecycle;
  /** Remember every run handed to `executor`; after {@link DispatchedRuns.end} none is handed on. */
  track(input: { executor: AgentExecutor }): AgentExecutor;
  /**
   * Stop every tracked run that is still going and wait for its executor to report it. A run that
   * has not reported when `signal` aborts is recorded as ended without waiting further. Runs no
   * executor was handed (another driver's, or none) are left alone and never waited for.
   */
  end(input: { signal: AbortSignal }): Promise<void>;
}

async function isLive(lifecycle: RunLifecycle, runId: string): Promise<boolean> {
  const run = await lifecycle.get({ runId });
  return run !== undefined && !isTerminalRunState({ state: run.state });
}

/** A stop someone already asked for keeps its own outcome; `cancel` replays it to a new listener. */
function cancelAlreadyRequested(lifecycle: RunLifecycle, runId: string): boolean {
  let requested = false;
  lifecycle.onCancelRequested({ runId, listener: () => { requested = true; } })();
  return requested;
}

async function waitForExit({ lifecycle, reporting }: { lifecycle: RunLifecycle; reporting: RunLifecycle }, runId: string, signal: AbortSignal): Promise<void> {
  try {
    await lifecycle.waitForTerminal({ runId }, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
    await reporting.finish({ runId, status: 'cancelled', code: null, signal: null, resumable: false });
  }
}

export function createDispatchedRuns({ lifecycle }: { lifecycle: RunLifecycle }): DispatchedRuns {
  const tracked = new Map<string, AbortController>();
  const stoppedByShutdown = new Set<string>();
  let ending = false;

  // The same record a restart writes for a run it finds unfinished: failed, and safe to resume.
  const record: RunLifecycle['finish'] = (required, optional = {}) => {
    if (!stoppedByShutdown.has(required.runId) || required.status === 'succeeded') return lifecycle.finish(required, optional);
    return lifecycle.finish(
      { runId: required.runId, status: 'failed', code: null, signal: null, resumable: true },
      {
        ...(optional.sessionRef === undefined ? {} : { sessionRef: optional.sessionRef }),
        failure: {
          code: 'RUN_HOST_SHUTDOWN', nativeEventType: 'host-shutdown', nativeEventText: 'daemon shutdown',
          ...(optional.sessionRef === undefined ? {} : { nativeThreadId: optional.sessionRef }),
        },
      },
    );
  };
  const reporting: RunLifecycle = { ...lifecycle, finish: record };

  function forget(runId: string, watch: AbortController): void {
    if (tracked.get(runId) !== watch) return;
    tracked.delete(runId);
    stoppedByShutdown.delete(runId);
    watch.abort();
  }

  function watchTerminal(runId: string, watch: AbortController): void {
    const forgetRun = () => forget(runId, watch);
    void lifecycle.waitForTerminal({ runId }, { signal: watch.signal }).then(forgetRun, forgetRun);
  }

  async function endRun(runId: string, signal: AbortSignal): Promise<void> {
    try {
      await stopRun(runId, signal);
    } finally {
      stoppedByShutdown.delete(runId);
    }
  }

  async function stopRun(runId: string, signal: AbortSignal): Promise<void> {
    if (!(await isLive(lifecycle, runId))) return;
    try {
      if (!cancelAlreadyRequested(lifecycle, runId)) {
        stoppedByShutdown.add(runId);
        await lifecycle.cancel({ runId, reason: 'daemon shutdown' });
      }
    } finally {
      // A stop listener can throw after cancellation is recorded. Keep the deadline in force.
      await waitForExit({ lifecycle, reporting }, runId, signal);
    }
  }

  return {
    lifecycle: reporting,
    track: ({ executor }) => ({
      ...executor,
      async run(required, optional = {}): Promise<void> {
        // A run that reaches the executor during shutdown is ended at once instead of being started.
        if (ending) return endRun(required.runId, AbortSignal.abort());
        const { runId } = required;
        if (tracked.has(runId)) return executor.run(required, optional);
        const watch = new AbortController();
        tracked.set(runId, watch);
        watchTerminal(runId, watch);
        try {
          await executor.run(required, optional);
        } catch (error) {
          forget(runId, watch);
          throw error;
        }
      },
    }),
    async end({ signal }): Promise<void> {
      ending = true;
      const results = await Promise.allSettled(Array.from(tracked.keys(), runId => endRun(runId, signal)));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    },
  };
}
