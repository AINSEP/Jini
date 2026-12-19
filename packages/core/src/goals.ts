/** Outcome checks and follow-ups for one authenticated host. No scheduler, renderer or model calls. */
import { orFallback } from './errors/idioms.js';
import type { Clock } from './primitives/time.js';
export { bindGoalSettlement } from './goals-settlement.js';
export { createFeatureChangeSignal } from './feature-change-signal.js';

type Options = Record<string, never>;
type MaybePromise<T> = T | Promise<T>;

/** Use a fresh goalId for each new objective. The subject is a chat, task or other owner. */
export interface GoalKey {
  readonly workspaceId: string;
  readonly subjectId: string;
  readonly goalId: string;
}

export type GoalCheck =
  | { readonly kind: 'met' }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'retry'; readonly prompt: string };

export type GoalState =
  | { readonly kind: 'running'; readonly attemptId: string }
  | { readonly kind: 'queued'; readonly prompt: string }
  | { readonly kind: 'met' | 'blocked' | 'cancelled' | 'exhausted' };

export interface GoalRecord extends GoalKey {
  readonly version: number;
  /** One-based. Includes the initial run. */
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly deadlineMs?: number;
  readonly state: GoalState;
}

export interface GoalStore {
  /** Return a detached snapshot from the authenticated scope. */
  read(key: GoalKey): MaybePromise<GoalRecord | undefined>;
  /** Atomically require the full key and version. Recheck owner access and any deadline
   * on the write. A missing, stale or revoked row must return false without writing. */
  compareAndSet(required: { expected: GoalRecord; next: GoalRecord }): MaybePromise<boolean>;
}

export type GoalOutcome = 'succeeded' | 'failed' | 'cancelled';
export interface GoalAttempt extends GoalKey {
  readonly attemptId: string;
  readonly attempt: number;
}

export interface GoalPorts {
  readonly store: GoalStore;
  readonly clock: Clock;
  /** Read-only checks can race. Return blocked for an unavailable check or an uncertain write. */
  check(required: { goal: GoalRecord; outcome: 'succeeded' | 'failed' }): MaybePromise<GoalCheck>;
  /** Check current authority and pending approvals both before queueing and at claim. */
  mayRetry(required: { goal: GoalRecord }): MaybePromise<boolean>;
  /** Post-commit invalidation only. Never exposes a queued prompt. */
  notify(required: GoalKey & { version: number; state: GoalState['kind'] }): MaybePromise<void>;
  report(required: { step: string; error: unknown }): void;
}

export type GoalClaim =
  | { readonly won: false }
  | { readonly won: true; readonly attempt: GoalAttempt; readonly prompt: string };

function matchesKey({ goal, key }: { goal: GoalRecord; key: GoalKey }): boolean {
  return goal.workspaceId === key.workspaceId && goal.subjectId === key.subjectId && goal.goalId === key.goalId;
}

function validCounters({ goal }: { goal: GoalRecord }): boolean {
  return Number.isSafeInteger(goal.version) && goal.version >= 0 && goal.version < Number.MAX_SAFE_INTEGER
    && Number.isSafeInteger(goal.attempt) && goal.attempt >= 1
    && Number.isSafeInteger(goal.maxAttempts) && goal.attempt <= goal.maxAttempts;
}

async function retryStop({ goal, ports }: { goal: GoalRecord; ports: GoalPorts }): Promise<GoalState | undefined> {
  // Pending approvals and uncertain writes still require attention at the attempt limit.
  if (await ports.mayRetry({ goal }) !== true) return { kind: 'blocked' };
  if (goal.attempt >= goal.maxAttempts) return { kind: 'exhausted' };
  if (goal.deadlineMs === undefined) return undefined;
  const now = ports.clock.nowMs();
  if (!Number.isFinite(now) || !Number.isFinite(goal.deadlineMs)) return { kind: 'blocked' };
  return now >= goal.deadlineMs ? { kind: 'exhausted' } : undefined;
}

async function decision({ goal, outcome, ports }: {
  goal: GoalRecord; outcome: GoalOutcome; ports: GoalPorts;
}): Promise<GoalState> {
  if (outcome === 'cancelled') return { kind: 'cancelled' };
  const checked = await ports.check({ goal, outcome });
  if (checked.kind === 'met') return { kind: 'met' };
  if (checked.kind !== 'retry' || !checked.prompt.trim()) return { kind: 'blocked' };
  return await retryStop({ goal, ports }) ?? { kind: 'queued', prompt: checked.prompt };
}

/** Settle the matching saved attempt, then let one authorized window or worker claim a follow-up.
 * Losing a compare-and-set never sends a prompt or a change signal. A failed check or write
 * rejects for host recovery. Notification failures are reported separately after commit.
 * @complexity O(1) beyond the injected ports. */
export function createGoalEngine(ports: GoalPorts, _optional: Options = {}) {
  async function readGoal({ workspaceId, subjectId, goalId }: GoalKey): Promise<GoalRecord | undefined> {
    const key = { workspaceId, subjectId, goalId };
    const goal = await ports.store.read(key);
    return goal && matchesKey({ goal, key }) && validCounters({ goal }) ? goal : undefined;
  }

  async function commit({ goal, state }: { goal: GoalRecord; state: GoalState }): Promise<boolean> {
    const attempt = goal.attempt + (state.kind === 'running' ? 1 : 0);
    const next = { ...goal, version: goal.version + 1, state, attempt };
    if (await ports.store.compareAndSet({ expected: goal, next }) !== true) return false;
    const { workspaceId, subjectId, goalId, version } = next;
    await orFallback({ step: 'Notify a committed goal change', fallback: undefined,
      work: () => ports.notify({ workspaceId, subjectId, goalId, version, state: state.kind }),
    }, { observe: event => ports.report(event) });
    return true;
  }

  async function settled({ attempt, outcome }: { attempt: GoalAttempt; outcome: GoalOutcome }, _optional: Options = {}): Promise<boolean> {
    const goal = await readGoal(attempt);
    if (!goal) return false;
    if (goal.state.kind !== 'running' || goal.attempt !== attempt.attempt || goal.state.attemptId !== attempt.attemptId) return false;
    return commit({ goal, state: await decision({ goal, outcome, ports }) });
  }

  /** Supply a fresh host-owned attempt ID. Only the winner may submit via the normal send path. */
  async function claimOnce({ key, version, attemptId }: {
    key: GoalKey; version: number; attemptId: string;
  }, _optional: Options = {}): Promise<GoalClaim> {
    const goal = await readGoal(key);
    if (!goal) return { won: false };
    if (goal.version !== version || goal.state.kind !== 'queued' || !attemptId.trim()) return { won: false };
    const stop = await retryStop({ goal, ports });
    const won = await commit({ goal, state: stop ?? { kind: 'running', attemptId } });
    if (!won || stop) return { won: false };
    const { workspaceId, subjectId, goalId } = goal;
    return { won: true, attempt: { workspaceId, subjectId, goalId, attemptId, attempt: goal.attempt + 1 }, prompt: goal.state.prompt };
  }
  return { settled, claimOnce };
}
