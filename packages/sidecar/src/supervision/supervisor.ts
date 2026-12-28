/**
 * Process signal handlers belong to the host boot wrapper, not the spawn loop: registering
 * them on each automatic respawn would leak another set of global listeners. Retry
 * decisions stay in the pure policy so backoff rules need neither real timers nor children.
 * Construction is safe to import in tests because it does not invoke the host bootstrap.
 */
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { recordMonitoringSymptom, type MonitoringSymptomCounter } from '@jini-ai/core/contracts/observability-module';
import { observed, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createLivenessWatch, type DaemonLivenessProbe } from "./liveness-watch.js";
import type { RespawnDecision, RespawnPolicy } from "./respawn-policy.js";

const READINESS_TIMEOUT_MS = 30_000;

export type DaemonProcessSubscription =
  | { event: "exit"; listener: (input: { code: number | null; signal: NodeJS.Signals | null }) => void }
  | { event: "error"; listener: (input: { error: Error }) => void };

export interface SpawnedDaemonProcess {
  readonly pid?: number | undefined;
  on(input: DaemonProcessSubscription): void;
  kill(requiredArgs: Record<string, never>, optionalArgs?: { signal?: NodeJS.Signals }): boolean;
  /** Close the host-owned stdin pipe to request graceful shutdown on Windows. */
  closeStdin?(requiredArgs: Record<string, never>, optionalArgs?: Record<string, never>): void;
}

/** Scheduling must defer run until after schedule returns; the returned function cancels it. */
export interface SupervisorScheduler {
  schedule(input: { delayMs: number; run: () => void }): () => void;
}

export type SupervisorEvent =
  | { type: "spawn"; at: number; pid: number | undefined; attempt: number }
  | { type: "exit"; at: number; pid: number | undefined; code: number | null; signal: NodeJS.Signals | null; deliberate: boolean }
  | { type: "failure"; at: number; reason: string; decision?: RespawnDecision; errorId?: string };

export interface DaemonSupervisorRequired {
  spawnDaemonProcess: () => SpawnedDaemonProcess;
  terminateProcess: (input: { child: SpawnedDaemonProcess }) => void | Promise<void>;
  policy: RespawnPolicy;
  now: () => number;
  scheduler: SupervisorScheduler;
  classifyExit: (input: { code: number | null; signal: NodeJS.Signals | null }) => { isPortConflict: boolean; reason: string };
  failureReporter: { clear(): void; record(input: { reason: string }): void };
  logger: { emit(event: SupervisorEvent): void };
  /** Discovery is host-owned; true only for this live child identity. */
  readiness?: { isReady(input: { pid: number }): Promise<boolean> };
  /** Optional live health check after this child publishes readiness. */
  liveness?: DaemonLivenessProbe;
}
export interface DaemonSupervisorOptions {
  reporter?: Pick<ErrorReporter, "record"> | undefined;
  monitoring?: MonitoringSymptomCounter;
  onDemandCooldownMs?: number;
  quietRoutineLifecycle?: boolean;
  /** Normal exit codes that park until demand or manual restart, without charging the retry budget. */
  parkedExitCodes?: readonly number[];
  formatGiveUp?: (input: { decision: Extract<RespawnDecision, { action: "give-up" }>; lastReason: string }) => string;
}
export interface DaemonSupervisorActionResult { ok: boolean; reason?: string }
/** Lifecycle inspection; running describes a child, not discovery readiness. */
export type DaemonSupervisorState = "stopped" | "running" | "parked" | "shutting-down";
export interface DaemonSupervisor {
  /** Inspect lifecycle synchronously without starting a child or changing retry policy. */
  getState(): DaemonSupervisorState;
  /** Child refused intake before its normal park exit. Demand waits for exit before replacing it. */
  markParking(requiredArgs: { pid: number }, optionalArgs?: Record<string, never>): void;
  start(): void;
  restart(): DaemonSupervisorActionResult;
  ensureStarted(): DaemonSupervisorActionResult;
  shutdown(): void;
  isReady(): boolean;
  ensureReady(requiredArgs: Record<string, never>, optionalArgs?: { signal?: AbortSignal }): Promise<void>;
}

