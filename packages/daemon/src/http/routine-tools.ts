import { defineTool, ToolInputError, type ToolExecutionContext, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import type { Result, RouteInputContext } from '@jini-ai/core/contracts/server';
import { isNonArrayRecord } from '@jini-ai/core/records';
import type { RoutineProjectTarget } from '../routines/types.js';
import { createRoutineDeleteRoute, createRoutineUpdateRoute, routineCreateRoute, routineListRoute, routineRunNowRoute,
  type RoutineHttpDeps } from './routines.js';

interface RoutineToolScope extends RoutineHttpDeps {
  readonly target: RoutineProjectTarget;
  readonly agentId?: string;
  readonly model?: string;
}

export interface RoutineToolBinding {
  /** Host policy runs before a routine write can request approval. */
  readonly policy: ToolPolicy;
  /** Return the caller's scoped durable store and scheduler. The host owns agent selection and the scheduler's wake handler. */
  scope(required: Pick<ToolExecutionContext, 'principal' | 'run' | 'signal'>): RoutineToolScope | Promise<RoutineToolScope>;
}

type Arguments = Record<string, unknown>;
type RoutineOperation = (input: Arguments, scope: RoutineToolScope, ctx: ToolExecutionContext) => unknown | Promise<unknown>;

function inputRecord(value: unknown): Arguments {
  const input = { value };
  if (!isNonArrayRecord(input)) throw new ToolInputError({ message: 'Expected a routine input object.' });
  return input.value;
}

function valueOf<T>(result: Result<T>): T {
  // The shared route parsers and handlers already expose safe validation and revision errors.
  if (!result.ok) throw new ToolInputError({ message: result.error.message });
  return result.value;
}

function routeInput({ id, body, revision }: { id?: unknown; body?: unknown; revision?: unknown }): RouteInputContext {
  return {
    params: typeof id === 'string' ? { id } : {},
    body,
    query: typeof revision === 'number' ? { revision: String(revision) } : {},
  };
}

function requiredRevision(value: unknown): number {
  // Direct registry callers must supply the same revision the tool schema requires.
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ToolInputError({ message: 'expectedRevision must be a positive safe integer.' });
  }
  return value;
}

const text = { type: 'string', minLength: 1 };
const routineFields = {
  name: text, prompt: text, schedule: { type: 'object' }, enabled: { type: 'boolean' },
  missedRun: { type: 'string', enum: ['catch-up-one', 'skip'] },
};
const spendField = {
  type: ['object', 'null'], properties: {
    autoPay: { type: 'boolean' }, capMicros: { type: 'integer', minimum: 0 }, currency: text,
    per: { enum: ['run', 'day', 'week', 'month'] },
  }, required: ['autoPay'], additionalProperties: false,
};
const idFields = { id: text, expectedRevision: { type: 'integer', minimum: 1 } };
const scopeChanges = ({ name, prompt, schedule, enabled, missedRun, spend }: Arguments) => ({ name, prompt, schedule, enabled, missedRun, spend });

function routineTool({ id, purpose, description, properties, required, readOnly, operation, binding }: {
  id: string; purpose: string; description: string; properties: Arguments; required: readonly string[]; readOnly: boolean;
  operation: RoutineOperation; binding: RoutineToolBinding;
}): ToolRegistration {
  return {
    descriptor: defineTool({ id, purpose, description, readOnly, requiresConfirmation: !readOnly,
      inputSchema: { type: 'object', properties, required: [...required], additionalProperties: false } }),
    policy: binding.policy,
    handler: async ctx => {
      const input = inputRecord(ctx.input);
      const scope = await binding.scope({ principal: ctx.principal, run: ctx.run, signal: ctx.signal });
      ctx.signal.throwIfAborted();
      return operation(input, scope, ctx);
    },
  };
}

async function createRoutine(input: Arguments, scope: RoutineToolScope, ctx: ToolExecutionContext) {
  const draft = valueOf(routineCreateRoute.parse(routeInput({ body: { ...scopeChanges(input), target: scope.target } })));
  const routine = await scope.store.create(draft, {
    creatorId: ctx.principal.id, createdByKind: 'agent',
    ...(scope.agentId === undefined ? {} : { agentId: scope.agentId }),
    ...(scope.model === undefined ? {} : { model: scope.model }),
  });
  scope.scheduler.rescheduleOne({ routineId: routine.id });
  return { routine };
}

const updateRoute = createRoutineUpdateRoute({ path: '/api/routines/:id', copy: {} });
const deleteRoute = createRoutineDeleteRoute({ path: '/api/routines/:id', copy: {} });

