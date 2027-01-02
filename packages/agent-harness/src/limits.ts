import type { AgentHarnessModelCost, AgentHarnessResult, AgentHarnessTurn } from './contracts.js';

type TurnLimit = keyof NonNullable<AgentHarnessTurn['limits']>;

export interface TokenCounts { input: number; output: number; cacheRead: number; cacheWrite: number }

/** Prices are per million tokens. A missing cache price is charged as ordinary input. */
function costOf(tokens: TokenCounts, price: AgentHarnessModelCost) {
  return (tokens.input * price.input + tokens.output * price.output
    + tokens.cacheRead * (price.cacheRead ?? price.input)
    + tokens.cacheWrite * (price.cacheWrite ?? price.input)) / 1_000_000;
}

/**
 * The optional limits of one turn. A step is one model reply. A limit is hit only when the agent
 * needs another step, so a turn that finishes on its last allowed step is not stopped.
 */
export function turnBudget(limits: AgentHarnessTurn['limits'], price: AgentHarnessModelCost | undefined) {
  const { maxSteps, maxCostUsd } = limits ?? {};
  // A cost limit that cannot be measured must not look as if it were in force.
  if (maxCostUsd !== undefined && !price) {
    throw new Error('A maximum cost needs the price of this model, which is not known. Set modelCost.');
  }
  let steps = 0;
  let spent = 0;
  let hit: TurnLimit | undefined;
  function reached(): TurnLimit | undefined {
    if (maxSteps !== undefined && steps >= maxSteps) return 'maxSteps';
    if (maxCostUsd !== undefined && spent >= maxCostUsd) return 'maxCostUsd';
    return undefined;
  }
  function message() {
    if (hit === 'maxSteps') return `Stopped: this turn reached its maximum of ${maxSteps} steps (maxSteps).`;
    return `Stopped: this turn reached its maximum cost of $${maxCostUsd} (maxCostUsd).`;
  }
  return {
    limited: maxSteps !== undefined || maxCostUsd !== undefined,
    hit: () => hit,
    message,
    record(tokens: TokenCounts) {
      steps += 1;
      if (price) spent += costOf(tokens, price);
    },
    /** Replace the running totals with a count taken from the engine's own record. */
    recount(replies: readonly TokenCounts[]) {
      steps = 0;
      spent = 0;
      for (const tokens of replies) this.record(tokens);
    },
    /** Why another model request must not be made, if it must not. */
    refusal(): string | undefined {
      hit ??= reached();
      return hit && message();
    },
  };
}

/** How a turn that ran to its end finished. A reply the model cut off is still a reply, so the turn is done. */
export function endedTurn(events: { failed(): boolean; outputLimited(): boolean }): AgentHarnessResult {
  if (events.failed()) return { reason: 'error' };
  return { reason: 'done', ...(events.outputLimited() ? { limit: 'maxOutputTokens' as const } : {}) };
}

export type TurnBudget = ReturnType<typeof turnBudget>;
