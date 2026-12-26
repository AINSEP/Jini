import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createFileTrashRepo, listMarkerFiles, type TrashDocumentSource } from "../adapters/file-registry.node.js";
import { withFileLock, writeJsonFileAtomicAsync } from "@jini-ai/platform/fs";
import type { TrashItem } from "../ports.js";
import { computePurgeAfter, TRASH_KEEP_FOREVER } from "../write-service.js";

type Stored = { id: string; title: string };
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "file-trash-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const toRow = ({ id, title }: Stored): TrashItem => ({
  id, workspaceId: "w", entityType: "doc", entityId: id, trashedAt: "2026-09-01T00:00:00.000Z",
  purgeAfter: TRASH_KEEP_FOREVER, actorPrincipalId: "owner", actorPluginId: null,
  displayTitle: title, displaySubtitle: null, entityVersion: null, priorMarker: null,
});
const source = (): TrashDocumentSource => ({
  files: () => listMarkerFiles({ holdingRoot: root, marker: "marker.json" }),
  read: ({ value }) => [toRow(value as Stored)],
  remove: () => null,
});
const park = (name: string, content: string) => {
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, "marker.json"), content);
};

test("reads existing files in place, never expires them, and removes only the named record", async () => {
  park("a", JSON.stringify({ id: "a", title: "A" }));
  park("b", "not json");
  const unreadable: string[] = [];
  const repo = createFileTrashRepo({ sources: [source()], lockPath: join(root, ".lock"), io: { withFileLock, writeJsonFileAtomicAsync } },
    { onUnreadable: ({ filePath }) => unreadable.push(filePath) });
  expect((await repo.list({ workspaceId: "w", now: "2999-01-01T00:00:00.000Z", limit: 10 })).items).toEqual([toRow({ id: "a", title: "A" })]);
  expect(await repo.claimDue({ now: "2999-01-01T00:00:00.000Z", leaseOwner: "s", leaseUntil: "2999-01-02T00:00:00.000Z", limit: 10 })).toEqual([]);
  await repo.insert({ row: { ...toRow({ id: "other", title: "A" }), entityId: "a" } });
  await expect(repo.insert({ row: toRow({ id: "c", title: "C" }) })).rejects.toThrow("no file source");
  await repo.deleteById({ workspaceId: "w", id: "a" });
  expect(existsSync(join(root, "a", "marker.json"))).toBe(false);
  expect(readFileSync(join(root, "b", "marker.json"), "utf8")).toBe("not json");
  expect(unreadable).toContain(join(root, "b", "marker.json"));
});

test("keeps rows with no expiry and still sweeps rows with an explicit deadline", async () => {
  const deadline = "2026-10-01T00:00:00.000Z";
  park("a", JSON.stringify({ id: "a", title: "A" }));
  park("b", JSON.stringify({ id: "b", title: "B", purgeAfter: deadline }));
  const repo = createFileTrashRepo({
    sources: [{
      ...source(),
      read: ({ value }) => {
        const stored = value as Stored & { purgeAfter?: string };
        const { purgeAfter: _defaultExpiry, ...row } = toRow(stored);
        return [{ ...row, ...(stored.purgeAfter === undefined ? {} : { purgeAfter: stored.purgeAfter }) }];
      },
    }],
    lockPath: join(root, ".lock"),
    io: { withFileLock, writeJsonFileAtomicAsync },
  });
  expect((await repo.list({ workspaceId: "w", now: deadline, limit: 10 })).items).toEqual([toRow({ id: "a", title: "A" })]);
  expect(await repo.claimDue({ now: deadline, leaseOwner: "s", leaseUntil: "2026-10-02T00:00:00.000Z", limit: 10 }))
    .toMatchObject([{ id: "b" }]);
});

test("forever retention stamps a time no sweep reaches", () => {
  expect(computePurgeAfter({ at: "2026-09-01T00:00:00.000Z" }, { retentionDays: "forever" })).toBe(TRASH_KEEP_FOREVER);
});

test("overlapping sweeps claim an expired row only once per repository", async () => {
  const now = "2026-10-01T00:00:00.000Z";
  park("a", JSON.stringify({ id: "a", title: "A" }));
  const repo = createFileTrashRepo({
    sources: [{ ...source(), read: ({ value }) => [{ ...toRow(value as Stored), purgeAfter: now }] }],
    lockPath: join(root, ".lock"),
    io: { withFileLock, writeJsonFileAtomicAsync },
  });
  const claim = (leaseOwner: string) => repo.claimDue({ now, leaseOwner, leaseUntil: "2026-10-02T00:00:00.000Z", limit: 1 });
  const results = await Promise.all([claim("first"), claim("second")]);
  expect(results.flat()).toMatchObject([{ id: "a" }]);
});