interface ChildState {
  child: SpawnedDaemonProcess;
  exited: boolean;
  // Deliberate replacement and shutdown exits must not feed the crash/respawn budget.
  deliberate: boolean;
  replaceAfterExit: boolean;
  stopping: boolean;
  parking: boolean;
  cancelStallWatch?: (() => void) | undefined;
}

function giveUpReason({ decision, lastReason }: { decision: Extract<RespawnDecision, { action: "give-up" }>; lastReason: string }): string {
  if (decision.kind === "port-conflict") return `gave up after ${decision.attempts} consecutive port conflicts: ${lastReason}`;
  return `gave up after ${decision.attempts} attempts in ${Math.round(decision.windowMs / 1000)}s: ${lastReason}`;
}

interface SupervisorContext {
  deps: DaemonSupervisorRequired;
  options: DaemonSupervisorOptions;
  cooldown: number;
  formatGiveUp: NonNullable<DaemonSupervisorOptions["formatGiveUp"]>;
  watchLiveness: ReturnType<typeof createLivenessWatch>;
  parkedExitCodes: Set<number>;
  parked: boolean;
  current: ChildState | undefined;
  cancelRetry: (() => void) | undefined;
  // Terminal shutdown is a one-way latch, unlike a tripped retry cap. A restart racing
  // host teardown must not resurrect a child that the host is actively trying to kill.
  terminating: boolean;
  spawnAttempts: number;
  lastOnDemandAttemptAt: number | undefined;
  readyChild: ChildState | undefined;
  readyWork: Promise<void> | undefined;
  discoveryWork: Promise<void> | undefined;
  cancelReadiness: ((error?: Error) => void) | undefined;
}

function isCurrentLive(context: SupervisorContext, { candidate }: { candidate: ChildState | undefined }): boolean {
  return candidate !== undefined && context.current === candidate && !context.terminating && !candidate.exited && !candidate.stopping && !candidate.parking;
}

function isReady(context: SupervisorContext): boolean {
  return context.readyChild !== undefined && isCurrentLive(context, { candidate: context.readyChild });
}

/** An exited child can still own unfinished termination work. O(1), no process effects. */
function hasUnreapedChild(context: SupervisorContext): boolean {
  return context.current !== undefined && (!context.current.exited || context.current.stopping);
}

function watchReadyChild(context: SupervisorContext, candidate: ChildState): void {
  const { pid } = candidate.child;
  // A probe belongs to the discovered child, and lifecycle transitions cancel its timers.
  if (pid !== undefined) candidate.cancelStallWatch = context.watchLiveness?.(pid);
}

function markReady(context: SupervisorContext, candidate: ChildState): void {
  candidate.cancelStallWatch?.();
  context.readyChild = candidate;
  watchReadyChild(context, candidate);
  context.deps.failureReporter.clear();
}

/** Discovery outlives individual request deadlines; never re-enter the demand cooldown.
 * O(1) state and at most one discovery read per 250ms, excluding the injected read itself. */
function waitForReady(context: SupervisorContext): Promise<void> {
  const { deps } = context;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let cancelPoll: (() => void) | undefined;
    context.cancelReadiness = (error = new Error("shutting down")) => finish(error);
    function finish(error?: Error): void {
      if (settled) return;
      settled = true; cancelPoll?.(); context.cancelReadiness = undefined;
      if (error) reject(error); else resolve();
    }
    async function poll(): Promise<void> {
      if (settled) return;
      const candidate = context.current;
      try {
        if (candidate?.child.pid !== undefined && isCurrentLive(context, { candidate })) {
          const discovered = await deps.readiness!.isReady({ pid: candidate.child.pid });
          // The read may have crossed an exit/replacement or terminal shutdown.
          if (discovered && !settled && isCurrentLive(context, { candidate })) {
            markReady(context, candidate); finish(); return;
          }
        }
      } catch { /* Missing or partly-published discovery is not readiness; keep waiting. */ }
      if (!settled) cancelPoll = deps.scheduler.schedule({ delayMs: 250, run: () => { void poll(); } });
    }
    void poll();
  });
}

