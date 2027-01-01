import { captureOpenCode } from './opencode-diagnostics.js';
import { isOpenCodeAgent } from '@jini-ai/core/contracts/agents';
import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { requestedTreeStop } from './event-cleanup.js';
import { launchChild, startProcessTrace } from '@jini-ai/platform/process';
import type { ChildProcess, StdioOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { CommandInvocation } from '@jini-ai/core/contracts/runtime';
import { describeErrorForLog } from '@jini-ai/core';
import { errorMessageOf } from '@jini-ai/core/primitives';
import type { ProcessSpawnPort } from '../ports/process.js';
import type { CreateAgentExecutorOptions, FailBeforeSpawn, McpBridgeDelivery, SpawnAgentChildProcessResult } from './contracts.js';
import type { ExecutorScope, NoOptions, StagedLaunch } from './launch.js';
import { armHandoffWatcher } from './handoff.js';
import { prepareNativeDeleteProcess } from './native-delete-process.js';
import { createStderrTail } from './mcp-bridge-probe.js';
import { bridgeProbeOptions, dispatchPrompt, wireRunInput } from './launch-dispatch.js';
import { privateBridgeConfigPath } from './launch-mcp.js';
import { measureChildSpawn } from './startup-timing.js';
import { waivesDeleteCard } from './live-chat/delete-approval.js';
import { withProbeCause } from './live-chat/delete-card-cause.js';
import { LiveChatLaunchError } from './live-chat/errors.js';
import type { LiveTurn } from './live-chat/session.js';
import { deleteCardRefusalMessage, unaskedDeletesStatus, unaskedPersonalToolsStatus } from './unasked-personal-tools.js';

/**
 * Resolves once `child` emits `'spawn'`, or rejects on `'error'`. Replicates
 * `@jini-ai/platform`'s own internal (non-exported) `waitForChildSpawn` race
 * idiom inline — see that module's `spawnLoggedProcess`/`spawnBackgroundProcess`.
 * @param child - The just-spawned `ChildProcess` to race.
 * @returns A promise settling on the first of `'spawn'`/`'error'` to fire.
 * @complexity O(1) — two one-time listener registrations.
 * @overallScore 100/100
 */
function waitForSpawnOrError(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error) => { child.off('spawn', spawned); reject(error); };
    const spawned = () => { child.off('error', failed); resolve(); };
    child.once('error', failed);
    child.once('spawn', spawned);
  });
}

function observeAgentExit(child: ChildProcess, trace: NonNullable<ReturnType<typeof startProcessTrace>>,
  env: NodeJS.ProcessEnv, maskText: Parameters<typeof createStderrTail>[0] = ({ text }) => text) {
  const tail = createStderrTail(maskText);
  child.stderr?.on('data', tail.append);
  child.once('close', (code, signal) => {
    /* Keep exit evidence if the host masker fails. */
    const detail = readTrackerValue({ read: () => ({ stderr: tail.text(), secrets: Object.values(env) }) }) ?? {};
    trace.finish({ started: child.pid !== undefined, code, signal, stoppedBy: child.killed || requestedTreeStop(child) ? 'host' : 'self', ...detail });
  });
}

/**
 * Phase 12: the real `node:child_process.spawn` call.
 *
 * **Deliberately synchronous, unlike every other phase in this file.** A spawned child can emit
 * `'error'` on the very next microtask tick (Node schedules it eagerly on some failure modes, and a
 * test harness simulating "the child emits 'error' before 'spawn'" does so explicitly via
 * `queueMicrotask`). `run()` must register its `'error'` listeners (`wireChildLifecycle`'s safety net,
 * then `waitForSpawnOrError`'s `child.once('error', reject)`) in the *same synchronous turn* as this
 * spawn call — Node's `EventEmitter` throws synchronously when `'error'` fires with zero listeners
 * attached. Wrapping this call in an `async function` and `await`ing it (as every other phase here
 * does) would insert a microtask tick between spawn and listener registration, occasionally losing
 * that race — confirmed by a real test failure during this refactor (an uncaught `EventEmitter`
 * `'error'` exception) before this function was changed back to a plain, unawaited call returning a
 * result object instead of throwing/rejecting.
 * @returns `{kind:'ok', child}` on success, `{kind:'error', error}` on a synchronous throw from `spawn`
 * — `run()` itself is responsible for cleanup and `failBeforeSpawn` on the error variant, both of
 * which are safe to make asynchronous since no child (and hence no listener race) exists yet.
 * @complexity O(1) plus `spawn`'s own cost.
 */
