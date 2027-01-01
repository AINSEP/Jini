import { randomUUID } from "node:crypto";

import type { ErrorReporter } from "@jini-ai/core/errors/reporter";

import type { AgentRunTrackingOutcome } from "@jini-ai/core/contracts/observability";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import type { Tracker, TrackerSpan } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { createConsoleLogger } from "@jini-ai/core/primitives";

import type { ChatMessage } from "../../core/messages.js";
import type { DurableRecovery, RecoveryTrigger, RunIdPolicy } from "../../core/durable-runs/ports.js";
import type { RunSettlement } from "../../core/durable-runs/run-contracts.js";
import { reportSafely, type RunLogPort, type RunTimerPort } from "../../core/durable-runs/run-finalizer.js";
import { runContentFromEvents, runEventsForSave } from "../../core/run-events/entry.js";

import { createFollower, delay, probeRun, writeWithRetry, type Follower } from "./bounded-follow.js";
import { createCheckpointer } from "./checkpointer.js";
import type { RunDaemonClient, RunFinalizerLedger, TranslateRunFrame } from "./ports.js";
import { createRecoveryBinding, type RecoveryBinding } from "./recovery-binding.js";
import { createStreamReader } from "./stream.js";
import { interruptionEvents, makeWatch, stopWatch, watchable, type Watch } from "./watch-state.js";

/**
 * Follows an accepted assistant run regardless of client lifetime. The ledger
 * fences every write to the current attempt, and fresh daemon status directs
 * durable recovery when a stream drops or stops making progress.
 */
export interface AssistantRunFinalizerOptions {
  readonly ledger: RunFinalizerLedger;
  readonly daemon: RunDaemonClient;
  readonly isDaemonRunId: RunIdPolicy;
  readonly translateRunFrame: TranslateRunFrame;
  readonly savedWorkNotice: string;
  readonly mintRunId?: () => string;
  readonly checkpointTimers?: RunTimerPort;
  readonly log?: RunLogPort;
  /** Reset the serving process quiet clock only after the last watch releases its resources. */
  readonly onBecameIdle?: () => void;
  /** Host-owned run resources recheck durable liveness when an attempt observer ends. A failed
   * observer alone is not proof of a terminal run. No lifetime stream is added for this hook. */
  readonly onAttemptEnded?: (required: { runId: string }) => Promise<void>;
  /** Previous daemon, used only for adopted watches; new sends always use the current daemon. */
  readonly recoveryDaemon?: RunDaemonClient;
  readonly now?: () => number;
  /** Host admission for boot repair: `leave-owned` keeps a turn out of generic recovery (such as scheduled turns).
   * Read at call time so a shared finalizer can have it installed after construction. */
  admit?: NonNullable<Parameters<RunFinalizerLedger["reconcileInterrupted"]>[1]>["admit"];
  /** Wait between reconnects when the stream drops but the daemon still has the run. */
  readonly reconnectDelayMs?: number;
  /** Reconnects before resolving uncertainty. Runs with fresh live proof keep watching. */
  readonly maxReconnects?: number;
  /** Hard window without live proof, including stalled event requests/streams. Default 120 s.
   * A final status probe can add at most statusTimeoutMs; HTTP availability alone is not proof. */
  readonly resolutionTimeoutMs?: number;
  /** Bound every status probe, including boot discovery and the final liveness check. Default 5 s. */
  readonly statusTimeoutMs?: number;
  /** The deadline timer port; tests advance recovery deadlines without real sleeps or module mocks. */
  readonly scheduler?: RunTimerPort;
  /** Override the size-based interval between in-flight checkpoints; tests pass 0. */
  readonly checkpointIntervalMs?: number;
  /** Reconnect a dropped events stream from the last applied frame (passed to
   * `daemon.openEvents` as `afterCursor`); a position refused with 400 or 409 is forgotten and the
   * next connection replays the whole run. Default false: every connection replays the whole run. */
  readonly resumeFromCursor?: boolean;
  /** How many times a terminal write, and the checkpoint before a hand-off to recovery, are tried,
   * `reconnectDelayMs` apart. Default 1. */
  readonly writeAttempts?: number;
  /** Records why a checkpoint write failed. Read at each failure, so a host may install it later. */
  reporter?: Pick<ErrorReporter, "record">;
  /** While another watch of the same run is live when one ends, keep remembering that this finalizer
   * launched the attempt, so later probes and cancels still go to the current daemon. Default false. */
  readonly keepLaunchedForLiveSuccessor?: boolean;
  /** Add each attempt's timing summary to its saved events. Default true. */
  readonly runTiming?: boolean;
  /** Optional span facade for recording watch outcomes. */
  readonly tracker?: Pick<Tracker, "trace">;
  readonly verifyChildDead?: (required: { pid: number; startedAt: string }, optional: {}) => Promise<boolean>;
  readonly supportsNativeResume?: (required: { agentId: string }, optional: {}) => boolean;
}

