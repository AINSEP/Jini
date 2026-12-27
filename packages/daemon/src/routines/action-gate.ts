import { canonicalCommandInput, type RunRef, type ToolActionCall, type ToolActionGate } from '@jini-ai/core';
import type { RoutineApprovedAction, RoutineGrants, RoutineRunTrigger } from './types.js';

type ToolContentPolicy = {
  /** The explicit input fields that identify the actual destination for this tool. */
  readonly targetFields: readonly string[];
  /** Fields with no effect on routing, spending or authorization. */
  readonly contentFields: readonly string[];
};

export type RoutineToolContentPolicies = Readonly<Record<string, ToolContentPolicy>>;

function canonicalInput(input: unknown): string | undefined {
  // An input that cannot be compared exactly is never covered by an earlier approval.
  try { return canonicalCommandInput(input); } catch { return undefined; }
}

function withoutContent(input: string, fields: readonly string[]): string | undefined {
  if (!input.startsWith('{')) return undefined;
  const record = JSON.parse(input) as Record<string, unknown>;
  for (const field of fields) delete record[field];
  return canonicalCommandInput(record);
}

function hasExplicitTarget({ targetFields }: ToolContentPolicy, input: Record<string, unknown>): boolean {
  return targetFields.length > 0 && targetFields.every(field => Object.hasOwn(input, field) && input[field] != null && input[field] !== '');
}

function allowedContentFields(action: RoutineApprovedAction, policies: RoutineToolContentPolicies, fields: readonly string[]): boolean {
  if (!Object.hasOwn(policies, action.toolId) || fields.length === 0) return false;
  const policy = policies[action.toolId]!;
  // Keeping the full remaining input fixed also binds options such as account and delivery mode.
  return hasExplicitTarget(policy, action.input)
    && fields.every(field => policy.contentFields.includes(field) && !policy.targetFields.includes(field));
}

function compileAction(action: RoutineApprovedAction, policies: RoutineToolContentPolicies, allowContentChanges: boolean) {
  const exact = canonicalInput(action.input);
  const { toolId, varyingContent } = action;
  // One exact tool call. The run may make it once without asking; a different tool or input still asks.
  if (!varyingContent) return { toolId, remaining: 1, variableFields: 0, matches: (input: string) => exact === input };
  const { maxCallsPerRun } = varyingContent;
  const fields = [...varyingContent.fields];
  if (!Number.isInteger(maxCallsPerRun) || maxCallsPerRun < 1 || maxCallsPerRun > 20) return undefined;
  if (exact === undefined || !allowedContentFields(action, policies, fields)) return undefined;
  const fixed = allowContentChanges ? withoutContent(exact, fields) : undefined;
  const matches = (input: string) => fixed === undefined ? exact === input : withoutContent(input, fields) === fixed;
  return { toolId, remaining: maxCallsPerRun, variableFields: fields.length, matches };
}

/**
 * For grants without varying content:
 * Holds the exact tool calls a person approved with a schedule, for one run of that schedule.
 * Each listed action covers one execution, so a job that loops asks again from the second call on.
 * The gate is stateful: a host must hand the same instance to every tool call of the run.
 *
 * Grants with varying content use the approved fields and call count in that same gate.
 */
export function createRoutineActionGate(
  { actions }: { actions: readonly RoutineApprovedAction[] },
  { contentPolicies = {}, allowContentChanges = true }: { contentPolicies?: RoutineToolContentPolicies; allowContentChanges?: boolean } = {},
): ToolActionGate {
  const available = actions.flatMap(action => {
    const compiled = compileAction(action, contentPolicies, allowContentChanges);
    return compiled ? [compiled] : [];
  });
  // Spend the narrowest matching grant first so an exact call cannot use up
  // the only allowance for a later change of content.
  available.sort((left, right) => left.variableFields - right.variableFields);
  const claimed = new Map<string, { toolId: string; input: string }>();
  return {
    claim({ executionId, toolId, input }) {
      const called = canonicalInput(input);
      if (called === undefined) return false;
      // The executor and the tool's own confirmation can both ask about a single execution. That
      // second ask is covered only for the same tool and input; anything else asks the person.
      const earlier = claimed.get(executionId);
      if (earlier) return earlier.toolId === toolId && earlier.input === called;
      const action = available.find(action => action.remaining > 0 && action.toolId === toolId && action.matches(called));
      if (!action) return false;
      action.remaining--;
      claimed.set(executionId, { toolId, input: called });
      return true;
    },
  };
}

/** The person approved the schedule's own runs. Somebody starting it by hand is there to answer a card. */
export function routineActionGate(grants: RoutineGrants | null | undefined, trigger: RoutineRunTrigger, contentPolicies: RoutineToolContentPolicies) {
  if (trigger !== 'scheduled' || !grants?.actions?.length) return {};
  const { actions, allowContentChanges = true } = grants;
  return { actionGate: createRoutineActionGate({ actions }, { contentPolicies, allowContentChanges }) };
}

export function hasVaryingContentGrant(grants: RoutineGrants | null | undefined): boolean {
  return grants?.actions?.some(action => action.varyingContent !== undefined) ?? false;
}

/** Only an unattended run can use an approval given earlier; an interactive run always asks. */
export function approvedWithSchedule({ run, ...call }: ToolActionCall & { run: RunRef }, _options = {}): boolean {
  return run.scheduled === true && run.actionGate?.claim(call) === true;
}
