import { ToolInputError, type ToolExecutionContext, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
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
const idFields = { id: text, expectedRevision: { type: 'integer', minimum: 1 } };
const scopeChanges = ({ name, prompt, schedule, enabled, missedRun }: Arguments) => ({ name, prompt, schedule, enabled, missedRun });

function routineTool({ id, description, properties, required, readOnly, operation, binding }: {
  id: string; description: string; properties: Arguments; required: readonly string[]; readOnly: boolean;
  operation: RoutineOperation; binding: RoutineToolBinding;
}): ToolRegistration {
  return {
    descriptor: { id, description, readOnly, requiresConfirmation: !readOnly,
      inputSchema: { type: 'object', properties, required: [...required], additionalProperties: false } },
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
    routineTool({ binding, id: 'routines.list', description: 'List scheduled routines in this workspace.', readOnly: true,
      properties: {}, required: [], operation: async (_input, deps) => valueOf(await routineListRoute.handle({ input: undefined, deps })) }),
    routineTool({ binding, id: 'routines.create', description: 'Create a routine with a prompt and schedule.', readOnly: false,
      properties: routineFields, required: ['name', 'prompt', 'schedule'], operation: createRoutine }),
    routineTool({ binding, id: 'routines.update', description: 'Update a routine, or pause or resume it using enabled.', readOnly: false,
      properties: { ...idFields, ...routineFields }, required: ['id', 'expectedRevision'], operation: async (input, deps) => {
        const parsed = valueOf(updateRoute.parse(routeInput({ id: input.id, body: { ...scopeChanges(input), expectedRevision: requiredRevision(input.expectedRevision) } })));
        return valueOf(await updateRoute.handle({ input: parsed, deps }));
      } }),
    routineTool({ binding, id: 'routines.run_now', description: 'Ask the scheduler to start a routine now.', readOnly: false,
      properties: { id: text }, required: ['id'], operation: async (input, deps) => {
        const id = valueOf(routineRunNowRoute.parse(routeInput({ id: input.id })));
        return valueOf(await routineRunNowRoute.handle({ input: id, deps }));
      } }),
    routineTool({ binding, id: 'routines.delete', description: 'Remove a scheduled routine.', readOnly: false,
      properties: idFields, required: ['id', 'expectedRevision'], operation: async (input, deps) => {
        const parsed = valueOf(deleteRoute.parse(routeInput({ id: input.id, revision: requiredRevision(input.expectedRevision) })));
        return valueOf(await deleteRoute.handle({ input: parsed, deps }));
      } }),
  ];
}