/** Host registration for routine tools. All writes use the existing ToolExecutor confirmation gate. */
export function createRoutineToolRegistrations(binding: RoutineToolBinding, _options = {}): readonly ToolRegistration[] {
  return [
    routineTool({ binding, id: 'routines.list', purpose: 'List scheduled routines in this workspace.', description: `List scheduled routines in this workspace.
Use when: You need routine IDs, current revisions, or schedules.
Don't use when: You need to change a schedule or launch a run. Use routines.update or routines.run_now.
Arguments: None.
Returns: { routines }, with nextRunAt supplied from the scheduler when available.
Side effects: None.
Fails when: The policy denies access, the call is aborted, or reading the scoped routine store fails.
Keywords: scheduled tasks, reminders, routines
Example requests: “What do I have scheduled?” “Show me my recurring tasks.”`, readOnly: true,
      properties: {}, required: [], operation: async (_input, deps) => valueOf(await routineListRoute.handle({ input: undefined, deps })) }),
    routineTool({ binding, id: 'routines.create', purpose: 'Create a routine with a prompt and schedule.', description: `Create a routine with a prompt and schedule.
Use when: The user wants a recurring assistant task.
Don't use when: Use routines.run_now to start an existing routine or routines.update to change it.
Arguments: Pass name, prompt, and schedule. Optionally pass enabled and missedRun (catch-up-one or skip). The host selects the target.
Returns: { routine } with the new stored routine.
Side effects: Persists a routine and refreshes its schedule after confirmation.
Fails when: ToolInputError for an invalid draft. The policy or confirmation gate can also refuse the call.
Keywords: schedule task, repeat, reminder
Example requests: “Send me a summary every Monday.” “Set up a daily check-in.”`, readOnly: false,
      properties: { ...routineFields, spend: spendField }, required: ['name', 'prompt', 'schedule'], operation: createRoutine }),
    routineTool({ binding, id: 'routines.update', purpose: 'Update a routine or change its enabled state.', description: `Update a routine or change its enabled state.
Use when: You have its current revision and the user requests a change.
Don't use when: Use routines.create for a new routine and routines.run_now to start an existing one immediately.
Arguments: Pass id and expectedRevision from routines.list, plus any changes to name, prompt, schedule, enabled, or missedRun.
Returns: { routine } with updated settings and the next run time when available.
Side effects: Persists changes and updates scheduling after confirmation.
Fails when: ToolInputError for an invalid patch or revision, a missing routine, or a revision conflict. The policy or confirmation gate can also refuse the call.
Keywords: reschedule, pause, edit reminder
Example requests: “Move my daily update to 9 a.m.” “Pause the weekly summary.”`, readOnly: false,
      properties: { ...idFields, ...routineFields, spend: spendField }, required: ['id', 'expectedRevision'], operation: async (input, deps) => {
        const parsed = valueOf(updateRoute.parse(routeInput({ id: input.id, body: { ...scopeChanges(input), expectedRevision: requiredRevision(input.expectedRevision) } })));
        return valueOf(await updateRoute.handle({ input: parsed, deps }));
      } }),
    routineTool({ binding, id: 'routines.run_now', purpose: 'Ask the scheduler to start a routine now.', description: `Ask the scheduler to start a routine now.
Use when: The user wants an existing routine to run immediately.
Don't use when: Use routines.update to change the schedule for future runs.
Arguments: Routine ID.
Returns: routine, run, projectId, conversationId, and agentRunId. routine or run can be null.
Side effects: Requests an execution after confirmation.
Fails when: ToolInputError for a bad ID or a missing routine. The scheduler can throw RoutinePausedError or RoutineActiveError. The policy or confirmation gate can refuse the call.
Keywords: run now, start task, manual run
Example requests: “Run my weekly summary now.” “Start the daily check right away.”`, readOnly: false,
      properties: { id: text }, required: ['id'], operation: async (input, deps) => {
        const id = valueOf(routineRunNowRoute.parse(routeInput({ id: input.id })));
        return valueOf(await routineRunNowRoute.handle({ input: id, deps }));
      } }),
    routineTool({ binding, id: 'routines.delete', purpose: 'Remove a scheduled routine.', description: `Remove a scheduled routine.
Use when: The user wants future executions to stop permanently.
Don't use when: Use routines.update with enabled set to false if the user may want to resume later.
Arguments: Pass id and expectedRevision from routines.list.
Returns: { ok: true } when the routine is removed.
Side effects: Removes the routine after confirmation.
Fails when: ToolInputError for an invalid revision, a missing routine, or a revision conflict. The policy or confirmation gate can also refuse the call.
Keywords: delete routine, remove reminder, stop schedule
Example requests: “Delete the Monday summary.” “Remove that daily reminder for good.”`, readOnly: false,
      properties: idFields, required: ['id', 'expectedRevision'], operation: async (input, deps) => {
        const parsed = valueOf(deleteRoute.parse(routeInput({ id: input.id, revision: requiredRevision(input.expectedRevision) })));
        return valueOf(await deleteRoute.handle({ input: parsed, deps }));
      } }),
  ];
}
