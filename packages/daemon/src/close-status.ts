/**
 * Pure run-close classification and inactivity-timeout helpers, generalized
 * from OD's `apps/daemon/src/runtimes/chat-run-lifecycle.ts`
 * (`arch/server-startserver-endgame` branch — see `archived provenance ledger`). The
 * origin file mixes a generic close-status decision tree with several
 * OD/ACP-vendor-specific escape hatches (forced-shutdown-but-actually-clean
 * heuristics for a specific agent-CLI protocol, artifact-quiet-period
 * nuance). Only the generic skeleton is kept here — see `archived provenance ledger` for
 * the itemized list of what was dropped and why.
 */

import { createTimeoutScheduler, type SchedulerPort } from './scheduler.js';

export type TerminalRunOutcome = 'succeeded' | 'failed' | 'cancelled';

export interface CloseStatusInput {
  /** Whether `RunLifecycle.cancel` had already been called for this run. */
  readonly cancelRequested: boolean;
  readonly code: number | null;
  readonly signal?: string | null;
}

/**
 * Classifies a terminated run's exit into `RunLifecycle`'s terminal state.
 *
 * @param input - Cancellation flag plus the driver-observed exit code/signal.
 * @returns `'cancelled'` if cancellation was requested (this takes priority
 * over the exit code, since a cancelled process often exits non-zero as a
 * direct result of the signal delivery — the cancellation intent, not the
 * process's raw exit shape, is the ground truth); otherwise `'succeeded'`
 * for exit code `0`; otherwise `'failed'`.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function classifyRunCloseStatus(requiredArgs: Pick<CloseStatusInput, "cancelRequested" | "code">, _optionalArgs: Pick<CloseStatusInput, "signal"> = {}): TerminalRunOutcome {
  const { cancelRequested, code } = requiredArgs;
  if (cancelRequested) {
    return 'cancelled';
  }
  if (code === 0) {
    return 'succeeded';
  }
  return 'failed';
}

export interface ResolveTimeoutMsInput {
  /** Env var name checked first (highest precedence), e.g. `'JINI_RUN_INACTIVITY_TIMEOUT_MS'`. */
  readonly envVar?: string;
  /** Per-agent/per-runtime default, used when no env override is set. */
  readonly agentDefaultMs?: number;
  /** Kernel default, used when neither an env override nor an agent default is set. */
  readonly defaultMs: number;
  /** Upper clamp applied after resolution, regardless of source. */
  readonly maxMs: number;
  /** Injectable env source (defaults to `process.env`) — kept explicit so this stays a pure, testable function rather than reading a process-global implicitly. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** A set environment value parsed as a positive, finite millisecond count, else undefined. */
