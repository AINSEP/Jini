import { recoverOnClose, recordRejection, type ModelRecovery } from './model-recovery.js';
import { watchDiagnostics } from './model-diagnostics.js';
import { verifiedOfferPolicy } from '@jini-ai/core/contracts/agents';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import { createModelReceiptTracker } from './model-receipts.js';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import { observeRunOutput } from './run-output.js';
import { childFinishOptions, createRunEventQueue, createRawChannelListener, attachMessageRelay } from './event-io.js';
import { cleanupStagedFilesSafely, classifyFailureSafely, terminateChildTreeBestEffort, reportPostCloseFailure, observeChildIo, type bindChildIoReporter } from './event-cleanup.js';
import { createRpcAgentEventSender, translateAcpError } from './event-translation.js';
import { errorMessageOf } from '@jini-ai/core/primitives';
import type { ChildProcess } from 'node:child_process';
import type { ModelCatalogSnapshot } from '@jini-ai/core/contracts/agents';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { RunByteJournal } from '../continuation/journal.js';
import type { RunMessageRelay } from './message-relay.js';
import type { TerminateChildTreeDeps, AgentCleanupFailureContext, ClassifyFailure,
  CreateAgentExecutorOptions, FailBeforeSpawn, McpBridgeDelivery } from './contracts.js';

import type { LiveTurn } from './live-chat/wire.js';

type LiveRpc = NonNullable<LiveTurn['rpc']>;

interface WireAcpLifecycleContext extends TerminateChildTreeDeps {
  readonly modelRecovery?: ModelRecovery | undefined;
  readonly live?: LiveRpc | undefined;
  readonly registerMessageRelay?: (relay: RunMessageRelay) => void;
  readonly startupTrace?: StartupTrace | undefined;
  readonly runId: string;
  readonly agentId: string;
  readonly child: ChildProcess;
  readonly lifecycle: RunLifecycle;
  readonly prompt: string;
  readonly cwd: string;
  readonly permissionMode: 'bypass' | 'restricted' | undefined;
  readonly cliParity?: boolean | undefined;
  readonly model: string | undefined;
  readonly resumeSessionId?: string | null | undefined;
  readonly resumesViaAcpLoad?: boolean | undefined;
  readonly coldStartContext?: string | undefined;
  readonly shouldWarnUnsupportedModel?: (sessionId: string) => boolean;
  readonly shouldWarnMcpServer?: (sessionId: string, name: string, unavailable: boolean) => boolean;
  readonly effort?: string | undefined;
  readonly modelCatalog?: ModelCatalogSnapshot;
  readonly imagePaths: readonly string[];
  readonly envFormat: 'array' | 'map' | undefined;
  /**
   * The `'acp-merge'` delivery mechanism's entire surface: `mcpServers` for this run's `session/new`
   * params. Set for every def declaring `externalMcpInjection: 'acp-merge'` when the host configured
   * MCP injection; `undefined` otherwise, which reproduces having no MCP servers at all.
   *
   * **Fixed here, once, for all 8 ACP-native defs.** `attachAcpSession` has always accepted
   * `mcpServers`; the gap was that this wrapper never passed any, so declaring the strategy bought a
   * def nothing. Because the gap was in this shared function rather than in the defs, closing it
   * required no per-def change and automatically covers a 9th def that declares `'acp-merge'` later.
   * Each entry's `env` stays a plain object — `buildAcpSessionNewParams` converts it to the array or
   * map wire shape per `envFormat`, so the per-vendor difference stays in the one module that owns it.
   */
  readonly mcpServers: Extract<McpBridgeDelivery, { kind: 'acp-merge' }>['mcpServers'] | undefined;
  readonly onPermissionRequest: NonNullable<CreateAgentExecutorOptions['acpPermissionHandler']> | undefined;
  /** Looked at before `onPermissionRequest`; see `acp-personal-tools.ts`. */
  readonly personalToolPermission?: import('./acp-personal-tools.js').AcpPersonalToolPermission;
  readonly attachAcpSession: AgentRuntimePort['sessions']['attachAcp'];
  readonly identityKind: AgentRuntimePort['models']['identityKind'];
  readonly onCleanupFailure: (context: AgentCleanupFailureContext) => void;
  readonly reportIo?: ReturnType<typeof bindChildIoReporter>;
  /** Same seam as `WireChildLifecycleContext.cleanupStagedFiles` — no current ACP def declares `promptViaFile` or `needsAgentLogFile`, so this is always the no-op default in practice today, threaded through for consistency rather than special-cased away. */
  readonly cleanupStagedFiles: () => Promise<void>;
  /** Gap 1's byte-journal (see `continuation/journal.ts`). Covers this wrapper's own raw stdout/stderr forwarding only — the actual ACP prompt delivery happens inside `attachAcpSession`'s own transport, out of this module's direct view, so sent bytes are not journaled on this path (an honestly-scoped v1 gap, not an oversight). */
  readonly journal: RunByteJournal | undefined;
  /** A one-run delete hook's readiness; no prompt is sent while it reports false. */
  readonly nativeDeleteReady?: (() => boolean) | undefined;
  /** Gap 4's failure classifier — see `ClassifyFailure`'s own doc. `undefined` means every `'failed'` outcome stays `resumable: false`. */
  readonly classifyFailure: ClassifyFailure | undefined;
}

