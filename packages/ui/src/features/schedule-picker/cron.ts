import { errorMessageOf } from '@jini-ai/core/primitives';
import {
  CRON_SEARCH_DAYS, nextCronRunAt, parseCron, RoutineScheduleError, validateCronSearchDays, type CronRule, type RoutineScheduleErrorCode,
} from '@jini-ai/core/routine-schedule';

export { CRON_SEARCH_DAYS, type CronRule };

export const CRON_PREVIEW_MAX_COUNT = 100;

/** The machine codes a rejected expression carries; each is also the first word of the message. */
export type CronExpressionErrorCode = 'CRON_INVALID' | 'CRON_UNSUPPORTED' | 'CRON_NEVER_FIRES';

/** A cron expression that cannot be used. The message starts with the code: `CRON_INVALID: cron field "minute" has "61", outside 0-59, in "61 * * * *"`. */
export class CronExpressionError extends Error {
  readonly code: CronExpressionErrorCode;
  /** The problem itself, without the code prefix; the parser writes it, so it is safe to show. */
  readonly detail: string;
  constructor({ code, detail }: { readonly code: CronExpressionErrorCode; readonly detail: string }) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.detail = detail;
    this.name = 'CronExpressionError';
  }
}

// Keep the picker's public error codes while using the scheduler's grammar.
export function parseCronExpression(expression: string): CronRule {
  try {
    return parseCron(expression);
  } catch (error) {
    if (!(error instanceof RoutineScheduleError)) throw error;
    const codes: Partial<Record<RoutineScheduleErrorCode, CronExpressionErrorCode>> = {
      ROUTINE_CRON_INVALID: 'CRON_INVALID',
      ROUTINE_CRON_UNSUPPORTED: 'CRON_UNSUPPORTED',
      ROUTINE_CRON_NEVER_FIRES: 'CRON_NEVER_FIRES',
    };
    const code = codes[error.code];
    if (code === undefined) throw error;
    throw new CronExpressionError({ code, detail: error.detail });
  }
}

/** The first problem with `expression`, or `null` when it parses. */
export function cronExpressionError(expression: string): string | null {
  try {
    parseCronExpression(expression);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** What the Cron mode shows under its input: an error message, or the next runs. */
export interface CronPreview {
  readonly error: string | null;
  readonly runs: Date[];
}

/**
 * {@link nextRunsForRule} from the raw expression, with any failure folded into
 * `error` instead of thrown, so a render never throws on half-typed input or an
 * unknown timezone.
 */
export function cronPreview({ expression, timezone, now, count = 3 }: {
  readonly expression: string; readonly timezone: string; readonly now: Date; readonly count?: number;
}): CronPreview {
  try {
    return { error: null, runs: nextRunsForRule({ rule: parseCronExpression(expression), timezone, now, count }) };
  } catch (error) {
    // Rebuilt from the typed fields rather than read from `.message`: the preview shows the
    // parser's own copy, never a caught value's text.
    if (error instanceof CronExpressionError) return { error: `${error.code}: ${error.detail}`, runs: [] };
    if (error instanceof RoutineScheduleError) {
      // The preview returns the validation message for the entered schedule.
      return { error: errorMessageOf({ error }), runs: [] };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return { error: `CRON_INVALID: ${detail}`, runs: [] };
  }
}

/**
 * Each run gets the scheduler's full search window, including across skipped leap years.
 * Callers can request up to CRON_PREVIEW_MAX_COUNT runs and shorten the window to an
 * integer from 0 to CRON_SEARCH_DAYS.
 */
export function nextRunsForRule({ rule, timezone, now, count = 3 }: {
  readonly rule: CronRule; readonly timezone: string; readonly now: Date; readonly count?: number;
}, { searchDays = CRON_SEARCH_DAYS }: { readonly searchDays?: number } = {}): Date[] {
  if (!Number.isInteger(count) || count < 0 || count > CRON_PREVIEW_MAX_COUNT) {
    throw new RoutineScheduleError({
      code: 'ROUTINE_CRON_PREVIEW_COUNT_INVALID',
      detail: `Cron preview count must be an integer from 0 to ${CRON_PREVIEW_MAX_COUNT}; got ${count}`,
    });
  }
  // Validate the search horizon even when the caller requests zero runs.
  validateCronSearchDays(searchDays);
  const runs: Date[] = [];
  let cursor = now;
  while (runs.length < count) {
    const next = nextCronRunAt({ rule, timezone, now: cursor }, { searchDays });
    if (!next) break;
    runs.push(next);
    cursor = next;
  }
  return runs;
}

/** {@link nextRunsForRule} from the raw expression; throws {@link CronExpressionError} when it does not parse. */
export function nextCronRunTimes({ expression, timezone, now, count = 3 }: {
  readonly expression: string; readonly timezone: string; readonly now: Date; readonly count?: number;
}, options: { readonly searchDays?: number } = {}): Date[] {
  return nextRunsForRule({ rule: parseCronExpression(expression), timezone, now, count }, options);
}

/** Plain-English label for one previewed run, in the schedule's timezone. */
export function formatCronRunTime({ at, timezone }: { at: Date; timezone: string }): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString();
  }
}
