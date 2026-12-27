import { Validator, type Schema } from '@cfworker/json-schema';
import type { RoutineRunSummary } from '@jini-ai/core/contracts/site/routines';
import type { ToolActionGate } from '@jini-ai/core';
import type { RoutineSpendGate } from './spending.js';
import type { Routine, RoutineGrants, RoutineJob, RoutineLimits, RoutineRun, RoutineRunTrigger, RoutineWarning } from './types.js';

export type { RoutineWarning } from './types.js';

export interface RoutineJobContext<Input = unknown> {
  routine: Routine;
  input: Input;
  runId: string;
  trigger: RoutineRunTrigger;
  catchUp: boolean;
  slotAt: number | null;
  scheduled: true;
  grants: RoutineGrants | null;
  signal: AbortSignal;
  spendGate: RoutineSpendGate;
  /** Calls approved with the schedule. Forward it with `scheduled` and `spendGate` on the run's `RunRef`. Absent on a manual run. */
  actionGate?: ToolActionGate;
  record(usage: { tokens?: number; costMicros?: number }): void;
  entry(line: { level: string; text: string }): void;
}

export interface RoutineJobOutcome {
  status: 'succeeded' | 'failed';
  summary?: string;
  error?: string;
  errorCode?: string;
  notify?: RoutineNotification;
  /** Stable keys identify matches across runs of the same routine. */
  matches?: readonly RoutineMatch[];
}

export interface RoutineMatch { key: string; title: string; url?: string }

export interface RoutineNotification {
  text: string;
  items?: { title: string; url?: string }[];
}

/** Generated JSON Schema objects may also contain boolean subschemas. */
export type RoutineJsonSchema = Schema | Readonly<Record<string, unknown>>;

export interface RoutineJobHandler<Input = unknown> {
  kind: string;
  inputSchema: RoutineJsonSchema;
  creationApproval: 'none' | 'when-agent-created';
  defaultLimits?: RoutineLimits;
  display?: { label: string; summarize(input: Input): string };
  describeRun?(run: RoutineRunSummary): Promise<RoutineRunDescription | undefined>;
  aheadContent?(input: Input): { title: string; body: string } | null;
  capabilities?(input: Input): { tools: boolean; spendGate?: boolean; engine?: string };
  leadMs?: number;
  prepare?(ctx: RoutineJobContext<Input>): void | Promise<void>;
  start(ctx: RoutineJobContext<Input>): { completion: Promise<RoutineJobOutcome>; refs?: Record<string, string> };
}

export interface RoutineRunDescription {
  state: string;
  label: string;
  refs?: Record<string, string>;
}

export interface RoutineHandlerDescription {
  kind: string;
  inputSchema: RoutineJsonSchema;
  label: string;
  creationApproval: RoutineJobHandler['creationApproval'];
  defaultLimits?: RoutineLimits;
}

export interface RoutineDeliveryReceipt { ref: string; deliveredBy?: string }

export interface RoutineDeliveryPort {
  /** The host deduplicates this operation by run.id, including after a process crash. */
  deliver(input: RoutineNotification & {
    routine: Routine;
    run: RoutineRun;
    channels: string[];
    severity: 'low' | 'normal' | 'high' | 'critical';
    meta?: Record<string, string>;
  }): RoutineDeliveryReceipt | Promise<RoutineDeliveryReceipt>;
  status?(input: { runId: string }): { label: string; status: string } | undefined;
  retry?(input: { runId: string }): void;
}

export class RoutineJobError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'RoutineJobError';
  }
}

export function missingRoutineHandler(kind: string): RoutineJobError {
  return new RoutineJobError('ROUTINE_HANDLER_MISSING', `no handler registered for job kind "${kind}"`);
}

export function routineJobKind(routine: Routine): string {
  return routine.job?.kind ?? 'agent-prompt';
}

export class RoutineHandlerSet {
  private readonly handlers = new Map<string, RoutineJobHandler>();
  private readonly validators = new Map<string, Validator>();

  // The handler's schema validates its input at the command boundary before dispatch.
  constructor(handlers: readonly RoutineJobHandler<any>[] = []) {
    for (const handler of handlers) this.register(handler);
  }

  register(handler: RoutineJobHandler<any>): void {
    // Duplicate kinds would silently replace the schema and approval policy.
    if (this.handlers.has(handler.kind) || handler.kind === 'agent-prompt') {
      throw new RoutineJobError('ROUTINE_HANDLER_DUPLICATE', `job kind "${handler.kind}" is already registered`);
    }
    // The validator supports boolean subschemas although its narrower exported type omits them.
    this.validators.set(handler.kind, new Validator(handler.inputSchema as Schema, '2020-12', false));
    this.handlers.set(handler.kind, handler);
  }

  get(kind: string): RoutineJobHandler | undefined {
    return this.handlers.get(kind);
  }

  list(): RoutineHandlerDescription[] {
    return [...this.handlers.values()].map(handler => ({
      kind: handler.kind, inputSchema: handler.inputSchema, label: handler.display?.label ?? handler.kind,
      creationApproval: handler.creationApproval, defaultLimits: effectiveRoutineLimits(handler),
    }));
  }

  validate({ job, grants }: { job: RoutineJob; grants?: RoutineGrants | null }): RoutineWarning[] {
    const validator = this.validators.get(job.kind);
    // Unsupported kinds stay visible in storage, while new writes require a schema.
    if (!validator) throw missingRoutineHandler(job.kind);
    const result = validator.validate(job.input);
    if (!result.valid) {
      const error = result.errors[0];
      throw new RoutineJobError('ROUTINE_JOB_INPUT_INVALID', `invalid input for "${job.kind}" at ${error?.instanceLocation ?? '#'}: ${error?.error ?? 'schema validation failed'}`);
    }
    return engineWarnings(this.get(job.kind)!, job.input, grants);
  }
}

/** @deprecated Use {@link RoutineHandlerSet}. Kept so existing hosts keep compiling. */
export { RoutineHandlerSet as RoutineHandlerRegistry };

export function effectiveRoutineLimits(handler: RoutineJobHandler, overrides?: RoutineLimits | null): RoutineLimits {
  const defaults = handler.kind === 'agent-run' ? { costMicros: 1_000_000, timeMs: 15 * 60_000 } : {};
  return { ...defaults, ...handler.defaultLimits, ...overrides };
}

export function engineWarnings(handler: RoutineJobHandler, input: unknown, grants?: RoutineGrants | null): RoutineWarning[] {
  const capabilities = handler.capabilities?.(input);
  // Capability reports explain why a saved job may need a different engine.
  if (capabilities?.tools !== false || !grants?.browser || grants.browser === 'none') return [];
  return [{
    code: 'ROUTINE_ENGINE_LACKS_TOOLS',
    message: `engine "${capabilities.engine ?? 'unknown'}" cannot call tools in scheduled runs yet; pick an engine with tools or remove browser access`,
  }];
}
