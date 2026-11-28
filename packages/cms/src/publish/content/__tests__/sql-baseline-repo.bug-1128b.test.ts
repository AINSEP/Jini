import Database from "better-sqlite3";
import { sql } from "kysely";
import { expect, test } from "vitest";
import { openMemorySqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { applyOrdinaryRow, type ApplyRowContext, type InspectedRow } from "../apply-row.js";
import { CONTENT_HASH_VERSION } from "../content-hash.js";
import type { PublishContentOutcomeRow } from "../plan-rows.js";
import { SqlPublishContentBaselineRepo } from "../sql/baseline-repo.js";
import type { PublishContentHandler } from "../type-registry.js";
import type { PackedEntity } from "../../transfer/index.js";

test("BUG Q-JB02-8: a delayed import cannot replace the baseline for a newer landed version", async () => {
  const kernel = openMemorySqliteKernel<unknown>({ open: (path, options) => new Database(path, options) });
  try {
    await kernel.execute(sql`CREATE TABLE baselines (
      workspace_id TEXT NOT NULL, peer_principal_id TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      hash_at_last_sync TEXT NOT NULL, hash_version INTEGER NOT NULL, synced_at TEXT NOT NULL, run_id TEXT NOT NULL,
      PRIMARY KEY (workspace_id, peer_principal_id, entity_type, entity_id))`);
    const baselineRepo = new SqlPublishContentBaselineRepo({ kernel, tables: { baselines: "baselines" } });
    const key = { workspaceId: "site", peerPrincipalId: "peer", entityType: "note", entityId: "note-a" };
    const hashVersion = CONTENT_HASH_VERSION;
    const handlerKey = "note:note-a";
    let live: InspectedRow | null = null;
    const handler: PublishContentHandler = {
      entityType: "note", schemaVersion: 1, permission: "note.write", dependsOn: [],
      async *pack() {},
      precheck: async () => null,
      inspect: async ({ id }) => id === "note-a" ? live : null,
      apply: async ({ entity, expectedVersion }) => {
        if (entity.id !== "note-a" || expectedVersion !== live?.version) throw new Error("note changed");
        live = { version: (live?.version ?? 0) + 1, hash: entity.contentHash };
        return { changeSetId: `change-${live.version}` };
      },
    };
    const newerAt = "2026-11-28T12:01:00.000Z";
    let nowMs = Date.parse("2026-11-28T12:00:00.000Z");
    async function apply(runId: string, contentHash: string, outcome: "created" | "forced", recordContentApplied: ApplyRowContext["recordContentApplied"]) {
      const entity: PackedEntity = { entityType: "note", id: "note-a", schemaVersion: 1, contentHash, hashVersion, requiredBlobs: [], state: { body: contentHash } };
      const row: PublishContentOutcomeRow = { entityType: "note", entityId: "note-a", entityLabel: null,
        outcome, writes: true, reason: outcome === "forced" ? "Operator confirmed overwrite" : null, canOverwrite: false, retires: null };
      const ctx: ApplyRowContext = {
        workspaceId: key.workspaceId, sourcePrincipalId: key.peerPrincipalId, runId, principalId: "editor",
        entityByKey: new Map([[handlerKey, entity]]), handlerByType: new Map([["note", handler]]),
        baselineRepo, clock: { nowMs: () => nowMs }, getSeedHash: async () => null, recordContentApplied,
      };
      return applyOrdinaryRow({ step: { row, ctx, key: handlerKey, entity, handler, current: await handler.inspect({ id: entity.id }) } });
    }

    const newerBaseline = { ...key, hashAtLastSync: "hash-new", hashVersion, syncedAt: newerAt, runId: "new-run" };
    await apply("old-run", "hash-old", "created", async () => {
      // The first content write has committed but its run-ledger write has not returned.
      nowMs = Date.parse(newerAt);
      expect((await apply("new-run", "hash-new", "forced", async () => {})).changeSetId).toBe("change-2");
      expect(await baselineRepo.findOne(key)).toStrictEqual(newerBaseline);
      nowMs += 60_000;
    });

    expect(await handler.inspect({ id: "note-a" })).toStrictEqual({ version: 2, hash: "hash-new" });
    expect(await baselineRepo.findOne(key)).toStrictEqual(newerBaseline);
  } finally {
    await kernel.close();
  }
});
