import { stopManagedChild } from './managed-child-stop.js';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { rm } from 'node:fs/promises';
import type { ChildProcess } from 'node:child_process';
import type { TerminateChildTreeDeps, AgentCleanupFailurePhase, AgentCleanupFailureContext, ClassifyFailure, FailureClassificationContext } from './contracts.js';

/** Default sink when a host does not supply `onCleanupFailure`: still observable, never silent. Redacted per SEC-007 (a spawn/permission error can embed paths/host detail). */
export function defaultCleanupFailureSink(context: AgentCleanupFailureContext): void {
  createConsoleLogger({ prefix: '' }).error({ message: `[@jini-ai/daemon] agent-executor: process-tree cleanup failed for run "${context.runId}" (${context.phase}, pid=${context.pid})` }, { error: context.error });
}

/** Snapshot first, then stop the group before waiting for enumeration. */
async function stopProcessTree({ pid, processes, child }: {
  pid: number; processes: TerminateChildTreeDeps; child: ChildProcess;
}): Promise<readonly number[]> {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw new RangeError('Invalid child pid');
  const snapshots = processes.listProcessSnapshots();
  const [, table] = await Promise.all([stopManagedChild(child), snapshots]);
  const pids = processes.collectProcessTreePids({ processes: table, rootPids: [pid] });
  return (await processes.stopProcesses({ pids })).remainingPids;
}

/**
 * Reports a contained post-close failure through the host's sink, absorbing a throwing sink.
 *
 * A diagnostic sink is host code too, and the whole point of these callers is that nothing
 * between `'close'` and `finish()` can strand the run — a sink that throws must not reintroduce
 * exactly that. Same reasoning `run-lifecycle.ts`'s `handleInactivityTimeout` already applies to its
 * own `onInternalError`.
 */
export function reportPostCloseFailure({ onCleanupFailure, context }: { onCleanupFailure: (context: AgentCleanupFailureContext) => void; context: AgentCleanupFailureContext }, _optional = {}
): void {
  // If the sink fails, nothing further can be done from here, and the terminal transition below still must happen.
  void orFallback({ work: () => onCleanupFailure(context), step: 'Report agent cleanup failure', fallback: undefined });
}

type ChildIoStep = 'Handle agent process error' | 'Write agent input';

export function bindChildIoReporter(
  { logger, reporter }: { logger: Pick<Logger, 'warn'>; reporter?: Pick<ErrorReporter, 'record'> | undefined },
  _optional = {},
): (required: { runId: string; step: ChildIoStep; error: unknown }) => unknown {
  return ({ runId, step: label, error }) => {
    if (reporter) {
      return reporter.record({ error, step: label, operation: 'agent-executor.child-io' }, { attributes: { 'run.id': runId } });
    }
    return logger.warn({ message: `${label} (run ${runId})` }, { error });
  };
}

function isClosedPipe(error: NodeJS.ErrnoException): boolean {
  return error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED' || error.code === 'ERR_STREAM_WRITE_AFTER_END';
}

export function observeChildIo(
  { child, runId, reportIo }: { child: ChildProcess; runId: string; reportIo?: ReturnType<typeof bindChildIoReporter> | undefined },
  { waitForSpawn = false }: { waitForSpawn?: boolean } = {},
): () => void {
  let spawned = !waitForSpawn;
  if (waitForSpawn) child.once('spawn', () => { spawned = true; });
  const report = (step: ChildIoStep, error: unknown): void => {
    void orFallback({ work: () => reportIo?.({ runId, step, error }), step: 'Report agent process I/O', fallback: undefined });
  };
  // Safety net for any child-level 'error' event that fires after the
  // spawn-confirmation race (see waitForSpawnOrError) has already settled —
  // EventEmitter throws on an unheard 'error' otherwise. The real outcome
  // is still decided by 'close' below.
  const onError = (error: Error) => { if (spawned) report('Handle agent process error', error); };
  child.on('error', onError);
  // EPIPE-tolerant: a fast-exiting child that closes its stdin read end
  // before every queued write lands must not crash the host process with
  // an unhandled stream error — the real failure (if any) surfaces through
  // the 'close' handler below regardless.
  const onPipeError = (error: NodeJS.ErrnoException) => {
    if (spawned && !isClosedPipe(error)) report('Write agent input', error);
  };
  child.stdin?.on('error', onPipeError);
  return () => { child.off('error', onError); child.stdin?.off('error', onPipeError); };
}

