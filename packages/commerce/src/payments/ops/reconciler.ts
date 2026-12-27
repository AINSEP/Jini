/**
 * @file The unknown-outcome reconciler (lot L4). A host runs `reconcileUnknown` on a schedule; it
 * settles what a timed-out call left behind:
 *
 * - An `unknown` intent with a provider ref, at a provider that can `retrieve`: the snapshot goes
 *   through the single writer (`applyPaymentEvidence`, source `retrieve`).
 * - An unsettled refund (`unknown`/`pending`, or `reserved` older than the cutoff — the process died
 *   between Tx1 and Tx2, so it moves to `unknown` first): the payment snapshot is retrieved and
 *   applied. Then the OWNER RULE (2026-10-21): if the provider returns payments WITH their refunds
 *   (`retrieve: "payment+refunds"`), our refund is still `unknown`, and the snapshot lists no refund
 *   that could be it, the provider never made it → `failed`, releasing the hold.
 * - A capture or void whose response was lost (its attempt still `dispatched`/`unknown`, the
 *   payment as it was): closed from the payment's status or the provider's snapshot
 *   (`reconcile-attempts.ts`).
 * - Anything it cannot settle (no `retrieve`, no provider ref, a provider error, a snapshot that
 *   still leaves it open) is left as is and raises an `unknown-aged` alert for an operator
 *   (`resolveUnknown`).
 *
 * Progress: each scan is limited, so a pass returns a {@link ReconcileCursor} — where each scan
 * stopped — and the next pass resumes after it (a scan that came back short starts over). Rows
 * that never settle therefore cannot pin every pass to the same oldest batch and starve newer rows.
 * `createPaymentsOperator` keeps the cursor between passes itself; a host may also pass its own.
 *
 * `olderThanMs` must exceed the longest provider call: a refund younger than an in-flight dispatch
 * would otherwise be judged before its own response arrives. A failure on one row is counted and
 * the run moves on.
 */
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { runTracedOperation, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ObservabilityPort, OperationTracker, TrackerScope } from "@jini-ai/core/contracts/observability";
import type { PaymentEvidence, RefundEvidence } from "../contract/evidence.js";
import type { PaymentProvider } from "../contract/provider.js";
import type { LedgerKeyScope, ScanCursor } from "../ledger/repo.js";
import type { PaymentRecord, RefundRecord } from "../ledger/row-records.js";
import { recordRefundDispatchOutcome, settleUnknownRefund } from "../accounting/apply-evidence.js";
import type { OpsDeps } from "./deps.js";
import { RECONCILED_ATTEMPT_OPS, reconcileAttempt } from "./reconcile-attempts.js";
import { applySnapshot, leave, retrieveSnapshot, type Verdict } from "./reconcile-snapshot.js";

export interface ReconcileCounts {
  readonly scanned: number;
  /** Provider evidence accepted by the writer (a snapshot may still await payer action); an attempt closed `ok`. */
  readonly settled: number;
  /** Refunds marked `failed` by the owner rule; capture/void attempts closed `rejected` (always 0 for payments). */
  readonly failed: number;
  /** Still open: an `unknown-aged` alert was raised for each. */
  readonly left: number;
  /** Rows whose reconcile threw (storage fault, ref conflict); retried on the next run. */
  readonly errors: number;
}

/** Where each scan of a pass stopped; null = it saw fewer rows than its limit, so the next pass starts over. */
export interface ReconcileCursor {
  readonly payments: ScanCursor | null;
  readonly refunds: ScanCursor | null;
  readonly attempts: ScanCursor | null;
  /** Independent progress through abandoned sessions; absent when that scan starts over. */
  readonly unconfirmed?: ScanCursor;
}

export interface ReconcileReport {
  readonly payments: ReconcileCounts;
  readonly refunds: ReconcileCounts;
  readonly attempts: ReconcileCounts;
  /** Pass it back (or let `createPaymentsOperator` keep it) so the next pass resumes after these rows. */
  readonly cursor: ReconcileCursor;
}

export interface ReconcileOptions {
  /** Narrow to one workspace + mode; default: every workspace. */
  readonly scope?: LedgerKeyScope;
  /** Resume after a previous pass's `cursor`; default: from the least recently updated rows. */
  readonly cursor?: ReconcileCursor;
  /** Scope row processing once the scan finds work. */
  readonly traceWork?: TrackerScope["run"];
}