/** One monitor spans demand and replacement; background shutdown rejection is observed.
 * @complexity O(1) state; one PID probe immediately, then at most once per 250ms until ready.
 */
function discoverReadiness(context: SupervisorContext): Promise<void> {
  if (!context.discoveryWork) {
    const discovery = waitForReady(context).finally(() => { if (context.discoveryWork === discovery) context.discoveryWork = undefined; });
    context.discoveryWork = discovery;
    /* Parking or shutdown also ends caller-free discovery. */
    observed({ promise: discovery });
  }
  return context.discoveryWork;
}

/** Return immediate readiness outcomes before starting or joining discovery. O(1) time/space. */
function readinessPreflight(
  context: SupervisorContext, { signal }: { signal: AbortSignal | undefined }
): Promise<void> | undefined {
  const { deps } = context;
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (context.terminating) return Promise.reject(new Error("shutting down"));
  if (isReady(context)) return Promise.resolve();
  if (!deps.readiness) return Promise.reject(new Error("readiness port is not configured"));
  return undefined;
}

function ensureReady(context: SupervisorContext, _required: Record<string, never>, { signal }: { signal?: AbortSignal } = {}): Promise<void> {
  const { deps } = context;
  const preflight = readinessPreflight(context, { signal });
  if (preflight !== undefined) return preflight;
  // A shared discovery may already exist; this demand still has to request replacement after
  // the retiring child exits. Reuse that discovery rather than canceling its current waiters.
  if (context.current?.parking) ensureStarted(context);
  if (!context.readyWork) {
    const start = ensureStarted(context);
    if (!start.ok) return Promise.reject(new Error(start.reason));
    // A slow healthy child must keep being discovered after an HTTP caller gives up.
    // Share the monitor across subsequent demands; shutdown or parking cancels polling.
    // A parked waiter's cleanup must not clear a fresh wake's discovery or request work.
    const ready = readinessDeadline({ work: discoverReadiness(context), scheduler: deps.scheduler }).finally(() => { if (context.readyWork === ready) context.readyWork = undefined; });
    context.readyWork = ready;
  }
  return signal ? awaitForCaller({ work: context.readyWork, signal }) : context.readyWork;
}

function reportFailure(
  { deps }: SupervisorContext, reason: string, { decision, errorId }: { decision?: RespawnDecision; errorId?: string | undefined } = {},
): void {
  orFallbackSync({ work: () => deps.failureReporter.record({ reason }), fallback: undefined, step: "Save daemon failure" });
  orFallbackSync({
    work: () => deps.logger.emit({ type: "failure", at: deps.now(), reason,
      ...(decision === undefined ? {} : { decision }), ...(errorId === undefined ? {} : { errorId }) }),
    fallback: undefined, step: "Emit daemon failure",
  });
}

function reportLifecycleFault(
  context: SupervisorContext, { error, step, reason }: { error: unknown; step: string; reason: string },
): void {
  const { reporter } = context.options;
  const errorId = reporter === undefined ? undefined : recordFailureReference({ error, step, operation: "sidecar.supervisor" }, { reporter });
  reportFailure(context, reason, { errorId });
}

function cancelPendingRetry(context: SupervisorContext): void {
  const cancelRetry = context.cancelRetry;
  cancelRetry?.(); context.cancelRetry = undefined;
}