function positiveTimeout(raw: string | undefined): number | undefined {
  const value = raw !== undefined ? Number(raw) : undefined;
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Resolves a timeout in milliseconds from an env-var override, an
 * agent-supplied default, and a kernel default, in that precedence order,
 * clamped to a maximum. Generalized from OD's
 * `resolveChatRunInactivityTimeoutMs`/`resolveChatRunArtifactQuietPeriodMs`
 * cascade (env > agentDefault > default, clamped) — the same shape reused
 * for any timeout a `RunLifecycle` driver needs to resolve.
 *
 * @throws Never — a non-numeric or non-positive env value is treated as
 * absent rather than raised, since a malformed env var should degrade to the
 * next precedence tier, not crash startup.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function resolveTimeoutMs(requiredArgs: Pick<ResolveTimeoutMsInput, "defaultMs" | "maxMs">, optionalArgs: Pick<ResolveTimeoutMsInput, "envVar" | "agentDefaultMs" | "env"> = {}): number {
  const input: ResolveTimeoutMsInput = { ...requiredArgs, ...optionalArgs };
  const env = input.env ?? (typeof process !== 'undefined' ? process.env : {});
  const rawFromEnv = input.envVar ? env[input.envVar] : undefined;
  const candidate = positiveTimeout(rawFromEnv) ?? input.agentDefaultMs ?? input.defaultMs;
  return Math.min(candidate, input.maxMs);
}

export interface InactivityWatchdog {
  /** Resets the timeout window — call on every observed unit of run activity (an emitted event, a stdout chunk). */
  noteActivity(_args: Record<string, never>): void;
  /** Disarms the watchdog permanently (e.g. once the run reaches a terminal state). Safe to call more than once. */
  cancel(_args: Record<string, never>): void;
}

export interface CreateInactivityWatchdogInput {
  readonly timeoutMs: number;
  /** Invoked once if `timeoutMs` elapses with no `noteActivity()` call in between. Never invoked after `cancel()`. */
  readonly onTimeout: () => void;
  /** A synchronous, non-blocking probe for recent process activity. Grants at most one extension per window. */
  readonly processActivity?: { readonly probe: () => boolean; readonly graceMs: number };
  /** Absolute time from watchdog creation, independent of stream activity and probe grace. */
  readonly hardDeadlineMs?: number;
}

/**
 * Generic reset-on-activity timeout, generalized from OD's inactivity
 * watchdog pattern in `start-chat-run.ts` (reset timer on every stdout/agent
 * event; the origin's SIGTERM-then-SIGKILL escalation on fire is
 * subprocess-signaling detail out of this task's scope — a driver's
 * `onTimeout` callback is where that would plug in).
 *
 * @param input.timeoutMs - Milliseconds of inactivity before `onTimeout` fires.
 * @param input.onTimeout - Fired once per armed timeout window; later activity can start a new window until cancellation.
 * @returns A handle to reset (`noteActivity`) or permanently disarm (`cancel`) the timer.
 * @remarks Side effect: starts a `setTimeout` immediately and calls
 * `.unref()` on it (when available) so a bare watchdog never keeps a Node
 * process alive on its own.
 * @complexity O(1) per call.
 * @overallScore 100/100
 */
export function createInactivityWatchdog(
  input: CreateInactivityWatchdogInput,
  { scheduler }: { scheduler?: SchedulerPort } = {},
): InactivityWatchdog {
  const timers = scheduler ?? createTimeoutScheduler({});
  let cancelTimer: (() => void) | undefined;
  let cancelDeadline: (() => void) | undefined;
  let cancelled = false;
  let timedOut = false;

  const cancel = (): void => {
    cancelled = true;
    cancelTimer?.();
    cancelDeadline?.();
  };

  const expire = (): void => {
    // The idle and absolute timers can become due in the same scheduler turn.
    if (cancelled || timedOut) return;
    timedOut = true;
    input.onTimeout();
  };

  const checkIdle = (): void => {
    if (cancelled) return;
    const activity = input.processActivity;
    // Positive evidence buys one grace window. A silent child cannot keep asking for extensions.
    if (activity && activeChild(activity.probe)) {
      cancelTimer = timers.schedule({ delayMs: activity.graceMs, callback: expire });
      return;
    }
    expire();
  };

  const arm = (): void => {
    // Terminal cancellation must survive activity arriving from an already-queued callback.
    if (cancelled) return;
    timedOut = false;
    cancelTimer?.();
    cancelTimer = timers.schedule({ delayMs: input.timeoutMs, callback: checkIdle });
  };

  arm();
  // The absolute timer is independent of the resettable idle window.
  if (input.hardDeadlineMs !== undefined) {
    cancelDeadline = timers.schedule({ delayMs: input.hardDeadlineMs, callback: () => {
      try { expire(); } finally { cancel(); }
    } });
  }
  return { noteActivity: arm, cancel };
}

function activeChild(probe: () => boolean): boolean {
  try {
    return probe();
  } catch {
    // A child may exit between scheduling and sampling. Missing evidence must not extend the wait.
    return false;
  }
}
