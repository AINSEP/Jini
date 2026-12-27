import { isDeepStrictEqual } from 'node:util';
import { ClientFacingError, err, ok, validationError, type Result } from '@jini-ai/core/contracts/server';
import { z } from 'zod';
import { effectiveRoutineLimits, engineWarnings, RoutineJobError, type RoutineJobHandler } from './handlers.js';
import type { RoutineCreateInput, RoutineUpdateInput } from './routine-store.js';
import { assertRoutineSpend } from './spending.js';
import type { Routine, RoutineJob, RoutineGrants, RoutineLimits, RoutineWarning } from './types.js';

const text = z.string().min(1);
const positiveInteger = z.number().int().positive();
const jobSettings = z.object({
  job: z.object({ kind: text, input: z.unknown() }).nullish(),
  limits: z.object({ timeMs: positiveInteger.optional(), tokens: positiveInteger.optional(), costMicros: positiveInteger.optional() }).nullish(),
  grants: z.object({ browser: z.enum(['none', 'read', 'full']).optional(), denyTools: z.array(text).optional(),
    allowContentChanges: z.boolean().optional(),
    actions: z.array(z.object({
      toolId: text,
      input: z.record(z.string(), z.unknown()),
      varyingContent: z.strictObject({ fields: z.array(text).min(1).max(20), maxCallsPerRun: positiveInteger.max(20) }).optional(),
    })).max(20).optional() }).nullish(),
  delivery: z.object({
    channels: z.array(text), severity: z.enum(['low', 'normal', 'high', 'critical']),
    meta: z.record(z.string(), z.string()).optional(),
    notify: z.enum(['always', 'new-match']).optional(),
  }).nullish(),
  spend: z.object({
    autoPay: z.boolean(), capMicros: z.number().int().nonnegative().optional(), currency: text.optional(),
    per: z.enum(['run', 'day', 'week', 'month']).optional(),
  }).nullish(),
  anchor: z.object({ source: text, id: text, offsetMs: z.number().int() }).nullish(),
});

export const JOB_CONFIG_FIELDS = Object.keys(jobSettings.shape) as (keyof typeof jobSettings.shape)[];

export function parseJobFields(input: object): Result<RoutineUpdateInput> {
  // A malformed auto-pay cap uses the same actionable refusal as an omitted cap.
  const spend = (input as { spend?: Parameters<typeof assertRoutineSpend>[0] }).spend;
  try { assertRoutineSpend(spend); } catch (error) {
    if (!(error instanceof ClientFacingError)) throw error;
    return err({ error: error.apiError });
  }
  const parsed = jobSettings.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const reason = 'ROUTINE_JOB_CONFIG_INVALID';
    return err({ error: { ...validationError({ message: `${reason}: ${issue?.path.join('.') ?? 'job'}: ${issue?.message ?? 'invalid setting'}` }), details: { reason } } });
  }
  // Zod accepts explicitly undefined optional fields, which request patches treat as omitted.
  return ok({ value: Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)) as RoutineUpdateInput });
}

export function configuredRoutine(input: Omit<RoutineCreateInput, 'target'> & { target?: RoutineCreateInput['target'] }): RoutineCreateInput {
  return { ...input, prompt: input.prompt ?? '', target: input.target ?? { mode: 'create_each_run' } };
}

type ValidationScheduler = {
  validateJob?: (input: { job: RoutineJob; grants?: RoutineGrants | null }) => readonly RoutineWarning[];
  jobHandler?: (kind: string) => RoutineJobHandler | undefined;
};

type JobConfiguration = Pick<RoutineUpdateInput, 'job' | 'grants' | 'spend' | 'warnings'>;

function configuredWarnings(job: RoutineJob, grants: RoutineGrants | null | undefined, scheduler: ValidationScheduler, validateInput: boolean) {
  // An unchanged configuration can be managed even when a plugin providing its kind is gone.
  if (!validateInput) {
    const handler = scheduler.jobHandler?.(job.kind);
    return handler ? engineWarnings(handler, job.input, grants) : undefined;
  }
  return scheduler.validateJob?.({ job, ...(grants === undefined ? {} : { grants }) });
}

