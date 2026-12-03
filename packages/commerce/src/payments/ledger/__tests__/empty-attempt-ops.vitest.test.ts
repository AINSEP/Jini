import { expect, test, vi } from "vitest";
import Database from "better-sqlite3";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { sqlPaymentsLedger } from "../sql/repo.sql.js";
import { migrateCommercePayments } from "../sql/migrations/index.js";
import { runMigrations } from "@jini-ai/db/migrate";

test("an empty attempt operation selection returns no rows without reading the database", async () => {
  const kernel = openMemorySqliteKernel<unknown>({ open: (file, options) => new Database(file, options) });
  try {
    await migrateCommercePayments({ kernel, runMigrations });
    const read = vi.spyOn(kernel, "run");
    const ledger = sqlPaymentsLedger({ kernel });
    const attempts = await ledger.transaction({ fn: (tx) => tx.listOpenAttempts({ ops: [], updatedBefore: 102, limit: 10 }) });
    expect(attempts).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await kernel.close();
  }
});
