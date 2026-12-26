import { randomUUID } from 'node:crypto';
import type { ToolSpendApproval, ToolSpendDecision, ToolSpendGate, ToolSpendQuote, ToolSpendRequest } from '@jini-ai/core';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import type { RoutineSchedule, RoutineSpend } from '@jini-ai/core/contracts/site/routines';
import { localDateStart, partsInTimezone } from './timezone.js';

export type { RoutineSpend };
export type RoutineSpendGate = ToolSpendGate;

const CAP_REQUIRED = 'ROUTINE_SPEND_CAP_REQUIRED';
const CAP_REQUIRED_TEXT = CAP_REQUIRED + ': auto-pay is on but no spending cap is set; set a maximum amount per run, day, week or month before saving';

interface SpendCap extends RoutineSpend {
  capMicros: number;
  currency: string;
  per: 'run' | 'day' | 'week' | 'month';
}

function isMicros(amount: unknown): amount is number {
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0;
}

function currencyCode(currency: unknown): currency is string {
  return typeof currency === 'string' && /^[A-Z]{3}$/.test(currency);
}

function hasCap(spend: RoutineSpend): spend is SpendCap {
  const hasPeriod = spend.per !== undefined && ['run', 'day', 'week', 'month'].includes(spend.per);
  return isMicros(spend.capMicros) && currencyCode(spend.currency) && hasPeriod;
}

export function assertRoutineSpend(spend: RoutineSpend | null | undefined): void {
  // A zero cap is a valid ceiling. Missing or malformed dimensions cannot define a ceiling.
  if (spend?.autoPay && !hasCap(spend)) {
    throw new ClientFacingError({ apiError: { code: CAP_REQUIRED, message: CAP_REQUIRED_TEXT } });
  }
}

type SpendPeriod = { runId: string } | { start: number; end: number };
export interface RoutineSpendReservation {
  spendId: string;
  routineId: string;
  runId: string;
  toolId: string;
  quoteId: string;
  amount: number;
  currency: string;
  at: number;
  decision: ToolSpendDecision['decision'];
}

export interface RoutineSpendLedger {
  /** The comparison and reservation share a write transaction. Returns prior spend when blocked. */
  reserve(reservation: RoutineSpendReservation, cap?: { period: SpendPeriod; amount: number }): number | undefined;
  settle(input: { spendId: string; runId: string; amount: number; at: number }): void;
  release(input: { spendId: string; runId: string; at: number }): void;
  reconcile(runId: string): void;
}

type SpendRecord = RoutineSpendReservation & { state: 'reserved' | 'settled' | 'released' | 'needs-review'; settled?: number };

function inPeriod(row: SpendRecord, period: SpendPeriod): boolean {
  return 'runId' in period ? row.runId === period.runId : row.at >= period.start && row.at < period.end;
}

function countedAmount(row: SpendRecord): number {
  return row.state === 'released' ? 0 : row.settled ?? row.amount;
}

export function createMemoryRoutineSpendLedger(): RoutineSpendLedger {
  const rows = new Map<string, SpendRecord>();
  return {
    reserve(reservation, cap) {
      const total = cap && [...rows.values()]
        .filter(row => row.routineId === reservation.routineId && row.currency === reservation.currency && inPeriod(row, cap.period))
        .reduce((sum, row) => sum + countedAmount(row), 0);
      // In-memory calls never yield between checking the total and inserting.
      const blocked = cap !== undefined && total! > cap.amount - reservation.amount;
      rows.set(reservation.spendId, {
        ...reservation, state: blocked ? 'released' : 'reserved', ...(blocked && { decision: 'cap-reached' }),
      });
      return blocked ? total : undefined;
    },
    settle({ spendId, runId, amount }) {
      const row = rows.get(spendId);
      // Settling an identical receipt is safe across retries. A contradictory receipt is not.
      if (row?.runId === runId && row.settled === amount) return;
      if (row?.runId !== runId || (row.state !== 'reserved' && row.state !== 'needs-review')) throw spendStateError();
      row.state = 'settled';
      row.settled = amount;
    },
    release({ spendId, runId }) {
      const row = rows.get(spendId);
      if (row?.runId !== runId || row.state === 'settled') throw spendStateError();
      row.state = 'released';
    },
    reconcile(runId) {
      for (const row of rows.values()) {
        // A stopped run could have charged its reservation before writing the receipt.
        if (row.runId === runId && row.state === 'reserved') row.state = 'needs-review';
      }
    },
  };
}