export function withRoutineWarnings<T extends JobConfiguration>(input: T, scheduler: ValidationScheduler, { validateInput = true } = {}): T {
  assertRoutineSpend(input.spend);
  // Clearing a job also clears any warning from its old engine.
  if (!input.job) return input.warnings ? { ...input, warnings: null } : input;
  try {
    const warnings = configuredWarnings(input.job, input.grants, scheduler, validateInput);
    return warnings === undefined ? input : { ...input, warnings: warnings.length ? [...warnings] : null };
  } catch (error) {
    if (!(error instanceof RoutineJobError)) throw error;
    throw routineConfigurationError('VALIDATION_FAILED', error.code, error.message);
  }
}

function routineConfigurationError(code: string, reason: string, message: string): ClientFacingError {
  return new ClientFacingError({ apiError: { code, message, details: { reason } } });
}

export function assertRoutineResume(routine: Pick<Routine, 'approvalPending'> | null | undefined): void {
  // Enabling a pending proposal must never bypass its approval.
  if (routine?.approvalPending) throw routineConfigurationError('CONFLICT', 'ROUTINE_APPROVAL_REQUIRED', 'ROUTINE_APPROVAL_REQUIRED: approve this scheduled job before resuming it');
}

const scheduleZone = (schedule: Routine['schedule']) => 'timezone' in schedule ? schedule.timezone : undefined;

function raisedLimits(before: RoutineLimits, after: RoutineLimits): boolean {
  // Removing an existing bound counts as raising it.
  return (['timeMs', 'tokens', 'costMicros'] as const).some(key => (after[key] ?? Infinity) > (before[key] ?? Infinity));
}

function changesRunningJob(previous: Routine, next: Routine, handler: RoutineJobHandler): boolean {
  return !isDeepStrictEqual(next.job, previous.job)
    || !isDeepStrictEqual(next.grants ?? null, previous.grants ?? null)
    || !isDeepStrictEqual(next.schedule, previous.schedule)
    || raisedLimits(effectiveRoutineLimits(handler, previous.limits), effectiveRoutineLimits(handler, next.limits));
}

function protectedHandler(scheduler: ValidationScheduler, job?: RoutineJob | null): RoutineJobHandler | undefined {
  const handler = job ? scheduler.jobHandler?.(job.kind) : undefined;
  return handler?.creationApproval === 'when-agent-created' ? handler : undefined;
}

function changesSpend(previous: Routine, next: Routine): boolean {
  if (!isDeepStrictEqual(previous.spend ?? null, next.spend ?? null)) return true;
  // Changing timezone moves the boundaries of a capped calendar period.
  return next.spend?.autoPay === true && scheduleZone(previous.schedule) !== scheduleZone(next.schedule);
}

const allowsContentChanges = ({ grants }: Pick<RoutineUpdateInput, 'grants'>) => grants?.allowContentChanges ?? true;

const approvesActions = ({ grants }: Pick<RoutineUpdateInput, 'grants'>) => (grants?.actions?.length ?? 0) > 0;

/** The person approved these actions for one job at one time, so changing either needs a new decision. */
function changesApprovedActions(previous: Routine, next: Routine): boolean {
  return approvesActions(next) && (['grants', 'job', 'prompt', 'schedule', 'target'] as const)
    .some(key => !isDeepStrictEqual(next[key] ?? null, previous[key] ?? null));
}

/** An agent's proposed change needs approval only for a protected job, changed spending authority or pre-approved actions. */
export function routineApprovalRequired(input: RoutineCreateInput | RoutineUpdateInput, scheduler: ValidationScheduler, previous?: Routine): boolean {
  if (!previous) return input.spend?.autoPay === true || approvesActions(input) || !allowsContentChanges(input) || protectedHandler(scheduler, input.job) !== undefined;
  const next = { ...previous, ...input };
  if (allowsContentChanges(previous) !== allowsContentChanges(next)) return true;
  if (changesSpend(previous, next) || changesApprovedActions(previous, next)) return true;
  const handler = protectedHandler(scheduler, next.job);
  return handler !== undefined && changesRunningJob(previous, next, handler);
}
