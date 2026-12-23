import { createOrderPaymentProjector } from "../catalog/index.js";
import { createInboxWorker, createOutboxRelay, createPaymentsOperator, LedgerConstraintError } from "../payments/kernel.js";
import type { CommerceBindings, CommercePayments } from "./binding.js";
import type { CommerceParts } from "./parts.js";
import type { CommerceHostWorkerRequired } from "./worker.js";

const BATCH = 25;
const RECONCILE_EVERY_MS = 60_000;

/** Records a blocked order projection before acknowledging it; thrown faults are redelivered. */
function createProjectionRelay({ parts, payments }: { parts: CommerceParts; payments: CommercePayments }) {
  const { ledger, host } = parts;
  const { sharedDeps, alerts, settle } = payments;
  const projector = createOrderPaymentProjector({ deps: settle });
  return createOutboxRelay({
    ledger, now: sharedDeps.now,
    publish: {
      publish: async ({ message }) => {
        const outcome = await projector.handle({ message });
        if (outcome !== "blocked" && outcome !== "not_succeeded") return;
        try {
          await ledger.transaction({
            fn: (tx) => tx.insertQuarantine({ entry: {
              id: `commerce-projection:${message.id}`, workspaceId: message.workspaceId, mode: message.mode,
              paymentId: message.aggregateId, subject: "order-projection", reason: outcome,
              evidenceJson: JSON.stringify({ ...message.payload, siteId: host.scope.siteId }), createdAt: sharedDeps.now(),
            } }),
          });
        } catch (error) {
          // An acknowledgement may fail after this insert; the same message keeps one record.
          if (!(error instanceof LedgerConstraintError && error.kind === "unique" && error.table === "commerce_quarantine")) throw error;
        }
        await alerts.raise({ alert: { kind: "fulfillment-blocked", workspaceId: message.workspaceId, mode: message.mode,
          paymentId: message.aggregateId, detail: `order ${message.payload.reference}: ${outcome}` } });
      },
    },
  });
}

/** Whether recorded payments, provider messages or order updates are still waiting. */
async function hasPending({ parts }: { parts: CommerceParts }): Promise<boolean> {
  const { storage, ledger, host } = parts;
  if (!storage.state.payments) return false;
  if (await ledger.transaction({ fn: (tx) => tx.hasOpenPayment({ workspaceId: host.scope.workspaceId }) })) return true;
  return ledger.transaction({
    fn: async (tx) => (await tx.listDueInbox({ now: Number.MAX_SAFE_INTEGER, limit: 1 })).length > 0
      || (await tx.listPendingOutbox({ limit: 1 })).length > 0,
  });
}

/** One settlement pass over the recorded work, whether or not the store is still enabled. */
export function createSettlement({ parts, bindings }: { parts: CommerceParts; bindings: CommerceBindings }): Pick<CommerceHostWorkerRequired, "hasPending" | "run" | "reportsWork"> {
  const { host, storage, isActive } = parts;
  const { sharedDeps, alerts } = bindings.payments;
  const inbox = createInboxWorker(sharedDeps, { alerts });
  const relay = createProjectionRelay({ parts, payments: bindings.payments });
  const operator = createPaymentsOperator(sharedDeps, { alerts });
  let lastReconcile = 0;
  const reconcile = async (): Promise<number> => {
    if (sharedDeps.now() - lastReconcile < RECONCILE_EVERY_MS) return 0;
    lastReconcile = sharedDeps.now();
    let scanned = 0;
    for (const mode of ["test", "live"] as const) {
      const report = await operator.reconcileUnknown({ olderThanMs: RECONCILE_EVERY_MS, limit: 10 }, { scope: { workspaceId: host.scope.workspaceId, mode } });
      scanned += report.payments.scanned + report.refunds.scanned + report.attempts.scanned;
    }
    return scanned;
  };
  return {
    hasPending: () => hasPending({ parts }),
    reportsWork: true,
    run: async ({ setStage }) => {
      setStage("schema");
      if (await isActive()) await storage.ensureSchema();
      else await storage.ensurePaymentSchema();
      setStage("binding");
      await bindings.resolve(); // Refreshes the drain selection even when no provider call follows.
      setStage("inbox");
      const received = await inbox.runOnce({ limit: BATCH });
      setStage("projection");
      const projected = storage.state.catalog ? await relay.runOnce({ limit: BATCH }) : { stopped: false, published: 0 };
      setStage("reconcile");
      const reconciled = await reconcile();
      if (projected.stopped) {
        setStage("projection");
        throw new Error("Durable order projection is delayed; its outbox message remains queued.");
      }
      return received.seen + projected.published + reconciled > 0;
    },
  };
}