function terminate(context: SupervisorContext, state: ChildState): void {
  const { deps } = context;
  state.stopping = true;
  state.cancelStallWatch?.();
  function stopped(): void {
    state.stopping = false;
    if (context.current === state && state.exited && state.replaceAfterExit && !context.terminating) attemptSpawn(context);
  }
  function failed(error: unknown): void {
    state.stopping = false;
    state.replaceAfterExit = false;
    // A failed replacement must not suppress recovery from a later crash.
    state.deliberate = false;
    if (context.current === state) {
      // A failed stop leaves a ready child in service, so restore its canceled liveness watch.
      if (isReady(context)) watchReadyChild(context, state);
      reportLifecycleFault(context, { error, step: "Stop daemon", reason: "failed to stop daemon" });
    }
  }
  try {
    const result = deps.terminateProcess({ child: state.child });
    if (result !== undefined) { void result.then(stopped, failed); return; }
    stopped();
  } catch (error) {
    failed(error);
  }
}

function handleUnexpectedExit(context: SupervisorContext, code: number | null, signal: NodeJS.Signals | null): void {
  const { deps, parkedExitCodes, formatGiveUp } = context;
  // Recognize the host's normal park code before classification can charge a crash or bind failure.
  if (code !== null && parkedExitCodes.has(code)) {
    context.parked = true; cancelPendingRetry(context); context.cancelReadiness?.(new Error("daemon parked"));
    context.readyChild = undefined; context.readyWork = undefined; context.discoveryWork = undefined;
    return;
  }
  const classification = deps.classifyExit({ code, signal });
  reportFailure(context, classification.reason);
  const decision = deps.policy.recordFailure({ isPortConflict: classification.isPortConflict });
  if (decision.action === "give-up") {
    reportFailure(context, formatGiveUp({ decision, lastReason: classification.reason }), { decision });
    return;
  }
  context.cancelRetry = deps.scheduler.schedule({ delayMs: decision.delayMs, run: () => {
    context.cancelRetry = undefined;
    // Count executed recovery attempts so a canceled retry does not count as a restart.
    recordMonitoringSymptom({ counter: context.options.monitoring, symptom: "daemon.restart.unexpected" }, { reporter: context.options.reporter });
    attemptSpawn(context);
  } });
}

function watchStartupStall(context: SupervisorContext, candidate: ChildState): void {
  const { deps, options } = context;
  // A stalled startup requires a configured readiness signal, including when no request waits.
  if (!options.monitoring || !deps.readiness || candidate.child.pid === undefined) return;
  candidate.cancelStallWatch = deps.scheduler.schedule({ delayMs: READINESS_TIMEOUT_MS, run: () => {
    // Process identity excludes a replaced child or one intentionally shutting down or parking.
    if (!isCurrentLive(context, { candidate }) || context.readyChild === candidate) return;
    recordMonitoringSymptom({ counter: options.monitoring, symptom: "daemon.stalled" }, { reporter: options.reporter });
  } });
  void discoverReadiness(context);
}

function attemptSpawn(context: SupervisorContext): void {
  const { deps, options } = context;
  if (context.terminating || context.parked || hasUnreapedChild(context)) return;
  // A new attempt must not inherit a stale readiness failure from an earlier child.
  deps.failureReporter.clear();
  let child: SpawnedDaemonProcess;
  try { child = deps.spawnDaemonProcess(); }
  catch (error) { reportLifecycleFault(context, { error, step: "Start daemon", reason: "failed to start daemon" }); return; }
  const state: ChildState = { child, exited: false, deliberate: false, replaceAfterExit: false, stopping: false, parking: false };
  // Assign synchronously: run-to-completion makes request-driven recovery single-flight
  // without a lock or an await between checking the current child and publishing it.
  context.current = state;
  // A respawn ends every run in flight. Timestamped lifecycle events let operators
  // correlate apparently stalled work with a replacement, including deliberate exits
  // when routine lifecycle logging is enabled.
  context.spawnAttempts++;
  if (!options.quietRoutineLifecycle || context.spawnAttempts > 1) {
    deps.logger.emit({ type: "spawn", at: deps.now(), pid: child.pid, attempt: context.spawnAttempts });
  }
  subscribeToChild(context, state);
  watchStartupStall(context, state);
  // Cold construction and an idle park do no discovery. A replacement must still publish
  // readiness when no caller is waiting; reuse the current monitor if startup is ongoing.
  if (context.spawnAttempts > 1 && deps.readiness) void discoverReadiness(context);
}