type ReconcileObservation = {
  readonly observability?: Pick<ObservabilityPort, "trackOperation">;
  readonly reporter?: Pick<ErrorReporter, "record">;
};
type ReconcilePassInput = { deps: OpsDeps; olderThanMs: number; limit: number; checked?: Map<string, number> };
const RECONCILE_OPERATION = "payments.reconcile";

async function reconcilePayment({ deps, payment, checked }: { deps: OpsDeps; payment: PaymentRecord; checked: Map<string, number> | undefined }): Promise<Verdict> {
  let accepted = false;
  try {
    const snapshot = await retrieveSnapshot({ deps, payment });
    if (!snapshot.ok) return leave({ deps, payment, detail: `payment ${payment.id} is unknown: ${snapshot.why}` });
    accepted = await applySnapshot({ deps, payment, evidence: snapshot.evidence }, snapshot);
    if (accepted) return "settled";
    return leave({ deps, payment, detail: `payment ${payment.id} is unknown: its snapshot was quarantined` });
  } finally {
    // Only accepted observations spend a milestone; provider/storage faults keep the existing retry.
    if (!accepted) checked?.delete(JSON.stringify([payment.workspaceId, payment.mode, payment.id]));
  }
}

/** Could `candidate` (a snapshot refund) be our refund `row`? By our id, its ref, or — when it is bound to no row — anything. */
function couldBe({ candidate, row, refunds }: { candidate: RefundEvidence; row: RefundRecord; refunds: readonly RefundRecord[] }): boolean {
  if (candidate.correlationId === row.id || (row.providerRefundRef !== null && candidate.providerRefundRef === row.providerRefundRef)) return true;
  const boundElsewhere = refunds.some((r) => r.id === candidate.correlationId || r.providerRefundRef === candidate.providerRefundRef);
  return !boundElsewhere;
}

/** The owner rule, after the snapshot was applied: settle `failed` only on a full snapshot that cannot hold our refund. */
async function judgeRefund(
  { deps, payment, refundId, snapshot }: { deps: OpsDeps; payment: PaymentRecord; refundId: string; snapshot: { evidence: PaymentEvidence; provider: PaymentProvider } }
): Promise<Verdict> {
  const refunds = await deps.ledger.transaction({ fn: (tx) => tx.listRefunds({ paymentId: payment.id }) });
  // The refund row exists: it was listed by this run and refunds are never deleted.
  const row = refunds.find((r) => r.id === refundId) as RefundRecord;
  if (row.status === "succeeded" || row.status === "failed") return "settled";
  const label = `refund ${row.id} is ${row.status}`;
  if (row.status !== "unknown") return leave({ deps, payment, detail: `${label}: the provider still reports it in progress` });
  if (snapshot.provider.capabilities.retrieve !== "payment+refunds") return leave({ deps, payment, detail: `${label}: the provider cannot list refunds` });
  if (snapshot.evidence.refunds.some((candidate) => couldBe({ candidate, row, refunds }))) {
    return leave({ deps, payment, detail: `${label}: the snapshot lists a refund that may be it` });
  }
  await deps.ledger.transaction({ fn: (tx) => settleUnknownRefund({
    tx, deps: deps.writer, workspaceId: payment.workspaceId, mode: payment.mode, paymentId: payment.id, source: "retrieve", refundId: row.id, status: "failed",
  }) });
  return "failed";
}

async function reconcileRefund({ deps, refund }: { deps: OpsDeps; refund: RefundRecord }): Promise<Verdict> {
  const target = { workspaceId: refund.workspaceId, mode: refund.mode, paymentId: refund.paymentId };
  // A refund's payment exists in its scope: the composite foreign key guarantees it.
  const payment = (await deps.ledger.transaction({ fn: (tx) => tx.getPayment({ ...target, id: refund.paymentId }) })) as PaymentRecord;
  if (refund.status === "reserved") {
    // Dispatched (Tx1 committed) but never settled: its outcome is unknown, never failed.
    await deps.ledger.transaction({ fn: (tx) => recordRefundDispatchOutcome({ tx, deps: deps.writer, ...target, refundId: refund.id, outcome: "unknown" }) });
  }
  const snapshot = await retrieveSnapshot({ deps, payment });
  if (!snapshot.ok) return leave({ deps, payment, detail: `refund ${refund.id} is unsettled: ${snapshot.why}` });
  // A snapshot the writer refused is not evidence of anything: its empty refund list must not fail ours.
  if (!(await applySnapshot({ deps, payment, evidence: snapshot.evidence }, snapshot))) return leave({ deps, payment, detail: `refund ${refund.id} is unsettled: its snapshot was quarantined` });
  return judgeRefund({ deps, payment, refundId: refund.id, snapshot });
}

