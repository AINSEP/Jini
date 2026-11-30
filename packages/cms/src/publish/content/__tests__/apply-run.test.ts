import { expect, it } from "vitest";
import { currentChangeSetIds, currentReport, currentRetiredChangeSetIds, runItemStates, saveRunSnapshot, type ApplyRun } from "../apply-run.js";
import { InMemoryPublishContentBaselineRepo } from "../baseline-repo.js";
import { InMemoryPublishContentBundleRepo } from "../../transfer/index.js";
import { InMemoryPublishContentRunRepo, type PublishContentRunItemState } from "../run-repo.js";
import type { PublishContentOutcomeRow } from "../plan-rows.js";

function fixture({ missing = false }: { missing?: boolean }): ApplyRun<{}> {
  const rows: PublishContentOutcomeRow[] = ["first", "second", "third"].map(entityId => ({
    entityType: "note", entityId, entityLabel: null, outcome: "created", writes: true, reason: null, canOverwrite: false, retires: null,
  }));
  const clock = { nowMs: () => 0 };
  const idGen = { newId: () => "unused" };
  const report = { refused: false, refusalReason: null, applyOrder: ["note"], rows };
  return {
    runId: "run-7", startedAt: "2026-01-01T00:00:00Z", sourcePrincipalId: "source", principalId: "operator", restorePointId: "restore-7",
    entities: [], entityByKey: new Map(), handlerByType: new Map(), handlerDeps: { workspaceId: "w", clock, idGen, ports: {} }, transactional: false,
    input: { workspaceId: "w", bundleRepo: new InMemoryPublishContentBundleRepo(), baselineRepo: new InMemoryPublishContentBaselineRepo(), runRepo: new InMemoryPublishContentRunRepo(), publishContentDeps: { workspaceId: "w", clock, idGen, ports: {} }, clock, idGen },
    progress: { report, effectiveRowsByKey: new Map<string, PublishContentOutcomeRow>([["note:first", { ...rows[0]!, outcome: "conflict", writes: false, reason: "Changed" }]]),
      itemByKey: new Map<string, PublishContentRunItemState>((missing ? rows.slice(1) : rows).map(row => ["note:" + row.entityId, {
        entityType: "note", entityId: row.entityId, phase: "completed", outcome: row.outcome, writes: true, reason: null,
        idempotencyKey: "key-" + row.entityId, changeSetId: row.entityId === "third" ? null : "shared-change",
        retiredChangeSetId: row.entityId === "second" ? "retired-change" : null, errorSummary: null, updatedAt: "2026-01-01T00:00:00Z",
      }])), auditRecord: undefined, activeItemKey: null },
  };
}

it("persists effective rows while preserving untouched outcomes and separate retired change sets", async () => {
  const run = fixture({});
  expect(currentChangeSetIds({ run })).toEqual(["shared-change"]);
  expect(currentRetiredChangeSetIds({ run })).toEqual(["retired-change"]);
  expect(currentReport({ run }).rows.map(({ entityId, outcome, writes, reason }) => ({ entityId, outcome, writes, reason }))).toEqual([
    { entityId: "first", outcome: "conflict", writes: false, reason: "Changed" },
    { entityId: "second", outcome: "created", writes: true, reason: null },
    { entityId: "third", outcome: "created", writes: true, reason: null },
  ]);
  await saveRunSnapshot({ run, phase: "applied", finishedAt: "2026-01-01T00:01:00Z" });
  const stored = await run.input.runRepo.findById({ workspaceId: "w", id: "run-7" });
  expect(stored).toMatchObject({ phase: "applied", peerPrincipalId: "source", actorId: "operator", restorePointId: "restore-7", finishedAt: "2026-01-01T00:01:00Z", changeSetIdsJson: '["shared-change"]' });
  expect(JSON.parse(stored!.reportJson!).rows.map((row: PublishContentOutcomeRow) => row.outcome)).toEqual(["conflict", "created", "created"]);
  expect(run.progress.report.rows.map(row => row.outcome)).toEqual(["created", "created", "created"]);
});

it("rejects incomplete run state with the exact entity identity before saving a snapshot", async () => {
  const run = fixture({ missing: true });
  expect(() => runItemStates({ run })).toThrowError(new Error("Publish content run has no state for note first"));
  await expect(saveRunSnapshot({ run, phase: "failed", finishedAt: null })).rejects.toThrowError(new Error("Publish content run has no state for note first"));
  expect(await run.input.runRepo.findById({ workspaceId: "w", id: "run-7" })).toBeNull();
});
