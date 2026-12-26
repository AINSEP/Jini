import type { ObservabilityPort, OperationTracker, TrackerScope } from "@jini-ai/core/contracts/observability";
import { endOnce, startOperation, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { StorageTransport } from "@jini-ai/core/contracts/storage";

import {
  createSettlementWorker,
  type CommerceWorkerOptional,
  type CommerceWorkerRequired,
} from "../payments/ingest/settlement-worker.js";
import type { CommerceDatabasePort } from "./database.js";

type SettlementStage = "schema" | "binding" | "inbox" | "projection" | "reconcile";
type Ownership = CommerceWorkerOptional["withOwnership"];
type Reporter = Pick<ErrorReporter, "record">;

export interface CommerceHostScope { workspaceId: string; siteId: string }

/** The PostgreSQL session-lock key. Never change it: during a deploy an old and a new process would
 * each take a lock of their own and settle the same payment. */
export function commerceSettlementLockKey({ workspaceId, siteId }: CommerceHostScope): string {
  return JSON.stringify(["commerce:settlement-worker", workspaceId, siteId]);
}

export interface CommerceHostWorkerRequired {
  kernel: { readonly transport: StorageTransport };
  database: Pick<CommerceDatabasePort, "withSessionLock" | "acquireLockFile">;
  scope: CommerceHostScope;
  /** Whether this process serves the site and so settles its payments. */
  owner: boolean;
  /** Holds the owner lock file when the database is not pooled PostgreSQL. */
  lockDirectory: string;
  active(): Promise<boolean>;
  hasPending(): Promise<boolean>;
  /** One settlement pass; `setStage` names the part that was running if it fails. */
  run(required: { setStage: (stage: SettlementStage) => void; traceWork: TrackerScope["run"] }): Promise<void>;
  warn(message: string): void;
}

export interface CommerceHostWorkerOptional {
  /** The pass calls traceWork after its batch reads find work. */
  traceDiscoveredWork?: boolean;
  ownership?: Ownership | undefined;
  reporter?: Reporter | undefined;
  observability?: Pick<ObservabilityPort, "trackOperation"> | undefined;
  schedule?: CommerceWorkerOptional["schedule"] | undefined;
}

class SettlementPassFailure extends Error {
  readonly stage: SettlementStage;
  readonly tracker: OperationTracker;
  constructor(required: { cause: unknown; stage: SettlementStage; tracker: OperationTracker }) {
    super("The settlement pass could not finish. Durable payment work remains queued.", { cause: required.cause });
    this.stage = required.stage;
    this.tracker = required.tracker;
  }
}

/** The worker decides when a delayed state becomes an incident; the pass only ends its span. */
async function tracePass(
  required: Pick<CommerceHostWorkerRequired, "run">,
  optional: Pick<CommerceHostWorkerOptional, "observability" | "traceDiscoveredWork">,
): Promise<void> {
  let tracker: OperationTracker | undefined;
  const getTracker = () => tracker ??= startOperation({ name: "commerce.settlement", observability: optional.observability });
  const traceWork: TrackerScope["run"] = (work) => getTracker().run(work);
  let stage: SettlementStage = "schema";
  try {
    const run = () => required.run({ setStage: (next) => { stage = next; }, traceWork });
    await (optional.traceDiscoveredWork ? run() : traceWork(run));
  } catch (cause) {
    const tracker = getTracker();
    endOnce({ tracker, verdict: { outcome: "failed", failed: true, attributes: { settlementStage: stage } } });
    // One failure object per pass keeps the reporter's deduplication to this occurrence.
    throw new SettlementPassFailure({ cause, stage, tracker });
  }
  if (tracker) endOnce({ tracker, verdict: { outcome: "completed", failed: false } });
}

function recordFailure({ error, reporter }: { error: unknown; reporter: Reporter }): void {
  if (error instanceof SettlementPassFailure) {
    reporter.record({ error, operation: "commerce.settlement", step: "Settle recorded payments", tracker: error.tracker },
      { attributes: { settlementStage: error.stage } });
    return;
  }
  reporter.record({ error, operation: "commerce.settlement", step: "Check settlement ownership and pending work" },
    { attributes: { settlementStage: "ownership" } });
}

function settlementWarn(required: Pick<CommerceHostWorkerRequired, "warn">, reporter: Reporter | undefined): CommerceWorkerRequired["warn"] {
  return ({ message }, detail) => {
    if (!reporter || !detail || !Object.hasOwn(detail, "error")) {
      required.warn(message);
      return;
    }
    recordFailure({ error: detail.error, reporter });
  };
}

/** A session lock on pooled PostgreSQL, else an owner lock file held for the callback. */
function defaultOwnership(required: Pick<CommerceHostWorkerRequired, "kernel" | "database" | "scope" | "lockDirectory">): Ownership {
  if (required.kernel.transport === "node-postgres") {
    return (run) => required.database.withSessionLock({ key: commerceSettlementLockKey(required.scope), run });
  }
  return async (run) => {
    const release = required.database.acquireLockFile({ directory: required.lockDirectory, fileName: "commerce-worker.lock" });
    // A held lock is the worker's "another process settles" answer, not a failed pass.
    if (!release) return { acquired: false };
    try {
      await run();
      return { acquired: true };
    } finally {
      release();
    }
  };
}

/** A timer that never keeps the process alive. */
function unrefTimer(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, delayMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** The settlement worker bound to a host's ownership, timer, reporting and tracing. */
export function createCommerceHostWorker(
  required: CommerceHostWorkerRequired,
  optional: CommerceHostWorkerOptional = {},
): ReturnType<typeof createSettlementWorker> {
  return createSettlementWorker({
    owner: required.owner,
    active: () => required.active(),
    hasPending: () => required.hasPending(),
    run: () => tracePass(required, optional),
    warn: settlementWarn(required, optional.reporter),
    withOwnership: optional.ownership ?? defaultOwnership(required),
    schedule: optional.schedule ?? unrefTimer,
  });
}