async function tally<R extends { id: string; paymentId?: string }>({ rows, judge, report }: {
  rows: readonly R[]; judge: (row: R) => Promise<Verdict>; report: (required: { error: unknown; paymentId: string }) => void;
}): Promise<ReconcileCounts> {
  const counts = { scanned: rows.length, settled: 0, failed: 0, left: 0, errors: 0 };
  for (const row of rows) {
    try {
      counts[await judge(row)] += 1;
    } catch (error) {
      counts.errors += 1;
      // These are ledger IDs, not provider references, customer text or credentials.
      report({ error, paymentId: row.paymentId ?? row.id });
    }
  }
  return counts;
}

function rowReporter({ reporter, tracker }: { reporter: ReconcileObservation["reporter"]; tracker: OperationTracker }): (required: { error: unknown; paymentId: string }) => void {
  return ({ error, paymentId }) => {
    // Reporting must not starve healthy siblings or move the cursor differently.
    orFallbackSync({ work: () => reporter?.record({ error, operation: RECONCILE_OPERATION, step: "Reconcile payment row", tracker },
      { attributes: { "payment.id": paymentId } }), fallback: undefined, step: "Report reconcile row failure" });
  };
}

/** Where a limited scan stopped: its last row when it filled the limit (there may be more), else null (start over). */
function nextCursor({ rows, limit }: { rows: readonly { id: string; updatedAt: number }[]; limit: number }): ScanCursor | null {
  const last = rows.at(-1);
  return rows.length < limit || last === undefined ? null : { updatedAt: last.updatedAt, id: last.id };
}

/** One scan's options: the pass's scope, and that scan's resume position when there is one. */
function scanOptions({ scope, after }: { scope: LedgerKeyScope | undefined; after: ScanCursor | null | undefined }): { scope?: LedgerKeyScope; after?: ScanCursor } {
  return { ...(scope === undefined ? {} : { scope }), ...(after ? { after } : {}) };
}

/** Three age milestones, remembered only by the operator; eviction/restart may repeat a check. */
function sessionDue({ payment, now, checked }: { payment: PaymentRecord; now: number; checked: Map<string, number> | undefined }): boolean {
  const age = now - payment.createdAt;
  const milestone = [15 * 60_000, 60 * 60_000, 25 * 60 * 60_000].filter(at => age >= at).length;
  if (milestone === 0) return false;
  if (!checked) return true;
  const key = JSON.stringify([payment.workspaceId, payment.mode, payment.id]);
  if (checked.get(key) === milestone) return false;
  // At most 1,000 tiny entries per operator, with no per-poll durable write.
  if (!checked.has(key) && checked.size >= 1_000) checked.delete(checked.keys().next().value!);
  checked.set(key, milestone);
  return true;
}

/**
 * One reconcile pass over rows last updated more than `olderThanMs` ago, at most `limit` unknown
 * payments plus an independent `limit` pending/requires-action scan after at least fifteen minutes,
 * `limit` refunds and `limit` capture/void attempts, least recently updated first after the cursor.
 * @param optional.scope - Narrow to one workspace + mode; default: every workspace.
 * @param optional.cursor - A previous pass's `cursor`; default: start from the oldest rows.
 */
async function reconcilePass(
  required: ReconcilePassInput,
  optional: ReconcileOptions & ReconcileObservation = {},
): Promise<ReconcileReport> {
  return runTracedOperation({ observability: optional.observability, name: RECONCILE_OPERATION,
    work: tracker => scanReconcileRows({ ...required, report: rowReporter({ reporter: optional.reporter, tracker }) }, optional),
  }, { completed: result => {
    const failed = result.payments.errors + result.refunds.errors + result.attempts.errors > 0;
    return { outcome: failed ? "row_errors" : "completed", failed };
  } });
}