export function spawnAgentChildProcess({ input, deps }: { readonly input: {
    readonly cwd: string;
    readonly childEnv: NodeJS.ProcessEnv;
    readonly invocation: CommandInvocation;
    readonly openCode?: RuntimeAgentDef | undefined;
  }; readonly deps: { readonly spawn: ProcessSpawnPort; readonly reusable?: boolean; readonly maskText?: Parameters<typeof createStderrTail>[0];
    readonly processRecorder?: CreateAgentExecutorOptions['processRecorder']; readonly processSupervisor?: CreateAgentExecutorOptions['processSupervisor'] } }
): SpawnAgentChildProcessResult {
  const trace = startProcessTrace({ port: deps.processRecorder, label: 'agent' }, { reusable: deps.reusable === true });
  const attach = (child: ChildProcess): SpawnAgentChildProcessResult => {
    if (input.openCode) captureOpenCode(child, { env: input.childEnv, read: input.openCode.readQuietFailure });
    if (trace) observeAgentExit(child, trace, input.childEnv, deps.maskText);
    return { kind: 'ok', child };
  };
  try {
    const { command, args, windowsVerbatimArguments } = input.invocation;
    const stdio: StdioOptions = ['pipe', 'pipe', 'pipe'];
    const env = trace?.traceparent ? { ...input.childEnv, TRACEPARENT: trace.traceparent } : input.childEnv;
    const settings = { cwd: input.cwd, env, stdio, windowsVerbatimArguments };
    // An explicit opt-out launches the CLI without parent-death monitoring.
    if (deps.processSupervisor?.wrapper === 'none') {
      return attach(deps.spawn({ command, args }, { ...settings, detached: process.platform !== 'win32' }));
    }
    // Platform helpers register managed group shutdown for agent launches. A bundled host can name its own sibling guard script.

    // Keep native CLI argv, PID, stdio and spawn/error events. A sibling watches the
    // daemon's IPC channel because an opaque agent cannot run watchParentAndExit.
    const { child } = launchChild({ command, args, ...settings }, {
      spawn: deps.spawn, wrapper: 'sibling', supervisorPath: deps.processSupervisor?.supervisorPath,
    });
    return attach(child);
  } catch (error) {
    trace?.finish({ started: false, code: null, signal: null, stoppedBy: 'self' });
    return { kind: 'error', error };
  }
}