export interface AssistantRunFinalizer {
  recover: DurableRecovery["recover"];
  /** Serving boot only: adopt persisted runs and resolve interruptions/uncertainty within a bound. */
  reconcileInterrupted(required?: { now?: number }, optional?: {}): Promise<number>;
  /**
   * Starts watching `message`'s run, if it is an in-flight daemon run not already watched. A no-op for
   * a user turn, a terminal turn, a turn with no run id, or an ID rejected by the host classifier.
   */
  watch(input: { principalId: string; conversationId: string; message: ChatMessage }, optional?: { daemon?: RunDaemonClient; attemptBase?: AgentEvent[]; queuedAt?: number }): void;
  /** Resolves when every watch started so far has settled or failed to persist. For tests. */
  idle(): Promise<void>;
  /** How many runs are being watched right now. */
  activeCount(): number;
}

/** The host options that default to off or to the earlier behavior. */
function optionalBehavior({ options }: { options: AssistantRunFinalizerOptions }) {
  return {
    writeAttempts: Math.max(1, Math.trunc(options.writeAttempts ?? 1)),
    resumeFromCursor: options.resumeFromCursor ?? false,
    runTiming: options.runTiming ?? true,
    keepLaunchedForLiveSuccessor: options.keepLaunchedForLiveSuccessor ?? false,
  };
}

function recoverySettings({ options }: { options: AssistantRunFinalizerOptions }, _optional = {}) {
  return { reconnectDelayMs: options.reconnectDelayMs ?? 2_000, maxReconnects: Math.max(0, options.maxReconnects ?? 30),
    resolutionTimeoutMs: options.resolutionTimeoutMs ?? 120_000, statusTimeoutMs: options.statusTimeoutMs ?? 5_000 };
}

