import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import { createModelReceiptTracker } from './model-receipts.js';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import { observeRunOutput } from './run-output.js';
import { childFinishOptions, createRunEventQueue, createRawChannelListener } from './event-io.js';
import { cleanupStagedFilesSafely, classifyFailureSafely, terminateChildTreeBestEffort, observeChildIo, type bindChildIoReporter } from './event-cleanup.js';
import { createRpcAgentEventSender } from './event-translation.js';
import { errorMessageOf } from '@jini-ai/core/primitives';
import type { ChildProcess } from 'node:child_process';
import type { ModelCatalogSnapshot } from '@jini-ai/core/contracts/agents';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { RunByteJournal } from '../continuation/journal.js';
import type { TerminateChildTreeDeps, AgentCleanupFailureContext, ClassifyFailure,
  FailBeforeSpawn } from './contracts.js';

type LiveRpc = NonNullable<import('./live-chat/session.js').LiveTurn['rpc']>;

interface WirePiRpcLifecycleContext extends TerminateChildTreeDeps {
  readonly live?: LiveRpc | undefined;
  readonly startupTrace?: StartupTrace | undefined;
  readonly runId: string;
  readonly agentId: string;
  readonly child: ChildProcess;
  readonly lifecycle: RunLifecycle;
  readonly prompt: string;
  readonly cwd: string;
  readonly model: string | undefined;
  readonly modelCatalog?: ModelCatalogSnapshot;
  readonly imagePaths: readonly string[];
  readonly uploadRoot: string | undefined;
  readonly attachPiRpcSession: AgentRuntimePort['sessions']['attachPiRpc'];
  readonly identityKind: AgentRuntimePort['models']['identityKind'];
  readonly onCleanupFailure: (context: AgentCleanupFailureContext) => void;
  readonly reportIo?: ReturnType<typeof bindChildIoReporter>;
  /** Same seam as `WireChildLifecycleContext.cleanupStagedFiles` — no current pi-rpc def declares `promptViaFile` or `needsAgentLogFile`, so this is always the no-op default in practice today, threaded through for consistency rather than special-cased away. */
  readonly cleanupStagedFiles: () => Promise<void>;
  /** Gap 1's byte-journal (see `continuation/journal.ts`). Same scope boundary as `WireAcpLifecycleContext.journal`: covers this wrapper's own raw stdout/stderr forwarding only, not the prompt bytes `attachPiRpcSession` sends through its own transport. */
  readonly journal: RunByteJournal | undefined;
  /** Gap 4's failure classifier — see `ClassifyFailure`'s own doc. `undefined` means every `'failed'` outcome stays `resumable: false`. */
  readonly classifyFailure: ClassifyFailure | undefined;
}

/**
 * Wires a pi-rpc child to a run. Like ACP, pi owns its own prompt-delivery
 * protocol (`prompt`/`new_session`/`abort` RPC commands over stdin) and
 * reports parsed events through `attachPiRpcSession`'s `send` callback —
 * unlike ACP's callback, pi-rpc's `send` always uses the `'agent'` channel
 * (confirmed by reading every `mapPiRpcEvent` call site: error-ness is
 * signaled via the payload's own `type: 'error'` field, never a separate
 * channel), so this wrapper runs every payload through the same
 * `translateAgentRuntimeEvent` pipeline ACP/JSON-stream already use, with no
 * channel branch needed. Raw stdout/stderr are still forwarded for
 * diagnostics (same as ACP) even though `attachPiRpcSession` also consumes
 * `child.stdout` itself for its own JSON-RPC parsing — Node multicasts
 * `'data'` events to every listener, so both coexist safely.
 *
 * v1 omits `parentSession` — none of
 * `AgentExecutorRunInput`'s fields carry them yet (matching this module's
 * established "explicitly out of scope" discipline for other follow-ups:
 * multi-turn tool continuation, resumable session ids, etc.).
 */
