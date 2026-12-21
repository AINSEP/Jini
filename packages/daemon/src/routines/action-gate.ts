import { canonicalCommandInput, type RunRef, type ToolActionCall, type ToolActionGate } from '@jini-ai/core';
import type { RoutineApprovedAction } from './types.js';

function canonicalInput(input: unknown): string | undefined {
  // An input that cannot be compared exactly is never covered by an earlier approval.
  try { return canonicalCommandInput(input); } catch { return undefined; }
}

/**
 * Holds the exact tool calls a person approved with a schedule, for one run of that schedule.
 * Each listed action covers one execution, so a job that loops asks again from the second call on.
 * The gate is stateful: a host must hand the same instance to every tool call of the run.
 */
export function createRoutineActionGate({ actions }: { actions: readonly RoutineApprovedAction[] }, _options = {}): ToolActionGate {
  const unused = actions.map(({ toolId, input }) => ({ toolId, input: canonicalInput(input) }));
  const claimed = new Set<string>();
  return {
    claim({ executionId, toolId, input }) {
      // The executor and the tool's own confirmation can both ask about a single execution.
      if (claimed.has(executionId)) return true;
      const called = canonicalInput(input);
      if (called === undefined) return false;
      const index = unused.findIndex(action => action.toolId === toolId && action.input === called);
      if (index === -1) return false;
      unused.splice(index, 1);
      claimed.add(executionId);
      return true;
    },
  };
}

/** Only an unattended run can use an approval given earlier; an interactive run always asks. */
export function approvedWithSchedule({ run, ...call }: ToolActionCall & { run: RunRef }, _options = {}): boolean {
  return run.scheduled === true && run.actionGate?.claim(call) === true;
}