/** The live session's readiness hooks; a one-shot run has neither. */
function acpLiveOptions({ live, nativeDeleteReady }: { live?: LiveRpc | undefined; nativeDeleteReady?: (() => boolean) | undefined }) {
  return {
    // A one-run turn can bring its own hook's readiness instead.
    ...(nativeDeleteReady ? { nativeDeleteReady } : {}),
    ...(live?.onPromptReady ? { onPromptReady: live.onPromptReady } : {}),
    ...(live?.nativeDeleteReady ? { nativeDeleteReady: live.nativeDeleteReady } : {}),
  };
}

function acpRepairOptions({ ctx, state }: { ctx: WireAcpLifecycleContext; state: { descendantPids: number[] } }) {
  return { ...(ctx.resumesViaAcpLoad && ctx.resumeSessionId ? { resumeSessionId: ctx.resumeSessionId } : {}),
    ...(ctx.coldStartContext !== undefined ? { coldStartContext: ctx.coldStartContext } : {}),
    ...(ctx.shouldWarnUnsupportedModel ? { shouldWarnUnsupportedModel: ctx.shouldWarnUnsupportedModel } : {}),
    ...(ctx.shouldWarnMcpServer ? { shouldWarnMcpServer: ctx.shouldWarnMcpServer } : {}),
    ...(ctx.effort ? { effort: ctx.effort } : {}),
    ...acpLiveOptions(ctx),
    beforeRelease: () => recordDescendants({ ctx, state }) };
}

/** Who answers the agent's permission requests; absent handlers leave the default policy. */
function acpPermissionOptions({ onPermissionRequest, personalToolPermission }: WireAcpLifecycleContext) {
  return {
    ...(onPermissionRequest !== undefined ? { onPermissionRequest } : {}),
    ...(personalToolPermission !== undefined ? { personalToolPermission } : {}),
  };
}

/** Preserve ACP's distinction between absent fields and explicitly supplied empty values. */
function acpSessionOptions({ ctx, state }: { ctx: WireAcpLifecycleContext; state: { descendantPids: number[] } }, _options = {}): Parameters<AgentRuntimePort['sessions']['attachAcp']>[1] {
  return {
    cwd: ctx.cwd,
    ...(verifiedOfferPolicy(ctx.agentId) ? { agentId: ctx.agentId } : {}),
    ...(ctx.cliParity ? { cliParity: true, stageTimeoutMs: 0 } : {}),
    ...(ctx.permissionMode !== undefined ? { permissionMode: ctx.permissionMode } : {}),
    ...(ctx.model !== undefined ? { model: ctx.model } : {}),
    ...(ctx.imagePaths.length > 0 ? { imagePaths: [...ctx.imagePaths] } : {}),
    ...(ctx.envFormat !== undefined ? { envFormat: ctx.envFormat } : {}),
    // Spread-when-present rather than always: passing `mcpServers: []` is not the same as passing
    // nothing for every downstream ACP agent, and "no bridge configured" must stay byte-identical
    // to before this field existed.
    ...(ctx.mcpServers !== undefined && ctx.mcpServers.length > 0 ? { mcpServers: [...ctx.mcpServers] } : {}),
    ...acpPermissionOptions(ctx),
    ...acpRepairOptions({ ctx, state }),
  };
}

