import { errorMessageOf } from '@jini-ai/core/primitives';
import type { SchedulerPort } from '../scheduler.js';
import { RoutineJobError } from './handlers.js';
import type { RoutineCancelSource, RoutineLimits, RoutineRunCompletion } from './types.js';

function dollars(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

export class RoutineExecution {
  private readonly controller = new AbortController();
  private stopTimer?: () => void;
  private terminal?: RoutineRunCompletion;
  private finish!: (completion: RoutineRunCompletion) => void;
  private readonly stopped = new Promise<RoutineRunCompletion>(resolve => { this.finish = resolve; });
  private totals: RoutineLimits = {};
  private spendLimit?: Error;
  private waitingForApproval = false;
  private readonly paid = new Map<string | undefined, number>();

  constructor(private readonly limits: RoutineLimits, private readonly timers: SchedulerPort) {}

  get signal(): AbortSignal { return this.controller.signal; }

  begin(): void {
    const { timeMs } = this.limits;
    // Preparation runs outside the wall clock budget.
    if (timeMs === undefined || this.signal.aborted) return;
    this.stopTimer = this.timers.schedule({ delayMs: timeMs, callback: () => {
      const waiting = this.waitingForApproval ? ' while it waited for approval' : '';
      this.limit(`run stopped after ${timeMs} ms${waiting} (time cap for this job); raise the cap in the schedule's settings to let it finish`);
    } });
  }

  record(usage: { tokens?: number; costMicros?: number }): void {
    this.signal.throwIfAborted();
    tallyUsage(this.totals, usage, 'costMicros');
    tallyUsage(this.totals, usage, 'tokens');
    const { costMicros, tokens } = this.limits;
    // A call reporting usage at the cap must stop before starting the next paid model step.
    if (costMicros !== undefined && (this.totals.costMicros ?? 0) >= costMicros) {
      this.limit(`run stopped at ${dollars(this.totals.costMicros ?? 0)} of ${dollars(costMicros)} (cost cap for this job); raise the cap in the schedule's settings to let it finish`);
      this.signal.throwIfAborted();
    }
    if (tokens !== undefined && (this.totals.tokens ?? 0) >= tokens) {
      this.limit(`run stopped at ${this.totals.tokens ?? 0} of ${tokens} tokens (token cap for this job); raise the cap in the schedule's settings to let it finish`);
    }
    this.signal.throwIfAborted();
  }

  setApprovalWaiting(waiting: boolean): void {
    this.waitingForApproval = waiting;
  }

  markSpendLimit(error: Error): void {
    this.spendLimit ??= error;
  }

  get cancellation(): RoutineRunCompletion | undefined { return this.terminal; }

  cancel(source: RoutineCancelSource = 'user'): void {
    this.stop('canceled', new RoutineJobError('ROUTINE_RUN_CANCELED', 'the routine run was canceled'), source);
  }

  recordSpend(amount: number, currency?: string): void {
    this.paid.set(currency, (this.paid.get(currency) ?? 0) + amount);
  }

  private singleCurrencySpend(): number | undefined {
    // The scalar history field has no currency key, so mixed or unquoted charges stay in the ledger.
    if (this.paid.size !== 1 || this.paid.has(undefined)) return undefined;
    return this.paid.values().next().value;
  }

  usage(): { tokens?: number; costMicros?: number; spentMicros?: number } {
    const { tokens, costMicros } = this.totals;
    const spentMicros = this.singleCurrencySpend();
    return {
      ...(tokens === undefined ? {} : { tokens }),
      ...(costMicros === undefined ? {} : { costMicros }),
      ...(spentMicros === undefined ? {} : { spentMicros }),
    };
  }

  async wait<T extends RoutineRunCompletion>(completion: Promise<T>): Promise<T | RoutineRunCompletion> {
    try {
      const result = await Promise.race([completion, this.stopped]);
      return this.terminal ?? this.applySpendLimit(result);
    } catch (error) {
      // An abort can also make a provider reject the completion promise.
      if (this.terminal) return this.terminal;
      if (this.spendLimit) return this.applySpendLimit({ status: 'failed' });
      throw error;
    } finally {
      this.stopTimer?.();
      if (!this.signal.aborted) this.controller.abort(new RoutineJobError('ROUTINE_RUN_FINISHED', 'the routine run has finished'));
    }
  }

  private applySpendLimit<T extends RoutineRunCompletion>(result: T): T | RoutineRunCompletion {
    // A blocked payment still lets the agent finish composing its result.
    if (!this.spendLimit || result.status === 'canceled') return result;
    return {
      status: 'limited', cancelSource: 'limit',
      ...(result.summary === undefined ? {} : { summary: result.summary }),
      error: this.spendLimit.message,
      errorCode: 'ROUTINE_SPEND_CAP_REACHED',
    };
  }

  private limit(message: string): void {
    this.stop('limited', new RoutineJobError('ROUTINE_LIMIT_REACHED', message));
  }

  private stop(status: 'canceled' | 'limited', error: RoutineJobError, cancelSource: RoutineCancelSource = 'limit'): void {
    if (this.terminal) return;
    // RoutineJobError text is written for the run history.
    // The terminal result carries the authored routine refusal.
    this.terminal = { status, cancelSource, error: errorMessageOf({ error }), errorCode: error.code };
    this.finish(this.terminal);
    this.controller.abort(Object.assign(error, { cancelSource }));
  }
}

function tallyUsage(totals: RoutineLimits, usage: RoutineLimits, key: 'costMicros' | 'tokens'): void {
  const amount = usage[key];
  if (amount === undefined) return;
  // Invalid counters could otherwise move a run's budget backwards or make it incomparable.
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RoutineJobError('ROUTINE_USAGE_INVALID', `reported ${key} must be a nonnegative safe integer`);
  }
  totals[key] = (totals[key] ?? 0) + amount;
}