/** The subset of a close handler's context the two post-close guards below need. */
interface PostCloseGuardContext {
  readonly runId: string;
  readonly child: ChildProcess;
  readonly cleanupStagedFiles: () => Promise<void>;
  readonly onCleanupFailure: (context: AgentCleanupFailureContext) => void;
}

/**
 * Removes this run's staged files, reporting rather than propagating a failure.
 *
 * Unguarded, a rejecting cleanup (EBUSY, a temp directory yanked out from under the daemon, a host
 * stager bug) escaped the `void (async () => …)()` wrapper in each close handler and took `finish()`
 * with it: the child was already gone, yet the run stayed `'running'` forever — unfinishable and
 * unresumable — and the rejection surfaced only as an unhandled promise. A leaked temp file is a real
 * problem, but it is strictly smaller than a permanently stranded run, and reporting it keeps it
 * visible.
 */
export async function cleanupStagedFilesSafely(ctx: PostCloseGuardContext): Promise<void> {
  try {
    await ctx.cleanupStagedFiles();
  } catch (error) {
    reportPostCloseFailure({ onCleanupFailure: ctx.onCleanupFailure, context: {
      runId: ctx.runId,
      phase: 'staged-file-cleanup',
      pid: ctx.child.pid,
      error,
    } });
  }
}

/**
 * Resolves `finish()`'s `resumable` flag from the host's classifier, falling back to `false` when the
 * classifier itself rejects.
 *
 * `classifyFailure` is host-supplied and may do real work (a keystore read, an HTTP call), so it can
 * fail for reasons unrelated to this run. `false` is the right fallback: it is already the answer for
 * every run with no classifier configured at all, so an unavailable classifier degrades to the
 * documented default rather than losing the run.
 */
export async function classifyFailureSafely({ ctx, classifyFailure, context }: { ctx: PostCloseGuardContext; classifyFailure: ClassifyFailure; context: FailureClassificationContext }, _optional = {}
): Promise<boolean> {
  try {
    return await classifyFailure(context);
  } catch (error) {
    reportPostCloseFailure({ onCleanupFailure: ctx.onCleanupFailure, context: {
      runId: ctx.runId,
      phase: 'failure-classification',
      pid: ctx.child.pid,
      error,
    } });
    return false;
  }
}

/** Stable, redacted diagnostic for a settled stop that left processes behind: never PIDs or process names. */
const SURVIVING_PROCESSES_MESSAGE = 'process tree stop settled with surviving processes';

/**
 * Enumerates `child`'s full descendant process tree and stops it (SIGTERM →
 * SIGKILL escalation, via the injected `stopProcesses` port).
 * @param deps - The process-snapshot/tree-collection/stop ports (the host's `AgentExecutorRuntimePorts.processes`, bound by the launcher).
 * @param child - The child whose descendant tree should be terminated.
 * The PIDs the stop port reported as still running after escalation (empty when nothing survived)
 * determine whether cleanup reports a failure. This wrapper returns immediately as a no-op if
 * `child.pid` was never assigned — spawn never actually started.
 * @complexity O(p) in the number of live OS processes (`listProcessSnapshots`'s own cost) plus O(1) escalation rounds.
 *
 * Fire-and-forget-safe wrapper around {@link stopProcessTree} for the cancellation paths
 * (a synchronous `onCancelRequested` listener, an ACP attach-failure catch) that observed this
 * promise with a bare `void` — silently swallowing any `listProcessSnapshots`/`stopProcesses`
 * rejection (e.g. EPERM — see `packages/platform/src/__tests__/process.test.ts`) and letting it
 * become an unhandled rejection, with descendants possibly still running and no diagnostic at
 * all (SEC-007). This never rejects: a tree-stop failure is reported through `onCleanupFailure`
 * (redacted) and followed by a best-effort direct kill of `child` itself, since the immediate
 * child is still worth trying even when tree enumeration/escalation failed. A stop that settles
 * with surviving processes is reported the same way, but it is not a rejection, so it
 * triggers no extra signal against the child.
 */
