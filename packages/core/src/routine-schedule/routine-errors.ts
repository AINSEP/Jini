/** The machine codes a rejected once or cron schedule carries; each is also the first word of the message. */
export type RoutineScheduleErrorCode =
  | 'ROUTINE_CRON_INVALID'
  | 'ROUTINE_CRON_UNSUPPORTED'
  | 'ROUTINE_CRON_NEVER_FIRES'
  | 'ROUTINE_CRON_SEARCH_DAYS_INVALID'
  | 'ROUTINE_CRON_PREVIEW_COUNT_INVALID'
  | 'ROUTINE_TIMEZONE_INVALID'
  | 'ROUTINE_ONCE_INVALID'
  | 'ROUTINE_ONCE_INCOMPLETE'
  | 'ROUTINE_SCHEDULE_IN_PAST';

/**
 * A once or cron schedule that cannot be saved. The message starts with the code
 * (`ROUTINE_CRON_INVALID: cron field "minute" has "61", outside 0-59, in "61 * * * *"`), so the
 * HTTP layer's plain message passthrough still tells a user exactly what to fix and what to quote
 * in a bug report.
 */
export class RoutineScheduleError extends Error {
  readonly code: RoutineScheduleErrorCode;
  readonly detail: string;
  constructor({ code, detail }: { readonly code: RoutineScheduleErrorCode; readonly detail: string }, _optional = {}) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.detail = detail;
    this.name = 'RoutineScheduleError';
  }
}