/** Following and status probes need a deadline even if the host supplies no scheduler. */
const defaultTimers: RunTimerPort = {
  schedule({ delayMs, run }) {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
};

/** Trailing progress should allow an idle Node host to exit. */
const unrefTimers: RunTimerPort = {
  schedule({ delayMs, run }) {
    const timer = setTimeout(run, delayMs);
    timer.unref();
    return () => { clearTimeout(timer); };
  },
};

/** Default diagnostic sink; cleanup errors are reduced to their class and code. */
const consoleLogger = createConsoleLogger({ prefix: "[assistant-run-finalizer]" });
const consoleRunLog: RunLogPort = {
  error({ operation, runId, error }) {
    // A checkpoint is retried; a watch failure ends observation of this attempt.
    const action = operation === "checkpoint" ? "checkpoint of" : "watching";
    consoleLogger.error({ message: `${action} run ${runId} failed` }, { error });
  },
  warn: ({ operation, runId, error }) => consoleLogger.warn({
    message: operation === "write-retry" ? `write for run ${runId} failed; trying again` : "attempt resource cleanup unavailable",
  }, { error }),
};

/** What a terminal write needs. `ledger` is the host's own object, called as `ledger.settle(...)`. */
interface SettlePorts {
  readonly ledger: Pick<RunFinalizerLedger, "settle">;
  readonly now: () => number;
  /** A rejected write is tried again after `reconnectDelayMs`, waited through `timers`. */
  readonly timers: RunTimerPort;
  readonly reconnectDelayMs: number;
  readonly writeAttempts: number;
  readonly log: RunLogPort;
}
/** What the hand-off of a watch to recovery needs on top of a terminal write. */
interface HandOffPorts extends SettlePorts {
  readonly ledger: Pick<RunFinalizerLedger, "settle" | "checkpoint">;
  readonly recovery: DurableRecovery | undefined;
  readonly savedWorkNotice: string;
}
/** The watches in progress and what the start and the end of one need. */
interface Registry {
  readonly active: Map<string, { watch: Watch; done: Promise<void> }>;
  readonly tracker: AssistantRunFinalizerOptions["tracker"];
  readonly follower: Follower;
  readonly log: RunLogPort;
  readonly onBecameIdle: () => void;
  readonly keepLaunchedForLiveSuccessor: boolean;
  readonly attemptEnded: RecoveryBinding["attemptEnded"];
  /** Asks the host's handler at every watch end, never cached: a host may install it after construction. */
  onAttemptEnded(required: { runId: string }, optional?: {}): Promise<void> | undefined;
}

/** Stop progress scheduling and await the ledger's atomic terminal write; persistence errors propagate. */
async function settle(
  { ports, watch, status, events }: { ports: SettlePorts; watch: Watch; status: RunSettlement["status"]; events: AgentEvent[] },
  _optional = {},
): Promise<void> {
  stopWatch({ watch });
  const settlement: RunSettlement = {
    conversationId: watch.conversationId,
    messageId: watch.messageId,
    runId: watch.runId,
    status,
    content: runContentFromEvents({ events }),
    events: runEventsForSave({ events }),
    endedAt: ports.now(),
  };
  await retried({ ports, runId: watch.runId, write: () => ports.ledger.settle(settlement) });
}

function retried({ ports, runId, write }: { ports: SettlePorts; runId: string; write: () => Promise<unknown> }): Promise<void> {
  return writeWithRetry({
    timers: ports.timers, delayMs: ports.reconnectDelayMs, attempts: ports.writeAttempts, log: ports.log, runId, write,
  });
}

async function recoverWatch({ ports, watch, trigger }: { ports: HandOffPorts; watch: Watch; trigger: RecoveryTrigger }, _optional = {}): Promise<void> {
  const events = interruptionEvents({ watch });
  stopWatch({ watch });
  await retried({ ports, runId: watch.runId, write: () => ports.ledger.checkpoint({
    conversationId: watch.conversationId, messageId: watch.messageId, runId: watch.runId,
    content: runContentFromEvents({ events }), events: runEventsForSave({ events }),
  }) });
  if (!ports.recovery) {
    // Only a fresh status 404 selects "stream". Reconnect/deadline exhaustion is uncertain;
    // without durable recovery's budget and session quarantine, retain this run's saved row.
    if (trigger !== "stream") return;
    await settle({ ports, watch, status: "canceled", events: [...events, { kind: "status", label: ports.savedWorkNotice }] });
    return;
  }
  // A launch can still be committing after durable acceptance. Space repeated missing-run
  // probes so its short grace window cannot turn into a hot loop of adopted watches.
  await delay({ timers: ports.timers, ms: ports.reconnectDelayMs });
  await ports.recovery.recover({ messageId: watch.messageId, expectedRunId: watch.runId, trigger }, {});
}

async function retainLive({ recovery, watch }: { recovery: DurableRecovery | undefined; watch: Watch }, _optional = {}): Promise<boolean> {
  // A legacy live watch has no durable recovery owner to consult.
  if (!recovery) return true;
  // follow/readWithinBound are recovery's live arm. Reuse their fresh proof for this attempt
  // so reconnects and quiet approval waits neither probe twice nor spend the recovery budget.
  const result = await recovery.recover({ messageId: watch.messageId, expectedRunId: watch.runId, trigger: "timeout" }, { liveRunId: watch.runId });
  return result === "reattached" || result === "waiting";
}

/** Boot repair of one unfinished row. Awaited by the ledger, which handles one row at a time. */
async function recoverAtBoot({ recovery, message }: { recovery: DurableRecovery | undefined; message: ChatMessage }, _optional = {}): Promise<boolean> {
  if (!message.runId) return false;
  if (recovery) {
    const result = await recovery.recover({ messageId: message.id, trigger: "boot" }, {});
    return result !== "gone";
  }
  return false;
}

/** The end of one watch, whatever ended it: stop it, forget the attempt, release the daemon
 * pin, tell the host, and only then drop it from the registry.
 * @complexity O(1) beyond the host's handler. */
async function endAttempt({ registry, watch }: { registry: Registry; watch: Watch }, _optional = {}): Promise<void> {
  const { runId } = watch;
  stopWatch({ watch });
  forgetLaunched({ registry, watch });
  try {
    releaseDaemonPin({ registry, watch });
    await registry.onAttemptEnded({ runId });
  }
  catch (error) {
    // RunLogPort is the host's diagnostic channel and receives the original error object.
    // log-safety-reviewed raw-error: The host RunLogPort consumes the original exception through its diagnostics contract.
    reportSafely({ report: () => registry.log.warn({ operation: "attempt-cleanup", runId, error }) });
  }
  finally {
    forgetWatch({ registry, watch });
  }
}

function forgetLaunched({ registry, watch }: { registry: Registry; watch: Watch }): void {
  const live = registry.active.get(watch.runId)?.watch;
  // A live successor still needs the memory that this engine launched the attempt, so that its
  // probe and cancel reach the daemon that holds it, not the previous one.
  if (!registry.keepLaunchedForLiveSuccessor || !live || live === watch) registry.attemptEnded({ runId: watch.runId });
}

function releaseDaemonPin({ registry, watch }: { registry: Registry; watch: Watch }): void {
  const { runId } = watch;
  // Preserve a successor's pin on the same client, but release an old client's
  // credentials when a replacement watch uses a different daemon client.
  const successor = registry.active.get(runId)?.watch;
  if (successor === watch || successor?.daemon !== watch.daemon) watch.daemon.release?.({ runId, principalId: watch.principalId }, {});
}

function forgetWatch({ registry, watch }: { registry: Registry; watch: Watch }): void {
  // A newer watch can start while this one releases resources. Only remove our entry.
  if (registry.active.get(watch.runId)?.watch !== watch) return;
  registry.active.delete(watch.runId);
  // Advertise idle after the last active watch, regardless of which run ended last.
  if (registry.active.size === 0) registry.onBecameIdle();
}

function startWatch({ registry, watch }: { registry: Registry; watch: Watch }, _optional = {}): void {
  const { runId, conversationId } = watch;
  const run = async (span?: TrackerSpan<AgentRunTrackingOutcome>) => {
    try {
      const status = await registry.follower.follow({ watch });
      reportSafely({ report: () => span?.setOutcome({ status }) });
    } catch (error) {
      // A watch failure does not prove that the daemon run ended.
      reportSafely({ report: () => span?.setOutcome({ status: "abandoned", error }) });
      // log-safety-reviewed raw-error: The host RunLogPort consumes the original exception through its diagnostics contract.
      reportSafely({ report: () => registry.log.error({ operation: "watch", runId, error }) });
    }
  };
  const done = (registry.tracker
    ? registry.tracker.trace({ name: "assistant.run", run }, { agent: { runId, conversationId } })
    : run()).finally(() => endAttempt({ registry, watch }));
  registry.active.set(runId, { watch, done });
}

/**
 * @complexity O(frame bytes + serialized checkpoint bytes) per run; O(collected events) space,
 *   with one open daemon connection and at most one pending checkpoint per in-flight run.
 */
export function createAssistantRunFinalizer(options: AssistantRunFinalizerOptions, _optional = {}): AssistantRunFinalizer {
  const { daemon, tracker } = options;
  const log = options.log ?? consoleRunLog;
  const now = options.now ?? Date.now;
  const settings = recoverySettings({ options });
  const behavior = optionalBehavior({ options });
  const timers = options.scheduler ?? defaultTimers;
  const active: Registry["active"] = new Map();
  const durable = options.ledger.durable;
  const checkpointer = createCheckpointer({
    ledger: options.ledger, now, checkpointTimers: options.checkpointTimers ?? unrefTimers, log, checkpointIntervalMs: options.checkpointIntervalMs,
    get reporter() { return options.reporter; },
  });
  const { recovery, attemptEnded } = createRecoveryBinding({
    timers, launchTimeoutMs: settings.resolutionTimeoutMs,
    ledger: options.ledger, durable, now, mintRunId: options.mintRunId ?? randomUUID, daemon,
    recoveryDaemon: () => options.recoveryDaemon,
    probe: ({ run, client }) => probeRun({ timers, statusTimeoutMs: settings.statusTimeoutMs, client, run }),
    attach: (input, optional) => finalizer.watch(input, optional),
    // No process identity is guessed from daemon PID existence. Until the executor provides a
    // verified child identity, reconstruction is the safe universal continuation path.
    verifyChildDead: options.verifyChildDead ?? (async () => false),
    supportsNativeResume: options.supportsNativeResume ?? (() => false),
  });
  const handOff: HandOffPorts = {
    ledger: options.ledger, now, timers, reconnectDelayMs: settings.reconnectDelayMs, recovery, savedWorkNotice: options.savedWorkNotice,
    writeAttempts: behavior.writeAttempts, log,
  };
  const follower = createFollower({
    stream: createStreamReader({
      checkpointer, translateRunFrame: options.translateRunFrame,
      resumeFromCursor: behavior.resumeFromCursor, runTiming: behavior.runTiming,
    }), now, timers, settings, recoveryAvailable: recovery !== undefined,
    settle: ({ watch, status, events }) => settle({ ports: handOff, watch, status, events }),
    recoverWatch: ({ watch, trigger }) => recoverWatch({ ports: handOff, watch, trigger }),
    retainLive: ({ watch }) => retainLive({ recovery, watch }),
  });
  const registry: Registry = {
    onBecameIdle: () => options.onBecameIdle?.(),
    keepLaunchedForLiveSuccessor: behavior.keepLaunchedForLiveSuccessor,
    active, tracker, follower, log, attemptEnded, onAttemptEnded: ({ runId }) => options.onAttemptEnded?.({ runId }),
  };
  const finalizer: AssistantRunFinalizer = {
    recover: async (required, optional) => recovery ? recovery.recover(required, optional) : "gone",
    reconcileInterrupted(required = {}, _optional = {}) {
      return options.ledger.reconcileInterrupted({ now: required.now ?? now() }, {
        recover: ({ message }) => recoverAtBoot({ recovery, message }),
        // Forwarded beside `recover`: the ledger consults admission first, so an owned turn is never recovered here.
        ...(options.admit ? { admit: options.admit } : {}),
      });
    },
    watch: createRunWatcher({ registry, daemon, now, settings, isDaemonRunId: options.isDaemonRunId }),
    async idle() {
      while (active.size > 0) await Promise.all([...active.values()].map((entry) => entry.done));
    },
    activeCount: () => active.size,
  };
  return finalizer;
}

function createRunWatcher({ registry, daemon, now, settings, isDaemonRunId }: {
  registry: Registry;
  daemon: RunDaemonClient;
  now: () => number;
  settings: ReturnType<typeof recoverySettings>;
  isDaemonRunId: RunIdPolicy;
}): AssistantRunFinalizer["watch"] {
  return function watch({ principalId, conversationId, message }, optional = {}) {
    const runId = message.runId;
    // Eligibility is host-defined and only unfinished assistant turns need a watcher.
    if (!watchable({ message, isDaemonRunId }) || !runId) return;
    const existing = registry.active.get(runId);
    // A predecessor can have reached a terminal frame before cleanup releases its resources.
    if (existing && !existing.watch.terminal) return;
    startWatch({ registry, watch: makeWatch({
      principalId, conversationId, message, runId,
      daemon: optional.daemon ?? daemon, attemptBase: optional.attemptBase ?? [],
      now: now(), resolutionTimeoutMs: settings.resolutionTimeoutMs,
    }, { queuedAt: optional.queuedAt }) });
  };
}
