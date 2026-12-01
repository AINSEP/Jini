import { expect, it } from "vitest";
import { NOW, WORKSPACE, postRepo, postRow } from "./post-coverage.fixture.js";
import { bindInMemoryPostRepo } from "../repo.memory.js";
import { createMediaAccessEvidence } from "../../media/site/access-evidence.js";

it("go-live candidates use an exclusive lower bound and include its immediate successor", async () => {
  const publishAt = "2026-11-25T11:00:00.000Z";
  const older = postRow({ id: "older", slug: "older", status: "published", publishAt: "2026-11-25T10:59:59.999Z" });
  const boundary = postRow({ id: "boundary", slug: "boundary", status: "published", publishAt });
  const later = postRow({ id: "later", slug: "later", status: "published", publishAt: "2026-11-25T11:00:00.001Z" });
  const repo = postRepo([later, older, boundary, { ...later, id: "foreign", workspaceId: "foreign" }]);
  expect(await repo.listGoLiveCandidates({ workspaceId: WORKSPACE, nowIso: NOW })).toEqual([older, boundary, later]);
  expect(await repo.listGoLiveCandidates({ workspaceId: WORKSPACE, nowIso: NOW, afterIso: publishAt })).toEqual([later]);
  expect(await repo.listGoLiveCandidates({ workspaceId: WORKSPACE, nowIso: NOW, afterIso: later.publishAt! })).toEqual([]);
});

it("a failed transaction restores saved content, autosaves and revision history together", async () => {
  const original = postRow();
  const repo = postRepo([original]);
  const key = { workspaceId: WORKSPACE, id: original.id };
  const history = { workspaceId: WORKSPACE, postId: original.id };
  const snapshot = { baseVersion: 4, bodyFormat: "doc" as const, bodyJson: { type: "doc" },
    title: "Parked title", slug: original.slug, savedAt: NOW, savedByPrincipalId: "editor" };
  expect(await repo.writeAutosave({ ...key, snapshot })).toEqual({ applied: true });
  const failure = new Error("late transaction failure");
  await expect(repo.transaction({ fn: async () => {
    await repo.save({ ...original, title: "Aborted", version: 5 });
    await repo.clearAutosave(key);
    await repo.appendRevision({ ...history, seq: 5, op: "update", stateJson: { ...original, title: "Aborted", version: 5 },
      actorId: "editor", recordedAt: NOW });
    throw failure;
  } })).rejects.toBe(failure);
  expect(await repo.findById(key)).toEqual(original);
  expect(await repo.readAutosave(key)).toEqual(snapshot);
  expect(await repo.listRevisions(history)).toEqual([]);
  expect(await repo.transaction({ fn: async () => {
    await repo.save({ ...original, title: "Committed", version: 5 });
    return "saved";
  } })).toBe("saved");
  expect(await repo.findById(key)).toMatchObject({ title: "Committed", version: 5 });
});

it.each(["commit", "rollback"] as const)("a transaction clears evidence computed during its writes on %s", async (completion) => {
  const evidence = createMediaAccessEvidence({});
  const unexpected = () => { throw new Error("transaction should not allocate revisions or hash content"); };
  const Repo = bindInMemoryPostRepo({ nowIso: () => NOW, newId: unexpected, hashJsonText: unexpected, createEvidence: () => evidence });
  const original = postRow({ title: "Original title" });
  const repo = new Repo({}, { initialRows: [original], mediaAccessEvidence: evidence });
  const failure = new Error("roll back after scanning access metadata");
  const pending = repo.transaction({ fn: async () => {
    await repo.save({ ...original, title: "Transaction title", version: 5 });
    // A reader may rebuild evidence after save() invalidates it; settlement must drop that scan too.
    const cache = evidence.getCache({ postRepo: repo });
    cache.set(WORKSPACE, { expiresAt: 0, value: Promise.resolve({ byAsset: new Map(), opaqueGated: new Set() }) });
    expect(cache.has(WORKSPACE)).toBe(true);
    if (completion === "rollback") throw failure;
    return "committed";
  } });
  if (completion === "rollback") await expect(pending).rejects.toBe(failure);
  else await expect(pending).resolves.toBe("committed");
  expect([...evidence.getCache({ postRepo: repo }).entries()]).toEqual([]);
  expect(await repo.findById({ workspaceId: WORKSPACE, id: original.id })).toEqual(
    completion === "rollback" ? original : { ...original, title: "Transaction title", version: 5 },
  );
});