/**
 * Wires an ACP child to a run. Unlike the JSON-stream path, ACP owns the
 * prompt protocol and reports its parsed events through `attachAcpSession`'s
 * callback. This wrapper retains raw stdout/stderr for diagnostics, preserves
 * event order through the same FIFO discipline, forwards cancellation both as
 * ACP `session/cancel` and an OS process-tree stop, and uses the controller's
 * clean-prompt signal rather than SIGTERM (expected ACP cleanup) to determine
 * success.
 */
function wireAcpLifecycle(ctx: WireAcpLifecycleContext): ReturnType<WireAcpLifecycleContext['attachAcpSession']> {
  const modelReceipt = createModelReceiptTracker({ identityKind: ctx.identityKind, startingModel: verifiedOfferPolicy(ctx.agentId) ? undefined : ctx.model }, { models: ctx.modelCatalog?.models });
  const { runId, agentId, child, lifecycle, journal, startupTrace } = ctx;
  if (startupTrace) {
    startupTrace({ name: 'stream.terminal-expected', phase: 'point' });
    child.stdout?.once('data', () => startupTrace({ name: 'stream.first-stdout', phase: 'point' }));
  }
  const output = observeRunOutput({ lifecycle, runId, agentName: agentId });
  const state = {
    cancelRequested: false, activity: false,
    descendantPids: [] as number[],
    // Gap 5 (session resume) — see wireChildLifecycle's identical local for the full rationale.
    capturedSessionId: undefined as string | undefined,
    // Real `FailureClassificationContext.sideEffects` signals — see that interface's own doc.
    userVisibleOutputSeen: false, toolCallSeen: false,
    // The parser's terminal reason (e.g. `max_tool_turns`), carried onto `finish()`.
    terminalReason: undefined as string | undefined,
  };
  const { enqueueEmit, getTail } = createRunEventQueue({});
  attachMessageRelay({ register: ctx.registerMessageRelay, child,
    emit: data => enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data } })),
  });

  if (ctx.model) enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'starting_model', model: ctx.model! } } }));

  const stdoutLog = createRawChannelListener({ runId, lifecycle, journal, enqueueEmit, channel: 'stdout' });
  const stderrLog = createRawChannelListener({ runId, lifecycle, journal, enqueueEmit, channel: 'stderr' });
  child.stdout?.on('data', stdoutLog);
  child.stderr?.on('data', stderrLog);
  const unobserve = observeChildIo({ child, runId, reportIo: ctx.reportIo });

  let controller: ReturnType<WireAcpLifecycleContext['attachAcpSession']> | null = null;
  const unsubscribeCancel = lifecycle.onCancelRequested({ runId: runId, listener: () => {
    state.cancelRequested = true;
    cancelAcp(ctx, controller);
  } });


  const stopWatching = watchDiagnostics(ctx, state, ctx.model, 'acp');
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    stopWatching();
    // Release a held final line or stderr tail onto the queue before the run's end is written.
    stdoutLog.flush(); stderrLog.flush();
    child.stdout?.off('data', stdoutLog);
    child.stderr?.off('data', stderrLog);
    unobserve();
    // The one-shot parser still owns its final close event and may flush a last response.
    if (ctx.live) controller?.detach?.();
    return finishAcpOnClose({ ctx, state, getTail, unsubscribeCancel, output, code, signal,
      getController: () => controller });
  };
  const live = ctx.live;
  if (live) live.onExit(finish);
  else child.once('close', (code, signal) => { void finish(code, signal); });

  const options = acpSessionOptions({ ctx, state }, {});
  trackPromptDelivery(ctx, state, options);
  controller = ctx.attachAcpSession({ child, prompt: ctx.prompt,
    send: createAcpEventSender({ ctx, state, modelReceipt, enqueueEmit }) }, live ? {
    ...options, live: { state: live.acpState, onTurnEnd: sessionId => queueMicrotask(() => live.finish(() => finish(0, null), sessionId)) },
  } : options);
  return controller;
}