// Wait for a still-live child to exit before replacement: spawning alongside it would
// collide on its listening port and manufacture the bind failure we are recovering from.
function forceFreshSpawn(context: SupervisorContext): void {
  context.parked = false;
  if (context.current?.stopping) { context.current.replaceAfterExit = true; return; }
  if (context.current !== undefined && !context.current.exited) {
    if (context.current.replaceAfterExit) return;
    context.current.deliberate = true;
    context.current.replaceAfterExit = true;
    terminate(context, context.current);
    return;
  }
  attemptSpawn(context);
}

function subscribeToChild(context: SupervisorContext, state: ChildState): void {
  const { deps, options } = context;
  const { child } = state;
  // Missing scripts/permissions are not transient crashes: repeating the broken spawn
  // on backoff only burns the retry cap. Manual or cooldown-limited recovery can try
  // again after the underlying launch problem is repaired.
  child.on({ event: "error", listener: ({ error }) => {
    if (context.current !== state || state.exited) return;
    // Spawn failure has no pid and never emits exit. A live child's error may instead be a failed kill.
    if (child.pid === undefined) state.exited = true;
    reportLifecycleFault(context, child.pid === undefined
      ? { error, step: "Start daemon", reason: "failed to start daemon" }
      : { error, step: "Run daemon", reason: "daemon process error" });
  } });
  child.on({ event: "exit", listener: ({ code, signal }) => {
    if (context.current !== state || state.exited) return;
    state.exited = true;
    state.cancelStallWatch?.();
    if (!options.quietRoutineLifecycle || !state.deliberate) {
      deps.logger.emit({ type: "exit", at: deps.now(), pid: child.pid, code, signal, deliberate: state.deliberate });
    }
    if (context.terminating) return;
    if (state.replaceAfterExit) {
      if (!state.stopping) attemptSpawn(context);
      return;
    }
    if (!state.deliberate) handleUnexpectedExit(context, code, signal);
  } });
}

function ensureStarted(context: SupervisorContext): DaemonSupervisorActionResult {
  const { deps, cooldown } = context;
  if (context.terminating) return { ok: false, reason: "shutting down" };
  if (context.current?.parking && !context.current.exited) {
    context.current.replaceAfterExit = true;
    return { ok: true };
  }
  // A scheduled retry keeps its own backoff; request traffic must not accelerate it.
  if (hasUnreapedChild(context) || context.cancelRetry !== undefined) return { ok: true };
  // Parking is healthy idleness: wake immediately, retaining all earlier crash history.
  if (context.parked) {
    context.lastOnDemandAttemptAt = deps.now(); forceFreshSpawn(context);
    return { ok: true };
  }
  // Single-flight alone cannot stop a storm against a durably broken launch. The 30s
  // default floor matches the standard backoff ceiling, bounding traffic-driven retries
  // to the same worst-case rate as timer-driven recovery after a cap or spawn failure.
  const now = deps.now();
  if (context.lastOnDemandAttemptAt !== undefined && now - context.lastOnDemandAttemptAt < cooldown) return { ok: false, reason: "cooling down before trying again" };
  context.lastOnDemandAttemptAt = now;
  deps.policy.reset(); forceFreshSpawn(context);
  return { ok: true };
}