export function spendStateError(): Error {
  return new Error('ROUTINE_SPEND_STATE_INVALID: the payment reservation does not match this run or has already been resolved');
}

function dateBoundary(day: Date, timezone: string): number {
  const at = localDateStart({ day: day.toISOString().slice(0, 10), timezone });
  // Routine schedule validation guarantees a usable timezone.
  if (at === null) throw new Error('ROUTINE_SPEND_PERIOD_INVALID: could not resolve the spending period in the routine time zone');
  return at;
}

function spendPeriod(per: SpendCap['per'], runId: string, at: number, timezone: string): SpendPeriod {
  if (per === 'run') return { runId };
  const { year, month, day } = partsInTimezone({ timezone, atUtc: new Date(at) });
  const start = new Date(Date.UTC(year, month - 1, day));
  // Calendar weeks use Monday regardless of host locale.
  if (per === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  if (per === 'month') start.setUTCDate(1);
  const end = new Date(start);
  if (per === 'month') end.setUTCMonth(end.getUTCMonth() + 1);
  else end.setUTCDate(end.getUTCDate() + (per === 'week' ? 7 : 1));
  return { start: dateBoundary(start, timezone), end: dateBoundary(end, timezone) };
}

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount / 1_000_000);

function approvalSummary({ quote, payee, summary }: ToolSpendRequest, cap: SpendCap | undefined): string {
  if (!quote) return `This job wants to make a payment for ${summary}. This tool does not provide a price quote.`;
  const amount = money(quote.maxChargeMicros, quote.currency);
  const to = payee ?? quote.payee;
  const destination = to ? ` to ${to}` : '';
  const payment = `This job wants to pay ${amount}${destination} for ${summary}.`;
  // A currency mismatch requires human approval in the quoted currency.
  if (cap && cap.currency !== quote.currency) {
    return `ROUTINE_SPEND_CURRENCY_MISMATCH: this job auto-pays in ${cap.currency}; a ${quote.currency} ${(quote.maxChargeMicros / 1_000_000).toFixed(2)} payment needs your approval. ${payment}`;
  }
  return payment;
}

function capMessage(cap: SpendCap, total: number, amount: number, requireCappedApproval: boolean): string {
  const period = { run: 'per-run', day: 'daily', week: 'weekly', month: 'monthly' }[cap.per];
  const remedy = requireCappedApproval ? "Raise the cap in the job's settings" : "Raise the cap in the job's settings or approve it manually";
  return `ROUTINE_SPEND_CAP_REACHED: this job has paid ${money(total, cap.currency)} of its ${money(cap.capMicros, cap.currency)} ${period} cap; a ${money(amount, cap.currency)} payment was blocked. ${remedy}`;
}

function quoteError(quote: ToolSpendQuote | undefined, at: number): { code: string; message: string } | undefined {
  if (!quote) return undefined;
  // Invalid server-side quotes never authorize a charge, even with a card.
  if (!quote.quoteId || !isMicros(quote.maxChargeMicros) || !currencyCode(quote.currency) || !Number.isSafeInteger(quote.expiresAt)) {
    return { code: 'ROUTINE_SPEND_QUOTE_INVALID', message: 'ROUTINE_SPEND_QUOTE_INVALID: the tool returned an invalid payment quote; request a new quote' };
  }
  if (at >= quote.expiresAt) return { code: 'ROUTINE_SPEND_QUOTE_EXPIRED', message: 'ROUTINE_SPEND_QUOTE_EXPIRED: the payment quote expired; request a new quote' };
  return undefined;
}