function piSessionOptions(ctx: WirePiRpcLifecycleContext): NonNullable<Parameters<WirePiRpcLifecycleContext['attachPiRpcSession']>[1]> {
  return {
    ...(ctx.model !== undefined ? { model: ctx.model } : {}),
    ...(ctx.imagePaths.length > 0 ? { imagePaths: [...ctx.imagePaths] } : {}),
    ...(ctx.uploadRoot !== undefined ? { uploadRoot: ctx.uploadRoot } : {}),
  };
}

function wirePiRpcLifecycle(ctx: WirePiRpcLifecycleContext): void {
  const modelReceipt = createModelReceiptTracker({ identityKind: ctx.identityKind, startingModel: ctx.model }, { models: ctx.modelCatalog?.models });
  const { runId, agentId, child, lifecycle, journal, startupTrace } = ctx;
  if (startupTrace) child.stdout?.once('data', () => startupTrace({ name: 'stream.first-stdout', phase: 'point' }));
  const output = observeRunOutput({ lifecycle, runId, agentName: agentId });
  const state = {
    cancelRequested: false,
    // Gap 5 (session resume) — see wireChildLifecycle's identical local for the full rationale.
    capturedSessionId: undefined as string | undefined,
    // Real `FailureClassificationContext.sideEffects` signals — see that interface's own doc.
    userVisibleOutputSeen: false, toolCallSeen: false,
    // The parser's terminal reason (e.g. `max_tool_turns`), carried onto `finish()`.
    terminalReason: undefined as string | undefined,
  };
  const { enqueueEmit, getTail } = createRunEventQueue({});
  if (ctx.model) enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'starting_model', model: ctx.model! } } }));

  const stdoutLog = createRawChannelListener({ runId, lifecycle, journal, enqueueEmit, channel: 'stdout' });
  const stderrLog = createRawChannelListener({ runId, lifecycle, journal, enqueueEmit, channel: 'stderr' });
  child.stdout?.on('data', stdoutLog);
  child.stderr?.on('data', stderrLog);
  const unobserve = observeChildIo({ child, runId, reportIo: ctx.reportIo });

  let session: ReturnType<WirePiRpcLifecycleContext['attachPiRpcSession']> | null = null;
  const unsubscribeCancel = lifecycle.onCancelRequested({ runId: runId, listener: () => {
    state.cancelRequested = true;
    if (ctx.live) { ctx.live.cancel(() => session?.abort()); return; }
    session?.abort();
    // RPC abort ends a live turn without destroying its conversation.
    void terminateChildTreeBestEffort({ deps: ctx, child, runId, phase: 'cancel', onCleanupFailure: ctx.onCleanupFailure });
  } });

  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    // Release a held final line or stderr tail onto the queue before the run's end is written.
    stdoutLog.flush(); stderrLog.flush();
    child.stdout?.off('data', stdoutLog);
    child.stderr?.off('data', stderrLog);
    unobserve();
    // Let the one-shot parser flush its final frame on stdout close.
    if (ctx.live) session?.detach?.();
    return finishPiRpcOnClose({ ctx, state, getTail, unsubscribeCancel, output, code, signal,
      getSession: () => session });
  };
  const live = ctx.live;
  // A live session owns the child close listener across all turns.
  if (live) live.onExit(finish);
  else child.once('close', (code, signal) => { void finish(code, signal); });

  const options = piSessionOptions(ctx);
  // Finish outside the parser callback so the controller and raw event queue are settled first.
  if (live) options.live = {
    nextRequestId: live.nextRequestId,
    onTurnEnd: () => queueMicrotask(() => live.finish(() => finish(0, null))),
  };
  session = ctx.attachPiRpcSession({ child, prompt: ctx.prompt,
    send: createRpcAgentEventSender({ runId, lifecycle, state, modelReceipt, enqueueEmit, startupTrace }) }, options);
}

function piRpcCloseStatus({ cancelRequested, getSession }: {
  cancelRequested: boolean; getSession: () => ReturnType<WirePiRpcLifecycleContext['attachPiRpcSession']> | null;
}): 'cancelled' | 'succeeded' | 'failed' {
  // An explicit cancellation takes precedence over the observed session outcome.
  if (cancelRequested) return 'cancelled';
  return getSession()?.hasFatalError() ? 'failed' : 'succeeded';
}

