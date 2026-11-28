import Database from "better-sqlite3";
import { sql } from "kysely";
import { expect, test } from "vitest";
import { tableExists } from "@jini-ai/db/kernel";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { createBackstopService } from "../../content/backstop-service.js";
import type { BackstopAuditRecord } from "../backstop-audit.js";
import { createBackstopAuditSqlPort } from "../sql/backstop-audit-repo.js";

test("BUG Q-JB02-9: a duplicate send cannot overwrite the successful backstop receipt", async () => {
  const kernel = openMemorySqliteKernel<unknown>({ open: (path, options) => new Database(path, options) });
  try {
    await kernel.execute(sql`CREATE TABLE backstop_log (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, direction TEXT NOT NULL,
      actor_id TEXT NOT NULL, destination TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL,
      items_json TEXT NOT NULL, gap_labels_json TEXT NOT NULL, result TEXT NOT NULL,
      run_id TEXT, details_json TEXT NOT NULL, inverses_json TEXT NOT NULL)`);
    const audit = createBackstopAuditSqlPort({ kernel, tables: { log: "backstop_log" }, tableExists });
    const { runAuditedBackstop } = createBackstopService({
      redact: ({ text }) => ({ text }),
      policy: {
        checkRawValues: () => null, gapLabelFor: () => "table:notes",
        limits: { rows: 1, files: 1, bytes: 1000 }, copy: { selectionLimit: "Too many items", bundleLimit: "Bundle too large" },
      },
    });
    const planned: BackstopAuditRecord = {
      id: "send-a", workspaceId: "site", direction: "source", actorId: "editor", destination: "https://live.example",
      reason: "Repair the footer", at: "2026-11-28T12:00:00.000Z",
      items: [{ entityType: "raw-row", id: "notes:footer", afterHash: "hash-a" }],
      gapLabels: ["table:notes"], result: "planned", runId: null, details: { peerId: "live" }, inverses: [],
    };
    const key = { workspaceId: planned.workspaceId, id: planned.id };
    await audit.save({ record: planned });
    // Both requests passed the route's planned-state check before the first one redeemed the plan.
    const first = await audit.get(key);
    const second = await audit.get(key);
    expect([first, second]).toStrictEqual([planned, planned]);
    if (!first || !second) throw new Error("Backstop plan was not stored");
    const receipt = { runId: "live-run-a", applied: 1 };
    expect(await runAuditedBackstop({ audit, record: first, work: async () => receipt })).toStrictEqual(receipt);

    await Promise.allSettled([runAuditedBackstop({
      audit, record: second, work: async () => { throw new Error("Plan already used"); },
    })]);

    expect(await audit.get(key)).toStrictEqual({ ...planned, result: "success", runId: "live-run-a", details: receipt });
    expect(await audit.gaps({ workspaceId: key.workspaceId })).toStrictEqual([{
      label: "table:notes", count: 1, lastReason: "Repair the footer", lastAt: "2026-11-28T12:00:00.000Z",
    }]);
  } finally {
    await kernel.close();
  }
});