/** Phase 13: awaits spawn confirmation, routing a failure through the same `failBeforeSpawn` shape every earlier guard uses. */
export async function confirmChildSpawned({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly child: ChildProcess }; readonly deps: { readonly releaseStagedResources: () => Promise<void>; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<void> {
  try {
    await waitForSpawnOrError(input.child);
  } catch (err) {
    await deps.releaseStagedResources();
    await deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause: err, message: `AgentExecutor: failed to spawn agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}

function bridgeProbeEntryForRun({ scope, mcpBridge }: { scope: ExecutorScope; mcpBridge: McpBridgeDelivery | null }, _options = {}) {
  // probeMcpBridge itself strips the run credential and swaps in a diagnostic run id.
  return mcpBridge && 'mcpJsonPath' in mcpBridge && scope.options.mcpJsonInjection?.probeOnFailure !== false
    ? mcpBridge.serverEntry
    : undefined;
}

async function failWarmLaunch({ scope, staged, error }: {
  scope: ExecutorScope; staged: StagedLaunch; error: unknown;
}) {
  const { admitted: { input }, lock: { releaseStagedResources } } = staged.prepared;
  await releaseStagedResources();
  // Cancellation is replayed synchronously, including during the control handshake.
  let cancelled = false;
  const unsubscribe = scope.lifecycle.onCancelRequested({ runId: input.runId, listener: () => { cancelled = true; } });
  unsubscribe();
  if (cancelled) {
    await scope.lifecycle.finish({ runId: input.runId, status: 'cancelled', code: null, signal: null, resumable: false });
    return;
  }
  return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause: error,
    message: error instanceof LiveChatLaunchError ? `${error.message} (${error.code})`
      : `The agent could not keep this chat open with the requested tool permissions: ${error instanceof Error ? error.message : String(error)}. Check the agent CLI and send your message again. (LIVE_CHAT_LAUNCH_FAILED)` });
}

function withLivePromptInput(def: Parameters<typeof wireRunInput>[0]['def'], turn: LiveTurn | undefined) {
  // Amp retains plain stdin when its one-shot argv omits the stream input flag.
  return turn?.promptInputFormat ? { ...def, promptInputFormat: turn.promptInputFormat } : def;
}

function wireSpawnedInput({ scope, staged, child, warm, scratchSession, nativeDeleteReady }: {
  scope: ExecutorScope; staged: StagedLaunch; child: ChildProcess;
  warm: LiveTurn | undefined;
  scratchSession: boolean;
  nativeDeleteReady: (() => boolean) | undefined;
}) {
  const { admitted: { input, def, streamFormat, modelCatalog }, resources, cleanupStagedFiles, mcpBridge } = staged.prepared;
  return wireRunInput({
    ...(warm ? { warm } : {}), scope, input, def: withLivePromptInput(def, warm), streamFormat: warm?.rpc?.format ?? streamFormat, child, modelCatalog, cleanupStagedFiles,
    writtenMcpJsonPath: resources.writtenMcpJsonPath ?? privateBridgeConfigPath({ resources, mcpBridge }),
    mcpBridge, httpMcp: resources.preparedHttpMcp !== null, newMessageId: randomUUID,
    resolveBridgeProbeEntry: () => bridgeProbeEntryForRun({ scope, mcpBridge }, {}),
    scratchSession, childEnv: staged.childEnv, ...(nativeDeleteReady ? { nativeDeleteReady } : {}),
  }, {});
}

export async function handoffLaunch({ scope, staged }: { scope: ExecutorScope; staged: StagedLaunch }, _optional: NoOptions = {}): Promise<void> {
  const { prepared: { admitted: { input } }, childEnv } = staged;

  // Both live and one-shot transports spawn with the already-isolated cwd and environment.
  // Kept a synchronous call (no `await`) on purpose — see `spawnAgentChildProcess`'s own doc for
  // the microtask-timing race this avoids. The error branch's own cleanup/failBeforeSpawn calls are
  // async, which is fine: no child exists yet on that path, so nothing is racing a listener.
  const openCode = isOpenCodeAgent(input.agentId) ? staged.prepared.admitted.def : undefined;
  const spawn = (command: CommandInvocation, env = childEnv, reusable = false) => measureChildSpawn({ trace: scope.startupTrace,
    spawn: () => spawnAgentChildProcess({ input: { cwd: input.cwd, childEnv: env, invocation: command, openCode }, deps: {
      ...bridgeProbeOptions(scope.lifecycle, input.runId),
      spawn: scope.runtime.spawn, reusable, processRecorder: scope.options.processRecorder, processSupervisor: scope.options.processSupervisor } }),
  });
  // A live session can take ownership of the staged home during acquire.
  const scratchSession = staged.prepared.resources.preparedRunHome?.sessionPersistence === 'scratch';
  try {
    requireDeleteCardBeforeLaunch(scope, staged);
  } catch (error) {
    return failWarmLaunch({ scope, staged, error });
  }
  let warm;
  let refusal: string | undefined;
  if (scope.warm) {
    try {
      warm = await acquireLiveTurn({ scope, staged, refuse: cause => { refusal ??= cause; }, spawn: (live, env = childEnv) => {
        // A live launch carries the CLI's own arguments, which its session reads. A Windows shim
        // is wrapped only here, at spawn.
        const result = spawn(live.windowsVerbatimArguments ? live
          : scope.createCommandInvocation({ command: live.command, args: openCode ? [...live.args, '--print-logs'] : live.args, env }), env, true);
        if (result.kind === 'error') throw result.error;
        return { child: result.child, ready: waitForSpawnOrError(result.child) };
      } });
    } catch (error) {
      return failWarmLaunch({ scope, staged, error });
    }
  }
  try {
    await checkAcquiredTurn({ scope, staged, turn: warm?.turn, refusal });
  } catch (error) {
    // The turn already owns the live process, but no run input handler is attached yet.
    await stopUndispatchedTurn({ scope, turn: warm?.turn });
    return failWarmLaunch({ scope, staged, error });
  }
  return dispatchWithNativeDeleteProcess({ scope, staged, warm, spawn, scratchSession });
}

/** What is checked and said once the turn is known, before anything is dispatched to it. */
async function checkAcquiredTurn({ scope, staged, turn, refusal }: { scope: ExecutorScope; staged: StagedLaunch; turn: LiveTurn | undefined; refusal: string | undefined }) {
  // With no live turn, the run can still hold its deletes through the agent's one-run hook.
  const oneRunHook = Boolean(turn) || Boolean(scope.agentRuntime.strategies.for({ def: staged.prepared.admitted.def }).nativeDeleteProcess);
  requireLiveOnlyDeleteCard(scope, staged, oneRunHook && Boolean(scope.options.nativeDeleteApproval), refusal);
  await reportUnaskedPersonalTools({ scope, staged, turn });
  await reportUnaskedDeletes({ scope, staged, turn });
}

async function stopUndispatchedTurn({ scope, turn }: { scope: ExecutorScope; turn: LiveTurn | undefined }) {
  try {
    await turn?.stop();
  } catch (error) {
    scope.logger.warn({ message: `Could not stop the undispatched turn: ${describeErrorForLog({ err: error })}` });
  }
}

/** The chat's live process, or else one for this run alone when it has to ask before a call. */
async function acquireLiveTurn(admission: Parameters<NonNullable<ExecutorScope['warm']>['acquire']>[0]) {
  const { scope, staged: { prepared: { admitted: { input } } } } = admission;
  const warm = scope.warm!;
  const kept = input.liveChat || input.warmChat ? await warm.acquire(admission) : undefined;
  if (kept || (!scope.options.personalToolApproval && !scope.options.nativeDeleteApproval)) return kept;
  let cause: string | undefined;
  const turn = await warm.singleTurn({ ...admission, refuse: reason => { cause = reason; admission.refuse?.(reason); } });
  if (!turn) {
    requireDeleteCard(scope, admission.staged, cause);
    requireBrowserHook(scope, admission.staged);
  }
  return turn;
}

/** Whether this run's agent could hold its deletes for a card the host asked for. A host that passed
 * no approval port at all counts too when the run states full CLI access with the person's own MCP
 * servers, the shell or file writes on: nothing else would ask before those delete. Such a run is
 * refused without the card. */
function holdsDeletes(scope: ExecutorScope, { prepared }: StagedLaunch) {
  const { def, input } = prepared.admitted;
  if (scope.agentRuntime.strategies.for({ def }).liveChatWire?.nativeDeleteApproval !== 'supported') return false;
  if (scope.options.nativeDeleteApproval) return true;
  // All are on unless turned off, so a run that states nothing is covered too.
  return !scope.options.personalToolApproval && input.cliParity === true
    && (input.nativeCapabilities?.userMcp !== false || !cannotDeleteNatively(input));
}

type RunInput = StagedLaunch['prepared']['admitted']['input'];

/** With both native file writes and the shell off, the agent has no way of its own to delete. */
function cannotDeleteNatively({ nativeCapabilities }: RunInput) {
  return nativeCapabilities?.fileWrite === false && nativeCapabilities?.shell === false;
}

/** Refuses before anything starts when the host gave nothing that could ever show a delete card. */
function requireDeleteCardBeforeLaunch(scope: ExecutorScope, staged: StagedLaunch) {
  requireLiveOnlyDeleteCard(scope, staged, Boolean(scope.options.nativeDeleteApproval));
  if (!scope.options.nativeDeleteApproval && !scope.options.personalToolApproval) {
    requireDeleteCard(scope, staged, 'this app passed no delete approval port');
  }
}

/** A kept or warm chat with full CLI access that can delete, and whose person did not waive the card. */
function asksForLiveDeletes(input: RunInput) {
  if ((!input.liveChat && !input.warmChat) || !input.cliParity) return false;
  return !cannotDeleteNatively(input) && !waivesDeleteCard(input);
}

function requireLiveOnlyDeleteCard(scope: ExecutorScope, { prepared }: StagedLaunch, available: boolean, refusal = 'the live session could not start') {
  const { input, def } = prepared.admitted;
  if (available || !asksForLiveDeletes(input)) return;
  if (scope.agentRuntime.strategies.for({ def }).liveChatWire?.nativeDeleteApproval !== 'live-only') return;
  const cause = scope.options.nativeDeleteApproval ? refusal : 'this app passed no delete approval port';
  const message = deleteCardRefusalMessage({ agentName: def.name, cause });
  throw new LiveChatLaunchError(message, 'DELETE_APPROVAL_UNAVAILABLE');
}

/** Without the card nothing stops a delete, so only the user's own setting lets such a run start. */
function requireDeleteCard(scope: ExecutorScope, staged: StagedLaunch, cause = 'the agent did not open a live session') {
  if (!holdsDeletes(scope, staged)) return;
  const { input } = staged.prepared.admitted;
  if (waivesDeleteCard(input)) return;
  const { id: defId, name: agentName } = staged.prepared.admitted.def;
  throw new LiveChatLaunchError(deleteCardRefusalMessage({ agentName, cause: withProbeCause({ scope, defId, cause }) }), 'DELETE_APPROVAL_UNAVAILABLE');
}

// A plain one-shot process cannot hold a native action for a card.
function requireBrowserHook(scope: ExecutorScope, staged: StagedLaunch) {
  const { input } = staged.prepared.admitted;
  const browser = scope.options.personalToolApproval && input.chromeIntegration && staged.cli.args.includes('--chrome');
  if (browser) throw new Error('Native approval requires a working tool hook.');
}

/** A one-shot run of an agent that could have held its deletes says that nothing holds them now. */
async function reportUnaskedDeletes({ scope, staged, turn }: { scope: ExecutorScope; staged: StagedLaunch; turn: LiveTurn | undefined }) {
  const { input: { runId } } = staged.prepared.admitted;
  // A live turn holds deletes only when the host gave it a delete approval port.
  if ((turn && scope.options.nativeDeleteApproval) || !holdsDeletes(scope, staged)) return;
  await scope.lifecycle.emit({ runId, input: { event: 'agent', data: unaskedDeletesStatus() } });
}

function asksOverAcp({ personalServers, prepared }: StagedLaunch, turn: LiveTurn | undefined) {
  return !!personalServers && (turn?.rpc?.format ?? prepared.admitted.streamFormat) === 'acp-json-rpc';
}

/** A host that asked for approval cards is told when this launch can not show them. */
async function reportUnaskedPersonalTools({ scope, staged, turn }: { scope: ExecutorScope; staged: StagedLaunch; turn: LiveTurn | undefined }) {
  if (!scope.options.personalToolApproval || turn?.personalToolApproval === 'supported' || asksOverAcp(staged, turn)) return;
  // Staging found personal servers but no hook to enforce their approval requirements.
  if (staged.prepared.admitted.input.approvals === 'unattended' && staged.personalServers?.length) {
    throw new Error('The agent could not start with an approval hook for personal tools in this unattended run.');
  }
  const { input: { runId }, def } = staged.prepared.admitted;
  await scope.lifecycle.emit({ runId, input: { event: 'agent', data: unaskedPersonalToolsStatus({ agentName: def.name, servers: staged.personalServers }) } });
}

function dispatchStagedPrompt({ scope, staged, child, turn, stdinHandle, nativeDeleteReady }: {
  scope: ExecutorScope; staged: StagedLaunch; child: ChildProcess; turn: LiveTurn | undefined;
  stdinHandle: ReturnType<typeof wireSpawnedInput>;
  nativeDeleteReady: (() => boolean) | undefined;
}) {
  const { admitted: { streamFormat, input, def, modelCatalog, imageDelivery, overlay: { overlayDelivery } },
    cleanupStagedFiles, lock: { releaseStagedResources }, mcpBridge } = staged.prepared;
  return dispatchPrompt({ live: turn?.rpc, scope, streamFormat: turn?.rpc?.format ?? streamFormat, input,
    def: withLivePromptInput(def, turn), child, modelCatalog, cleanupStagedFiles, releaseStagedResources,
    mcpBridge, overlayDelivery, imageDelivery, stdinHandle, liveTurn: turn, personalServers: staged.personalServers,
    ...(nativeDeleteReady ? { nativeDeleteReady } : {}) });
}

/** A standalone hook stages before spawning, while dispatch still owns the synchronous spawn boundary. */
async function dispatchWithNativeDeleteProcess({ spawn, ...launch }: Omit<Parameters<typeof dispatchChild>[0], 'spawn' | 'nativeDeleteReady'> & {
  spawn: (command: CommandInvocation, env?: NodeJS.ProcessEnv) => SpawnAgentChildProcessResult;
}) {
  let standalone;
  try { standalone = launch.warm ? undefined : await prepareNativeDeleteProcess(launch); }
  catch (error) { return failWarmLaunch({ ...launch, error }); }
  return dispatchChild({ ...launch, nativeDeleteReady: standalone?.readiness, spawn: command => {
    const result = spawn(command, standalone?.env);
    standalone?.watch(result);
    return result;
  } });
}

async function dispatchChild({ scope, staged, warm, spawn, scratchSession, nativeDeleteReady }: {
  scope: ExecutorScope; staged: StagedLaunch;
  warm: { child: ChildProcess; turn: LiveTurn } | undefined;
  scratchSession: boolean;
  spawn: (command: CommandInvocation) => SpawnAgentChildProcessResult;
  nativeDeleteReady?: (() => boolean) | undefined;
}): Promise<void> {
  const { prepared, invocation } = staged;
  const { admitted: { input, def }, resources, lock } = prepared;
  const { releaseRuntimeLock, releaseStagedResources, selectedModel } = lock;
  const spawnResult = warm ? { kind: 'ok' as const, child: warm.child } : spawn(invocation);
  if (spawnResult.kind === 'error') {
    await releaseStagedResources();
    await scope.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause: spawnResult.error, message: `AgentExecutor: spawn threw synchronously for agent "${def.id}": ${errorMessageOf({ error: spawnResult.error })}` },
    );
    return;
  }
  const child = spawnResult.child;

  // Registered before the spawn-confirmation await below, for the same reason
  // `wireChildLifecycle` is: a child that exits immediately must not slip past the listener.
  // `'exit'` rather than `'close'` on purpose — a `runtimeLock` guards state the *process* reads,
  // so the process being gone is the release condition, not its stdio pipes draining (which a
  // grandchild inheriting them can delay arbitrarily). A spawn that never produced a process at
  // all emits no `'exit'`, and is covered instead by `releaseStagedResources` on the reject path.
  if (warm) releaseRuntimeLock();
  else child.once('exit', releaseRuntimeLock);

  const liveTurn = warm?.turn;
  const stdinHandle = wireSpawnedInput({ scope, staged, child, warm: liveTurn, scratchSession, nativeDeleteReady });
  const runId = input.runId;

  try {
    if (!warm) await confirmChildSpawned({ input: { runId: input.runId, def, child }, deps: { releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } });
  } catch (error) {
    scope.liveRunInputs.delete(runId);
    scope.liveRunRelays.delete(runId);
    throw error;
  }

  // Now — and only now — is there a live process that could consume the locked side effect, so
  // this is where a def's handoff watcher starts. Deliberately not awaited: the whole point is to
  // release the lock as soon as the child confirms the handoff, in parallel with this run
  // continuing. Rejection releases too — a lock stuck open because a watcher threw is strictly
  // worse than releasing early (see `RuntimeLockHold.waitForHandoff`'s own doc).
  armHandoffWatcher({ runtimeLockHold: lock.hold, handoffInput: { logFilePath: resources.preparedLogFile?.path, model: selectedModel, processExited: lock.processExited }, release: releaseRuntimeLock }
  );

  await dispatchStagedPrompt({ scope, staged, child, turn: liveTurn, stdinHandle, nativeDeleteReady });
  scope.warm?.settlePrompt({ runId, delivered: true });
}