async function finishPiRpcOnClose({ ctx, state, getTail, unsubscribeCancel, output, code, signal, getSession }: {
  ctx: WirePiRpcLifecycleContext;
  state: { cancelRequested: boolean; capturedSessionId: string | undefined; userVisibleOutputSeen: boolean; toolCallSeen: boolean; terminalReason?: string | undefined };
  getTail: ReturnType<typeof createRunEventQueue>['getTail']; unsubscribeCancel: () => void;
  output: ReturnType<typeof observeRunOutput>; code: number | null; signal: NodeJS.Signals | null;
  getSession: () => ReturnType<WirePiRpcLifecycleContext['attachPiRpcSession']> | null;
}, _options = {}): Promise<void> {
  const { runId, agentId, lifecycle, classifyFailure } = ctx;
  const observedSignal = signal ?? null;
  await getTail();
  unsubscribeCancel();
  // Guarded for the same reasons as the child-driven handler above.
  await cleanupStagedFilesSafely(ctx);
  // A child exit before a live protocol terminal frame fails the owner turn.
  const finalStatus = ctx.live && code !== 0 && !state.cancelRequested
    ? 'failed' : piRpcCloseStatus({ cancelRequested: state.cancelRequested, getSession });
  const status = await output.settle({ status: finalStatus }, { terminalReason: state.terminalReason });
  const resumable =
    status === 'failed' && classifyFailure !== undefined
      ? await classifyFailureSafely({ ctx, classifyFailure, context: {
          runId,
          agentId,
          code,
          signal: observedSignal,
          sideEffects: { userVisibleOutputSeen: state.userVisibleOutputSeen, toolCallSeen: state.toolCallSeen },
        } })
      : false;
  ctx.startupTrace?.({ name: 'run.complete', phase: 'point' });
  await lifecycle.finish({ runId, status, code, signal: observedSignal, resumable }, childFinishOptions(state.capturedSessionId, state.terminalReason, status));
}

type RunPiRpcDispatchInput = Pick<WirePiRpcLifecycleContext,
  'runId' | 'agentId' | 'child' | 'prompt' | 'cwd' | 'model' | 'modelCatalog' | 'imagePaths' | 'uploadRoot' | 'live'
>;

type RunPiRpcDispatchDeps = Pick<WirePiRpcLifecycleContext,
  keyof TerminateChildTreeDeps | 'lifecycle' | 'attachPiRpcSession' | 'identityKind' |
  'onCleanupFailure' | 'reportIo' | 'cleanupStagedFiles' | 'journal' | 'classifyFailure' | 'startupTrace'
> & {
  readonly releaseStagedResources: () => Promise<void>;
  readonly failBeforeSpawn: FailBeforeSpawn;
};

/** Phase 15 (pi-rpc branch): same discipline as {@link runAcpDispatch}, for the one `'pi-rpc'` def. */
export async function runPiRpcDispatch({ input, deps }: { readonly input: RunPiRpcDispatchInput; readonly deps: RunPiRpcDispatchDeps }): Promise<void> {
  try {
    wirePiRpcLifecycle({ ...input, ...deps });
  } catch (err) {
    // Same discipline as the ACP attach-failure path above: await cleanup here rather than
    // fire-and-forget (SEC-007).
    await terminateChildTreeBestEffort({
      deps: { listProcessSnapshots: deps.listProcessSnapshots, collectProcessTreePids: deps.collectProcessTreePids, stopProcesses: deps.stopProcesses },
      child: input.child,
      runId: input.runId,
      phase: 'pi-rpc-attach-failure',
      onCleanupFailure: deps.onCleanupFailure,
    });
    await deps.releaseStagedResources();
    return deps.failBeforeSpawn(
      Object.defineProperty({ runId: input.runId, code: 'AGENT_SPAWN_FAILED' as const, message: `AgentExecutor: could not attach pi-rpc session for agent "${input.agentId}": ${errorMessageOf({ error: err })}` }, 'cause', { value: err }),
    );
  }
}
