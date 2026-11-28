import assert from "node:assert/strict";
import { test } from "vitest";
import { sql } from "kysely";
import { openMemorySqliteKernel } from "../../kernel/sqlite/driver.js";
import type { JournalDatabase } from "../../recovery/journal-kernel.js";
import { SqliteMigrationRunsRepo } from "../../recovery/journal-repo.sql.js";
import { applyDatabaseJournalSchema } from "../../recovery/journal-schema.js";
import { openSqlite } from "../helpers.js";

test("BUG J-B28: resolving a run leaves another site's journal unchanged", async () => {
  const kernel = openMemorySqliteKernel<JournalDatabase>({ open: openSqlite });
  try {
    await applyDatabaseJournalSchema({ kernel });
    const a = new SqliteMigrationRunsRepo({ db: kernel, siteId: "site-a" });
    const b = new SqliteMigrationRunsRepo({ db: kernel, siteId: "site-b" });
    await a.insert({ id: "run-a", dialect: "sqlite", status: "VERIFYING", createdAt: "t0", updatedAt: "t0" });
    await b.insert({ id: "run-b", dialect: "sqlite", status: "VERIFYING", createdAt: "t0", updatedAt: "t0" });

    await a.markResolved({ id: "run-a" });
    await a.markResolved({ id: "run-b" });

    assert.deepEqual(await kernel.query(sql`SELECT site_id, id, status FROM migration_runs ORDER BY id`), [
      { site_id: "site-a", id: "run-a", status: "RESTORED" },
      { site_id: "site-b", id: "run-b", status: "VERIFYING" },
    ]);
  } finally {
    await kernel.close();
  }
});
