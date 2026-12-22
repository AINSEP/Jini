import { formatErrorForLog } from "@jini-ai/core";
import { kernelSessionPoolMax, tableExists } from "@jini-ai/db/kernel";

import { migrateCommerceCatalog } from "../catalog/sql/migrations/index.js";
import { migrateCommercePayments } from "../payments/ledger/sql/migrations/index.js";
import type { CommerceModuleHost, CommerceModuleOptional } from "./types.js";

const POOL_TOO_SMALL = "Checkout is paused because payment settlement requires a PostgreSQL pool with at least 2 connections.";

/** Runs `work` once, sharing the result; a failure is forgotten so the next caller tries again. */
function retryable(work: () => Promise<unknown>): { run(): Promise<void>; pending(): Promise<unknown> | undefined } {
  let current: Promise<unknown> | undefined;
  return {
    run: async () => {
      current ??= work();
      try { await current; } catch (error) { current = undefined; throw error; }
    },
    pending: () => current,
  };
}

/** A store that was never enabled runs no store migration: boot only asks whether two tables exist. */
export function createCommerceStorage({ host }: { host: CommerceModuleHost }) {
  const { kernel, migrations } = host;
  const state = { closed: false, payments: false, catalog: false };
  const probe = retryable(async () => {
    const [payments, products] = await Promise.all([
      tableExists({ kernel, table: "commerce_payments" }),
      tableExists({ kernel, table: "commerce_products" }),
    ]);
    state.payments = payments;
    state.catalog = products;
  });
  const paymentSchema = retryable(() => migrateCommercePayments({ kernel, runMigrations: migrations.run }));
  const schema = retryable(async () => {
    await migrateCommerceCatalog({ kernel, runMigrations: migrations.run, ledgerTable: migrations.catalogLedgerTable });
    await paymentSchema.run();
    state.payments = true;
    state.catalog = true;
  });
  const poolProblem = kernel.transport === "node-postgres" && (kernelSessionPoolMax({ kernel }) ?? 2) < 2 ? POOL_TOO_SMALL : null;
  return {
    state,
    poolProblem,
    probe: probe.run,
    ensureSchema: schema.run,
    ensurePaymentSchema: paymentSchema.run,
    /** Migrations still running when the module closes; their callers report any failure. */
    settled: async (): Promise<void> => { await Promise.allSettled([schema.pending(), paymentSchema.pending()]); },
  };
}

/** The host's on/off reading, with one warning for each outage. */
export function createCommerceActivation(
  required: Pick<CommerceModuleHost, "isEnabled"> & { warn: (message: string) => void },
  optional: Pick<CommerceModuleOptional, "redaction"> = {},
): () => Promise<boolean> {
  let unreadable = false;
  return async () => {
    try {
      const active = await required.isEnabled();
      unreadable = false;
      return active;
    } catch (error) {
      if (!unreadable) {
        required.warn(`Commerce activation cannot be confirmed. Checkout is paused; existing payments continue draining. Re-enable Commerce through plugin settings once activation storage is available. Cause: ${formatErrorForLog({ error }, optional.redaction)}`);
      }
      unreadable = true;
      return false;
    }
  };
}