async function scanReconcileRows(
  { deps, olderThanMs, limit, checked, report }: ReconcilePassInput & { report: ReturnType<typeof rowReporter> },
  optional: ReconcileOptions = {},
): Promise<ReconcileReport> {
  const updatedBefore = deps.now() - olderThanMs;
  // Customer action can take minutes; query stale sessions only after a missed-webhook grace.
  const unconfirmedBefore = deps.now() - Math.max(olderThanMs, 15 * 60_000);
  const { scope, cursor } = optional;
  const { payments, unconfirmed, refunds, attempts } = await deps.ledger.transaction({ fn: async (tx) => ({
    payments: await tx.listUnknownPayments({ updatedBefore, limit }, scanOptions({ scope, after: cursor?.payments })),
    unconfirmed: await tx.listUnknownPayments({ updatedBefore: Number.MIN_SAFE_INTEGER, unconfirmedBefore, limit }, scanOptions({ scope, after: cursor?.unconfirmed })),
    refunds: await tx.listUnsettledRefunds({ updatedBefore, limit }, scanOptions({ scope, after: cursor?.refunds })),
    attempts: await tx.listOpenAttempts({ ops: RECONCILED_ATTEMPT_OPS, updatedBefore, limit }, scanOptions({ scope, after: cursor?.attempts })),
  }) });
  const due = unconfirmed.filter(payment => sessionDue({ payment, now: deps.now(), checked }));
  const unconfirmedCursor = nextCursor({ rows: unconfirmed, limit });
  const processBatch = async (): Promise<ReconcileReport> => ({
    payments: await tally({ rows: [...payments, ...due], report, judge: (payment) => reconcilePayment({ deps, payment, checked }) }),
    refunds: await tally({ rows: refunds, report, judge: (refund) => reconcileRefund({ deps, refund }) }),
    attempts: await tally({ rows: attempts, report, judge: (attempt) => reconcileAttempt({ deps, attempt }) }),
    cursor: {
      payments: nextCursor({ rows: payments, limit }), refunds: nextCursor({ rows: refunds, limit }), attempts: nextCursor({ rows: attempts, limit }),
      ...(unconfirmedCursor ? { unconfirmed: unconfirmedCursor } : {}),
    },
  });
  const hasRows = payments.length + due.length + refunds.length + attempts.length > 0;
  return hasRows && optional.traceWork ? optional.traceWork(processBatch) : processBatch();
}

/**
 * Runs one bounded pass without remembering session polling milestones. Scheduled hosts should use
 * createPaymentsOperator/createCursorReconciler so unchanged sessions are checked at most once per
 * 15-minute, one-hour and 25-hour milestone, apart from a restart or bounded-memory eviction.
 */
export async function reconcileUnknown(
  required: { deps: OpsDeps; olderThanMs: number; limit: number },
  optional: ReconcileOptions & ReconcileObservation = {}
): Promise<ReconcileReport> {
  return reconcilePass(required, optional);
}

const MAX_SCOPED_CURSORS = 1_000;

/**
 * `reconcileUnknown` that remembers recent scopes's cursor between calls (one per scope; the
 * unscoped pass has its own), so a host that just calls it on a timer makes progress. An explicit
 * `optional.cursor` overrides the remembered one. In-process only: a restart starts over, which
 * only costs one pass over the oldest rows. A scope whose cursor is evicted also starts over.
 */
export function createCursorReconciler(
  { deps }: { deps: OpsDeps },
  observation: ReconcileObservation = {}
): (required: { olderThanMs: number; limit: number }, optional?: ReconcileOptions) => Promise<ReconcileReport> {
  const cursors = new Map<string, ReconcileCursor>();
  let unscopedCursor: ReconcileCursor | undefined;
  const checked = new Map<string, number>();
  return async ({ olderThanMs, limit }, optional = {}) => {
    const key = optional.scope === undefined ? undefined : `${optional.scope.workspaceId}:${optional.scope.mode}`;
    const cursor = optional.cursor ?? (key === undefined ? unscopedCursor : cursors.get(key));
    const report = await reconcilePass({ deps, olderThanMs, limit, checked }, { ...observation, ...optional, ...(cursor ? { cursor } : {}) });
    if (key === undefined) {
      unscopedCursor = report.cursor;
    } else {
      cursors.delete(key);
      cursors.set(key, report.cursor);
      if (cursors.size > MAX_SCOPED_CURSORS) cursors.delete(cursors.keys().next().value!);
    }
    return report;
  };
}
