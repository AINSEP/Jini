import type { LedgerKeyScope, LedgerTx, PaymentsLedger, QuarantineRecord } from "../payments/kernel.js";
import type { CommerceHostScope } from "./worker.js";

const LIMIT = 10;
/** An unconfirmed outcome older than this needs a person: providers stop retrying by then. */
const UNCONFIRMED_AFTER_MS = 25 * 60 * 60_000;

interface ScanContext { tx: LedgerTx; scope: LedgerKeyScope; siteId: string }

async function quarantinedOrder({ tx, scope, siteId }: ScanContext, { row }: { row: QuarantineRecord }): Promise<string | null> {
  const payment = row.paymentId ? await tx.getPayment({ ...scope, id: row.paymentId }) : null;
  if (payment) return payment.siteId === siteId ? payment.reference : null;
  if (row.subject !== "order-projection") return null;
  // Only a projection record carries a site identity this module wrote itself.
  try {
    const evidence = JSON.parse(row.evidenceJson) as { siteId?: unknown; reference?: unknown };
    return evidence.siteId === siteId && typeof evidence.reference === "string" ? evidence.reference : null;
  } catch {
    return null;
  }
}

/** Pages past other sites' rows so they cannot use up this site's ten. */
async function unknownReferences({ tx, scope, siteId }: ScanContext, { unconfirmedBefore }: { unconfirmedBefore: number }): Promise<string[]> {
  const found: string[] = [];
  for (let after: { updatedAt: number; id: string } | undefined; ;) {
    const page = await tx.listUnknownPayments(
      { updatedBefore: Number.MAX_SAFE_INTEGER, unconfirmedBefore, limit: LIMIT }, after ? { scope, after } : { scope });
    for (const row of page) if (row.siteId === siteId) found.push(row.reference);
    const last = page.at(-1);
    if (found.length >= LIMIT || page.length < LIMIT || !last) return found.slice(0, LIMIT);
    after = { updatedAt: last.updatedAt, id: last.id };
  }
}

/** Pages past other sites' rows, as {@link unknownReferences} does. */
async function quarantinedReferences(context: ScanContext): Promise<string[]> {
  const found: string[] = [];
  for (let after: { createdAt: number; id: string } | undefined; ;) {
    const page = await context.tx.listQuarantine(context.scope, { unresolvedOnly: true, limit: LIMIT, ...(after && { after }) });
    for (const row of page) {
      const reference = await quarantinedOrder(context, { row });
      if (reference) found.push(reference);
    }
    const last = page.at(-1);
    if (found.length >= LIMIT || page.length < LIMIT || !last) return found.slice(0, LIMIT);
    after = { createdAt: last.createdAt, id: last.id };
  }
}

async function scanMode(context: ScanContext, { unconfirmedBefore }: { unconfirmedBefore: number }): Promise<string[]> {
  const found = await unknownReferences(context, { unconfirmedBefore });
  return [...found, ...(await quarantinedReferences(context))];
}

/** Order references an operator must look at. Bounded scans on demand; never polls. */
export function createCommerceAttentionReader({ ledger, scope, storage, now }: {
  ledger: PaymentsLedger;
  scope: CommerceHostScope;
  storage: { readonly payments: boolean };
  now: () => number;
}): () => Promise<string[]> {
  return async () => {
    if (!storage.payments) return [];
    const found = new Set<string>();
    await ledger.transaction({ fn: async (tx) => {
      for (const mode of ["test", "live"] as const) {
        const context = { tx, scope: { workspaceId: scope.workspaceId, mode }, siteId: scope.siteId };
        for (const reference of await scanMode(context, { unconfirmedBefore: now() - UNCONFIRMED_AFTER_MS })) found.add(reference);
      }
    } });
    return [...found].slice(0, LIMIT);
  };
}