export interface RoutineSpendGateOptions {
  routine: { id: string; creatorId?: string; tenant?: string | null; schedule: Pick<Extract<RoutineSchedule, { timezone: string }>, 'timezone'> | Extract<RoutineSchedule, { kind: 'hourly' }>; spend?: RoutineSpend | null };
  runId: string;
  signal: AbortSignal;
  now: () => number;
  ledger?: RoutineSpendLedger | undefined;
  requireCappedApproval?: boolean;
  onLimit: (error: Error & { code: string }) => void;
  onSettled?: (amountMicros: number, currency: string | undefined) => void;
  onApprovalWait?: (waiting: boolean) => void;
  entry: (line: { level: 'info' | 'warn'; text: string }) => void;
}

function blocked(spendId: string, code: string, message: string): ToolSpendDecision {
  return { decision: code === 'ROUTINE_SPEND_CAP_REACHED' ? 'cap-reached' : 'declined', spendId, code, message };
}

function quotedCap(cap: SpendCap | undefined, quote: ToolSpendQuote | undefined, ledger: RoutineSpendLedger | undefined) {
  return ledger && cap && quote?.currency === cap.currency ? cap : undefined;
}

function missingPaymentCap(spendId: string): ToolSpendDecision {
  return blocked(spendId, CAP_REQUIRED, 'This scheduled payment needs a quote and an enforceable spending cap in the quoted currency.');
}

type ReserveTerms = { spendId: string; decision: 'auto-approved' | 'approved'; cap?: SpendCap };

function chargeReservation(input: ToolSpendRequest, terms: ReserveTerms, context: {
  routineId: string; runId: string; at: number;
}): RoutineSpendReservation {
  const { quote, toolId } = input;
  const { spendId, decision } = terms;
  return { ...context, spendId, toolId, decision, quoteId: quote?.quoteId ?? spendId,
    amount: quote?.maxChargeMicros ?? 0, currency: quote?.currency ?? '',
  };
}

function trackApprovalWait(onChange: RoutineSpendGateOptions['onApprovalWait']) {
  let pending = 0;
  return async (ask: ToolSpendApproval, request: Parameters<ToolSpendApproval>[0]): Promise<boolean> => {
    pending += 1;
    // Parallel payments can both await cards. The run leaves its waiting state only at zero.
    try {
      if (pending === 1) onChange?.(true);
      return await ask(request);
    } finally {
      pending -= 1;
      if (pending === 0) onChange?.(false);
    }
  };
}

