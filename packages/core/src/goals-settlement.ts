import { orFallback } from './errors/idioms.js';
import type { createGoalEngine, GoalAttempt, GoalOutcome, GoalPorts } from './goals.js';

type Options = Record<string, never>;

/** Bind after host admission. Pass onTerminal to chat RunHandlers or pass the saved
 * RunLifecycle.waitForTerminal result to afterRun. Both use the same versioned attempt.
 * A chat without a run ID must use the handler closure specific to that attempt.
 * @complexity O(1) beyond settlement. */
export function bindGoalSettlement({ engine, attempt, runId, report }: {
  engine: Pick<ReturnType<typeof createGoalEngine>, 'settled'>;
  attempt: GoalAttempt; runId: string; report: GoalPorts['report'];
}, _optional: Options = {}) {
  const bound = { ...attempt };
  async function afterRun({ id, state }: { id: string; state: string }, _optional: Options = {}): Promise<boolean> {
    if (id !== runId || (state !== 'succeeded' && state !== 'failed' && state !== 'cancelled')) return false;
    return engine.settled({ attempt: bound, outcome: state });
  }
  function onTerminal({ status, runId: actual = runId }: {
    status: Exclude<GoalOutcome, 'cancelled'> | 'canceled'; runId?: string;
  }, _optional: Options = {}): void {
    // A synchronous renderer callback has no awaiter. Report rejected store/check work to its owner.
    void orFallback({ step: 'Settle saved chat goal', fallback: false,
      work: () => afterRun({ id: actual, state: status === 'canceled' ? 'cancelled' : status }),
    }, { observe: report });
  }
  return { onTerminal, afterRun };
}