function acpCloseStatus({ cancelRequested, getController }: {
  cancelRequested: boolean; getController: () => ReturnType<WireAcpLifecycleContext['attachAcpSession']> | null;
}): 'cancelled' | 'succeeded' | 'failed' {
  // An explicit cancellation takes precedence over the observed session outcome.
  if (cancelRequested) return 'cancelled';
  return getController()?.completedSuccessfully() ? 'succeeded' : 'failed';
}

function cancelAcp(ctx: WireAcpLifecycleContext, controller: ReturnType<WireAcpLifecycleContext['attachAcpSession']> | null) {
  const { child, runId } = ctx;
  if (ctx.live) { ctx.live.cancel(() => controller?.abort()); return; }
  controller?.abort();
  // The live ACP driver waits for the prompt response after session/cancel.
  void terminateChildTreeBestEffort({ deps: ctx, child, runId, phase: 'cancel', onCleanupFailure: ctx.onCleanupFailure });
}

async function finishAcpOnClose({ ctx, state, getTail, unsubscribeCancel, output, code, signal, getController }: {
  ctx: WireAcpLifecycleContext;
  state: { missing?: boolean; exhausted?: boolean; cancelRequested: boolean; capturedSessionId: string | undefined; userVisibleOutputSeen: boolean; toolCallSeen: boolean; descendantPids: number[]; terminalReason?: string | undefined };
  getTail: ReturnType<typeof createRunEventQueue>['getTail']; unsubscribeCancel: () => void;
  output: ReturnType<typeof observeRunOutput>; code: number | null; signal: NodeJS.Signals | null;
  getController: () => ReturnType<WireAcpLifecycleContext['attachAcpSession']> | null;
}, _options = {}): Promise<void> {
  const { runId, agentId, lifecycle, classifyFailure } = ctx;
  const observedSignal = signal ?? null;
  // The ACP close listener can flush a final unterminated frame and enqueue the failure in this same turn.
  await Promise.resolve();
  await getTail();
  await stopRecordedDescendants({ ctx, state });
  // Guarded for the same reasons as the child-driven handler above.
  await cleanupStagedFilesSafely(ctx);
  if (await recoverOnClose(state, ctx.modelRecovery, output, unsubscribeCancel)) return;
  const finalStatus = state.exhausted ? 'failed' : acpCloseStatus({ cancelRequested: state.cancelRequested, getController });
  if (finalStatus === 'succeeded') ctx.startupTrace?.({ name: 'stream.turn-completed', phase: 'point' });
  ctx.startupTrace?.({ name: 'run.complete', phase: 'point' });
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
  const sessionRef = acpSessionRef({ ctx, state, controller: getController() });
  await lifecycle.finish({ runId, status, code, signal: observedSignal, resumable }, childFinishOptions(sessionRef, state.terminalReason, status));
}

async function recordDescendants({ ctx, state }: { ctx: WireAcpLifecycleContext; state: { descendantPids: number[] } }): Promise<void> {
  if (ctx.child.pid == null) return;
  try {
    const processes = await ctx.listProcessSnapshots();
    state.descendantPids = ctx.collectProcessTreePids({ processes, rootPids: [ctx.child.pid] });
  } catch (error) {
    reportPostCloseFailure({ onCleanupFailure: ctx.onCleanupFailure, context: { runId: ctx.runId, phase: 'acp-release', pid: ctx.child.pid, error } });
  }
}

async function stopRecordedDescendants({ ctx, state }: { ctx: WireAcpLifecycleContext; state: { descendantPids: number[] } }): Promise<void> {
  if (state.descendantPids.length === 0) return;
  try {
    await ctx.stopProcesses({ pids: state.descendantPids });
  } catch (error) {
    reportPostCloseFailure({ onCleanupFailure: ctx.onCleanupFailure, context: { runId: ctx.runId, phase: 'acp-release', pid: ctx.child.pid, error } });
  }
}

function acpSessionRef({ ctx, state, controller }: {
  ctx: WireAcpLifecycleContext;
  state: { capturedSessionId: string | undefined };
  controller: ReturnType<WireAcpLifecycleContext['attachAcpSession']> | null;
}) {
  return state.capturedSessionId ?? (ctx.resumesViaAcpLoad ? controller?.getDurableSessionId() ?? undefined : undefined);
}

