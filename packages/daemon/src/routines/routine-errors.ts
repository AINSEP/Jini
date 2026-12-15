/**
 * @file The routine errors callers branch on. A leaf module (imports nothing) so both the legacy
 * scheduler and the durable slot strategy can throw and recognize them without importing each other.
 */

/**
 * Distinguishes "a sibling daemon already won this scheduled slot, or the durable write itself
 * failed" from every other run-handler failure, so the scheduler can retry the same slot instead
 * of silently advancing to the next cadence (which would skip a fire the caller never actually
 * got).
 */
export class ScheduledRunPersistenceError extends Error {
  readonly routineId: string;
  readonly slotAt: number;
  readonly originalError: unknown;
  constructor({ routineId, slotAt, originalError }: { readonly routineId: string; readonly slotAt: number; readonly originalError: unknown }
  ) {
    super(`Routine ${routineId} scheduled slot ${slotAt} could not be persisted`);
    this.routineId = routineId;
    this.slotAt = slotAt;
    this.originalError = originalError;
    this.name = 'ScheduledRunPersistenceError';
  }
}

/**
 * A manual run (or a durable manual insert) lost to an already-active run of the same routine. The
 * HTTP layer maps it to 409 `ROUTINE_RUN_ACTIVE`; active means "until terminal settlement".
 */
export class RoutineActiveError extends Error {
  constructor() { super('Routine already has an active run'); this.name = 'RoutineActiveError'; }
}

/** A hold is retryable admission, not a failed run or a consumed scheduled slot. */
export class RoutinePausedError extends Error {
  constructor(_required: Record<string, never>, _optional = {}) {
    super('Agent-created routine is paused');
    this.name = 'RoutinePausedError';
  }
}

/** The machine codes a rejected once or cron schedule carries; each is also the first word of the message. */
export type RoutineScheduleErrorCode =
  | 'ROUTINE_CRON_INVALID'
  | 'ROUTINE_CRON_UNSUPPORTED'
  | 'ROUTINE_CRON_NEVER_FIRES'
  | 'ROUTINE_SCHEDULE_IN_PAST';

/**
 * A once or cron schedule that cannot be saved. The message starts with the code
 * (`ROUTINE_CRON_INVALID: cron field "minute" has "61", outside 0-59, in "61 * * * *"`), so the
 * HTTP layer's plain message passthrough still tells a user exactly what to fix and what to quote
 * in a bug report.
 */
export class RoutineScheduleError extends Error {
  readonly code: RoutineScheduleErrorCode;
  constructor({ code, detail }: { readonly code: RoutineScheduleErrorCode; readonly detail: string }, _optional = {}) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.name = 'RoutineScheduleError';
  }
}