function createSupervisorActions(context: SupervisorContext): DaemonSupervisor {
  const { deps } = context;
  return {
    isReady: () => isReady(context),
    ensureReady: (_required, optional = {}) => ensureReady(context, _required, optional),
    markParking({ pid }, _optional = {}) {
      if (!context.current || context.current.child.pid !== pid || context.current.exited || context.terminating) return;
      context.current.parking = true;
      context.current.cancelStallWatch?.();
      context.readyChild = undefined;
    },
    getState() {
      if (context.terminating) return "shutting-down";
      if (context.parked) return "parked";
      return context.current !== undefined && !context.current.exited ? "running" : "stopped";
    },
    start() { if (context.cancelRetry === undefined) attemptSpawn(context); },
    restart() {
      if (context.terminating) return { ok: false, reason: "shutting down" };
      cancelPendingRetry(context); deps.policy.reset(); forceFreshSpawn(context);
      return { ok: true };
    },
    ensureStarted() { return ensureStarted(context); },
    shutdown() {
      if (context.terminating) return;
      context.terminating = true; cancelPendingRetry(context); context.cancelReadiness?.();
      if (context.current === undefined) return;
      context.current.deliberate = true; context.current.replaceAfterExit = false;
      if (!context.current.exited && !context.current.stopping) terminate(context, context.current);
    },
  };
}

/**
 * Wire a caller-owned process lifecycle to retry decisions without global handlers or host defaults.
 * @param deps Required process, policy, clock, scheduler, readiness and observability ports.
 * @param options On-demand cooldown, park exit codes, routine-event suppression and give-up formatter.
 * @returns Inspectable lifecycle with idempotent start, demand wake, manual replacement and terminal shutdown.
 * @throws RangeError for a negative or non-finite cooldown or invalid liveness timing.
 * @complexity O(1) state/work per event, excluding injected ports and policy window pruning.
 */
export function createDaemonSupervisor(deps: DaemonSupervisorRequired, options: DaemonSupervisorOptions = {}): DaemonSupervisor {
  const cooldown = options.onDemandCooldownMs ?? 30000;
  if (!Number.isFinite(cooldown) || cooldown < 0) throw new RangeError("onDemandCooldownMs must be finite and non-negative");
  const formatGiveUp = options.formatGiveUp ?? giveUpReason;
  const parkedExitCodes = new Set(options.parkedExitCodes);
  const context: SupervisorContext = {
    deps, options, cooldown, formatGiveUp, parkedExitCodes,
    watchLiveness: createLivenessWatch({ probe: deps.liveness, counter: options.monitoring, reporter: options.reporter, scheduler: deps.scheduler }),
    parked: false,
    current: undefined,
    cancelRetry: undefined,
    terminating: false,
    spawnAttempts: 0,
    lastOnDemandAttemptAt: undefined,
    readyChild: undefined,
    readyWork: undefined,
    discoveryWork: undefined,
    cancelReadiness: undefined,
  };
  return createSupervisorActions(context);
}

/** Bound demand waits without cancelling shared discovery. O(1) timers and handlers per wait. */
function readinessDeadline({ work, scheduler }: { work: Promise<void>; scheduler: SupervisorScheduler }, _options = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = scheduler.schedule({ delayMs: READINESS_TIMEOUT_MS, run: () => reject(new Error("daemon readiness timed out")) });
    work.then(() => { cancel(); resolve(); }, error => { cancel(); reject(error); });
  });
}

/** Cancellation belongs to one caller; it cannot cancel another caller's startup. */
function awaitForCaller({ work, signal }: { work: Promise<void>; signal: AbortSignal }): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export { createKeyedSerializer, type KeyedSerializer } from "./keyed-serializer.js";
export { createChildTransitions, type ChildTransition, type ChildTransitions } from "./child-transitions.js";
export { createChildEntries, type ChildExit, type ObservedServer, type ChildEntry, type ChildEntriesRequired, type ChildEntries } from "./child-entries.js";