function createAcpEventSender({ ctx, state, modelReceipt, enqueueEmit }: {
  ctx: WireAcpLifecycleContext;
  state: { missing?: boolean; exhausted?: boolean; cancelRequested: boolean; capturedSessionId: string | undefined; userVisibleOutputSeen: boolean; toolCallSeen: boolean };
  modelReceipt: ReturnType<typeof createModelReceiptTracker>;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
}, _options = {}): Parameters<WireAcpLifecycleContext['attachAcpSession']>[0]['send'] {
  const { runId, lifecycle } = ctx;
  const sendAgent = createRpcAgentEventSender({ runId, lifecycle, state, modelReceipt, enqueueEmit, startupTrace: ctx.startupTrace });
  return ({ event, payload }) => {
    if (event === 'agent') {
      sendAgent({ payload });
      return;
    }
    if (event === 'error') {
      if (ctx.modelRecovery && recordRejection(state, payload, ctx)) return;
      if (state.exhausted) return;
      enqueueEmit(() => lifecycle.emit({ runId: runId, input: { event: 'error', data: translateAcpError({ payload }) } }));
    }
  };
}

type RunAcpDispatchInput = Pick<WireAcpLifecycleContext,
  'runId' | 'agentId' | 'child' | 'prompt' | 'cwd' | 'permissionMode' | 'cliParity' | 'model' |
  'resumeSessionId' | 'resumesViaAcpLoad' | 'coldStartContext' | 'effort' | 'modelCatalog' | 'imagePaths' | 'envFormat' | 'live' | 'nativeDeleteReady'
> & { readonly mcpBridge: McpBridgeDelivery | null };

type RunAcpDispatchDeps = Pick<WireAcpLifecycleContext,
  keyof TerminateChildTreeDeps | 'modelRecovery' | 'registerMessageRelay' | 'lifecycle' | 'attachAcpSession' |
  'identityKind' | 'onPermissionRequest' | 'personalToolPermission' | 'onCleanupFailure' | 'reportIo' | 'cleanupStagedFiles' | 'journal' | 'classifyFailure' | 'shouldWarnUnsupportedModel' | 'shouldWarnMcpServer' | 'startupTrace'
> & {
  readonly releaseStagedResources: () => Promise<void>;
  readonly failBeforeSpawn: FailBeforeSpawn;
};

/** Phase 15 (ACP branch): attaches the ACP session, escalating process-tree teardown and failing the run through `failBeforeSpawn` on an attach-time throw. */
export async function runAcpDispatch({ input, deps }: { readonly input: RunAcpDispatchInput; readonly deps: RunAcpDispatchDeps }): Promise<void> {
  try {
    // The private context only reads named fields; session-option builders still own omission.
    wireAcpLifecycle({ ...input, ...deps,
      mcpServers: input.mcpBridge?.kind === 'acp-merge' ? input.mcpBridge.mcpServers : undefined,
    });
  } catch (err) {
    // Unlike the cancellation-listener call sites, we are already in an async function about to
    // call finish() and throw — nothing else races this, so cleanup is awaited here rather than
    // fired-and-forgotten (SEC-007: "await where lifecycle ordering allows it").
    await terminateChildTreeBestEffort({
      deps: { listProcessSnapshots: deps.listProcessSnapshots, collectProcessTreePids: deps.collectProcessTreePids, stopProcesses: deps.stopProcesses },
      child: input.child,
      runId: input.runId,
      phase: 'acp-attach-failure',
      onCleanupFailure: deps.onCleanupFailure,
    });
    await deps.releaseStagedResources();
    // `failBeforeSpawn` always rejects (`Promise<never>`); return its rejection after cleanup.
    return deps.failBeforeSpawn(
      Object.defineProperty({ runId: input.runId, code: 'AGENT_SPAWN_FAILED' as const, message: `AgentExecutor: could not attach ACP session for agent "${input.agentId}": ${errorMessageOf({ error: err })}` }, 'cause', { value: err }),
    );
  }
}

function trackPromptDelivery(ctx: WireAcpLifecycleContext, state: { activity?: boolean }, options: ReturnType<typeof acpSessionOptions>) {
  // Once prompt delivery starts, no subsequent RPC error can authorize a replay.
  if (ctx.modelRecovery && options) {
    const ready = options.onPromptReady;
    options.onPromptReady = () => { state.activity = true; ready?.(); };
  }
}