export function terminateChildTreeBestEffort(
  { deps, child, runId, phase, onCleanupFailure }: {
    deps: TerminateChildTreeDeps;
    child: ChildProcess;
    runId: string;
    phase: AgentCleanupFailurePhase;
    onCleanupFailure: (context: AgentCleanupFailureContext) => void;
  },
  _optional: Record<string, never> = {},
): Promise<void> {
  const pid = child.pid;
  if (pid == null) return Promise.resolve();
  return stopProcessTree({ pid, processes: deps, child }).then(
    (remainingPids) => {
      // A settled stop that leaves processes is a partial success, not a rejection: report it
      // once, but do not signal the child again (the fallback below is reserved for rejections).
      if (remainingPids.length > 0) {
        reportPostCloseFailure({ onCleanupFailure, context: { runId, phase, pid, error: new Error(SURVIVING_PROCESSES_MESSAGE) } });
      }
    },
    (error: unknown) => {
      // Tree shutdown only reaches a rejecting call (rather than its own early return) once
      // its own `child.pid == null` guard has already passed, and a real ChildProcess's `pid` is
      // never unset after being assigned — so `child.pid` is provably a number here. The former non-null
      // assertion documented that invariant instead of a `?? null` fallback that could never
      // actually be exercised. The captured PID now carries the invariant into both handlers.
      reportPostCloseFailure({ onCleanupFailure, context: { runId, phase, pid, error } });
      try {
        if (child.pid != null && !child.killed) child.kill('SIGKILL');
      } catch {
        // Best-effort only — nothing further can be done from here.
      }
    },
  );
}

export function createFilesystemCleanup(
  { filesystemTemps, logger, reporter }: { filesystemTemps: Map<string, string[]>; logger: Pick<Logger, 'warn'>; reporter: Pick<ErrorReporter, 'record'> | undefined },
  { remove = rm }: { remove?: typeof rm } = {},
): ({ runId }: { runId: string }) => Promise<void> {
  /** Remove this run's private temp directories on startup failure, exit, crash or cancellation.
   * O(d) removals for d staged directories; each failure is reported without skipping the others.
   */
  return async function cleanupFilesystemTemp({ runId }: { runId: string }, _optional = {}) {
    const paths = filesystemTemps.get(runId);
    if (!paths) return;
    await Promise.all(paths.map(path => remove(path, { recursive: true, force: true })
      .catch((error: unknown) => {
        const label = recordFailureReference({
          error, operation: 'agent.launch', step: 'Clean up private temporary directory',
        }, { reporter });
        try { logger.warn({ message: `Could not remove an agent temporary directory. (error ${label})` }); } catch { /* Cleanup must leave the run free to finish. */ }
      })));
    filesystemTemps.delete(runId);
  };
}

export function reportUnknownFilesystemCapability({ logger, reporter }: {
  logger: Pick<Logger, 'warn'>;
  reporter?: Pick<ErrorReporter, 'record'> | undefined;
}): void {
  const label = recordFailureReference({
    error: new Error('Filesystem capability probe returned no result'), operation: 'agent.launch',
    step: 'Check filesystem capability',
  }, { reporter });
  logger.warn({ message: `Could not determine filesystem capability. Applying the read block and sandbox settings. (error ${label})` });
}