export function createRoutineSpendGate(
  { routine, runId, signal, now, ledger, requireCappedApproval = false, onLimit, onSettled, onApprovalWait, entry }: RoutineSpendGateOptions,
  { approve }: { approve?: ToolSpendApproval | undefined } = {},
): RoutineSpendGate {
  const accounting = ledger ?? createMemoryRoutineSpendLedger();
  const waitForApproval = trackApprovalWait(onApprovalWait);
  // Only a supplied ledger can enforce a cap across run instances.
  const spend = routine.spend;
  const applyCap = requireCappedApproval || spend?.autoPay;
  const cap = applyCap && spend && hasCap(spend) ? spend : undefined;
  let declines = 0;
  let limit: string | undefined;
  const approvedCharges = new Map<string, ToolSpendQuote | undefined>();
  const settledCharges = new Set<string>();

  function reserve(input: ToolSpendRequest, terms: ReserveTerms) {
    const { spendId, decision, cap: autoPay } = terms;
    const at = now();
    const charge = chargeReservation(input, terms, { routineId: routine.id, runId, at });
    const timezone = 'timezone' in routine.schedule ? routine.schedule.timezone : 'UTC';
    const ceiling = autoPay && { amount: autoPay.capMicros, period: spendPeriod(autoPay.per, runId, at, timezone) };
    const prior = accounting.reserve(charge, ceiling);
    // Store the refusal for later requests in the same run.
    if (prior !== undefined && autoPay) {
      limit = capMessage(autoPay, prior, charge.amount, requireCappedApproval);
      onLimit(Object.assign(new Error(limit), { code: 'ROUTINE_SPEND_CAP_REACHED' }));
      entry({ level: 'warn', text: limit });
      return blocked(spendId, 'ROUTINE_SPEND_CAP_REACHED', limit);
    }
    approvedCharges.set(spendId, input.quote);
    const maximum = input.quote ? ` up to ${money(charge.amount, charge.currency)}` : '';
    entry({ level: 'info', text: `${input.toolId}: ${decision}${maximum}` });
    return { decision, spendId };
  }

  async function requestApproval(input: ToolSpendRequest, spendId: string, active: AbortSignal, ask: ToolSpendApproval | undefined) {
    const summary = approvalSummary(input, cap);
    // After three refusals from the user, decline without opening another card.
    const accepted = declines < 3 && ask && await waitForApproval(ask, {
      ...input, signal: active, summary, runId, routineId: routine.id,
      ...(routine.creatorId === undefined ? {} : { creatorId: routine.creatorId }),
      ...(routine.tenant === undefined ? {} : { tenant: routine.tenant }),
    });
    active.throwIfAborted();
    if (!accepted) {
      declines += 1;
      entry({ level: 'warn', text: `${input.toolId}: payment declined` });
      return blocked(spendId, 'SPEND_DECLINED', 'SPEND_DECLINED: this payment was not approved');
    }
    // Waiting for the card may consume the quote's entire lifetime.
    const expired = quoteError(input.quote, now());
    if (expired) return blocked(spendId, expired.code, expired.message);
    return reserve(input, { spendId, decision: 'approved', ...(requireCappedApproval && cap ? { cap } : {}) });
  }

  return {
    async request(input, { approve: executorApprove, signal: invocationSignal } = {}) {
      const active = invocationSignal ? AbortSignal.any([signal, invocationSignal]) : signal;
      active.throwIfAborted();
      const spendId = randomUUID();
      const invalid = quoteError(input.quote, now());
      if (invalid) return blocked(spendId, invalid.code, invalid.message);
      // A cap block is terminal for payment requests in this run, even if the period rolls over.
      if (limit) return blocked(spendId, 'ROUTINE_SPEND_CAP_REACHED', limit);
      const matchingCap = quotedCap(cap, input.quote, ledger);
      if (requireCappedApproval && !matchingCap) return missingPaymentCap(spendId);
      if (!requireCappedApproval && matchingCap) return reserve(input, { spendId, decision: 'auto-approved', cap: matchingCap });
      return requestApproval(input, spendId, active, approve ?? executorApprove);
    },
    async settle({ spendId, amountMicros }) {
      const quote = approvedCharges.get(spendId);
      // Record the actual amount even if a provider violated its ceiling so the excess stays counted.
      if (!approvedCharges.has(spendId) || !isMicros(amountMicros)) throw spendStateError();
      accounting.settle({ spendId, runId, amount: amountMicros, at: now() });
      // A repeated receipt is accepted by the ledger without counting it twice in the run.
      if (settledCharges.has(spendId)) return;
      settledCharges.add(spendId);
      onSettled?.(amountMicros, quote?.currency);
      entry({ level: 'info', text: quote ? `Paid ${money(amountMicros, quote.currency)}` : `Payment recorded: ${amountMicros} micros` });
      if (quote && amountMicros > quote.maxChargeMicros) {
        throw new Error('ROUTINE_SPEND_QUOTE_EXCEEDED: the provider reported a charge above its approved maximum; review this payment');
      }
    },
    async release({ spendId }) {
      accounting.release({ spendId, runId, at: now() });
      entry({ level: 'info', text: 'Payment reservation released without a charge' });
    },
  };
}
