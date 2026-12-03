import { BackstopRefusal } from "../backstop-refusal.js";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryChangeSetRepo } from "../../../core/commands/repo.memory.js";
import { createFileBlobIndex, PublishContentApplyRowError } from "../../transfer/index.js";
import type { PackedEntity, RawFileInverse, RawFilePort } from "../../transfer/index.js";
import { normalizeMode } from "../file-tree-policy.js";
import { createRawFileContributor } from "../raw-file-contributor.js";
import { contentHash } from "../content-hash.js";
import type { RawFileContributorConfig } from "../raw-file-contributor.js";
import type { PublishContentDeps } from "../type-registry.js";

type Ports = { media?: { repo: unknown; assetBlobRepo: unknown } };
afterEach(() => { vi.restoreAllMocks(); });
const allow: RawFileContributorConfig<Ports> = {
  policy: { checkRawFilePath: () => null, checkRawValues: () => null },
  limits: { files: 2, bytes: 10, scanBytes: 4 },
  copy: { tooManyFiles: "HOST-COPY: too many files", tooManyBytes: "HOST-COPY: too many bytes" },
  normalizeMode,
  blobStorageKey: ({ workspaceId, sha256 }) => `ws/${workspaceId}/blobs/${sha256.slice(0, 2)}/${sha256}`,
  isLibraryOnlyBlob: async () => false,
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** An in-memory site: path -> bytes, behind the file port the engine drives. */
function memoryFiles(initial: Record<string, string>) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)]));
  const inv = (relPath: string): RawFileInverse => {
    const bytes = store.get(relPath);
    return { relPath, sha256: bytes ? sha(bytes) : null, size: bytes?.byteLength ?? 0, mode: 0o644, bytes: bytes ? Buffer.from(bytes).toString("base64") : null } as never;
  };
  const port: RawFilePort = {
    check: async () => null,
    read: async ({ relPath }) => (store.has(relPath) ? { bytes: store.get(relPath)!, mode: 0o644, absPath: `/site/${relPath}` } : null),
    capture: async ({ relPath }) => inv(relPath),
    replace: async ({ relPath, bytes }) => { store.set(relPath, Buffer.from(bytes)); },
    restore: async ({ inverse }) => { const b = (inverse as never as { bytes: string | null }).bytes; if (b === null) store.delete(inverse.relPath); else store.set(inverse.relPath, Buffer.from(b, "base64")); },
  };
  return { port, store };
}

function setup(config: RawFileContributorConfig<Ports>, initial: Record<string, string>, selection: string[], opts: { blobs?: Map<string, Uint8Array> } = {}) {
  const files = memoryFiles(initial);
  const blobs = opts.blobs ?? new Map<string, Uint8Array>();
  const bound = createRawFileContributor<Ports>(config);
  const deps: PublishContentDeps<Ports> = {
    workspaceId: "ws", ports: {}, clock: { nowMs: () => 0 }, idGen: { newId: (() => { let n = 0; return () => `id-${++n}`; })() },
    changeSets: new InMemoryChangeSetRepo(), outbox: { enqueue: async () => {} } as never, authorize: async () => ({ allowed: true, reason: "test" }),
    backstop: { files: files.port, fileBlobIndex: createFileBlobIndex(), inverses: [], fileRollbacks: [], coveredTables: [], coveredRoots: ["themes/"],
      blobs: { exists: async ({ storageKey }: { storageKey: string }) => blobs.has(storageKey), get: async ({ storageKey }: { storageKey: string }) => blobs.get(storageKey) } as never,
      selection: { files: selection } },
  };
  const handler = bound.contributeRawFilePublish().build(deps);
  const pack = async () => { const out: PackedEntity[] = []; for await (const e of handler.pack()) out.push(e); return out; };
  return { files, deps, bound, handler, pack };
}

describe("createRawFileContributor", () => {
  it("packs a selected file with its checksum and requires exactly that blob", async () => {
    const f = setup(allow, { "a.txt": "abc" }, ["a.txt"]);
    const [entity] = await f.pack();
    expect(entity?.requiredBlobs).toEqual([sha(Buffer.from("abc"))]);
    expect(entity?.state).toMatchObject({ path: "a.txt", size: 3, mode: 0o644 });
  });

  it("skips a path with the message the injected path policy returns", async () => {
    const f = setup({ ...allow, policy: { ...allow.policy, checkRawFilePath: ({ relPath }) => (relPath === "x.txt" ? "host path refusal" : null) } }, { "x.txt": "1", "a.txt": "2" }, ["x.txt", "a.txt"]);
    expect((await f.pack()).map((e) => e.id)).toEqual(["a.txt"]);
    expect((await f.handler.listSkipped!())[0]).toMatchObject({ id: "x.txt", reason: "host path refusal" });
  });

  it("refuses a file under a covered root, case-insensitively, before any read", async () => {
    const f = setup(allow, { "Themes/a.css": "x" }, ["Themes/a.css"]);
    expect(await f.pack()).toEqual([]);
    expect((await f.handler.listSkipped!())[0]?.reason).toBe("File 'Themes/a.css' already publishes normally; use Overwrite live in normal publishing.");
  });

  it("throws the injected copy for the file-count limit and for the byte limit", async () => {
    const many = setup(allow, { a: "1", b: "1", c: "1" }, ["a", "b", "c"]);
    await expect(many.pack()).rejects.toThrow("HOST-COPY: too many files");
    const big = setup(allow, { a: "123456", b: "123456" }, ["a", "b"]);
    await expect(big.pack()).rejects.toThrow("HOST-COPY: too many bytes");
  });

  it("scans only files at or under the injected scan limit", async () => {
    const scanned: string[] = [];
    const policy = { ...allow.policy, checkRawValues: ({ values }: { values: Readonly<Record<string, unknown>> }) => { scanned.push(...Object.values(values) as string[]); return null; } };
    const f = setup({ ...allow, policy }, { "s.txt": "abcd", "l.txt": "abcde" }, ["s.txt", "l.txt"]);
    await f.pack();
    expect(scanned).toEqual(["abcd"]);
  });

  it("blocks apply when the host exposes no media stores, so private library bytes are never read", async () => {
    const f = setup({ ...allow, isLibraryOnlyBlob: async () => true }, { "a.txt": "abc" }, ["a.txt"]);
    const [entity] = await f.pack();
    await expect(f.handler.apply({ entity: entity!, principalId: "u", idempotencyKey: "k" } as never)).rejects.toThrow("Library documents cannot be published");
  });

  it("applies verified bytes, then undo restores the file only while it still matches the send", async () => {
    const bytes = Buffer.from("new");
    const blobs = new Map<string, Uint8Array>();
    const f = setup(allow, { "a.txt": "old" }, [], { blobs });
    const sha256 = sha(bytes);
    const { computeBlobStorageKey } = await import("../../../media/blob-key.js");
    blobs.set(computeBlobStorageKey({ workspaceId: "ws", sha256 }), bytes);
    const { contentHash } = await import("../content-hash.js");
    const state = { path: "a.txt", sha256, size: 3, mode: 0o644 };
    const entity: PackedEntity = { entityType: "raw-file", id: "a.txt", schemaVersion: 1, hashVersion: 1, contentHash: contentHash({ entityType: "raw-file", state }), requiredBlobs: [sha256], state };
    const live = await f.handler.inspect({ id: "a.txt" });
    await f.handler.apply({ entity, principalId: "u", idempotencyKey: "k", expectedVersion: live!.version } as never);
    expect(f.files.store.get("a.txt")!.toString()).toBe("new");
    const inverse = f.deps.backstop!.inverses![0] as { before: RawFileInverse; afterHash: string };
    expect(await f.bound.undoRawFile({ deps: f.deps, entity, before: inverse.before, afterHash: inverse.afterHash })).toBeNull();
    expect(f.files.store.get("a.txt")!.toString()).toBe("old");
    f.files.store.set("a.txt", Buffer.from("edited"));
    expect(await f.bound.undoRawFile({ deps: f.deps, entity, before: inverse.before, afterHash: inverse.afterHash })).toBe("File 'a.txt' changed on live after this send; it was left alone.");
  });
});

it("skips a typed file-read refusal but propagates unexpected storage failure", async () => {
  const f = setup(allow, { "keep.txt": "ok" }, ["skip.txt", "keep.txt"]);
  const read = f.files.port.read;
  f.files.port.read = async required => {
    if (required.relPath === "skip.txt") throw new BackstopRefusal({ message: "Only regular files can be sent." });
    return read(required);
  };
  expect((await f.pack()).map(entity => entity.id)).toEqual(["keep.txt"]);
  expect(await f.handler.listSkipped?.()).toEqual([{ entityType: "raw-file", id: "skip.txt", label: "skip.txt", reason: "Only regular files can be sent." }]);
  const fault = new Error("source volume unavailable");
  f.files.port.read = async () => { throw fault; };
  await expect(f.pack()).rejects.toBe(fault);
});

it("does not index a file whose bytes fail the injected scan", async () => {
  const f = setup({ ...allow, policy: { ...allow.policy, checkRawValues: ({ values }) => values["note.txt"] === "deny" ? "This file cannot be sent." : null } },
    { "note.txt": "deny" }, ["note.txt"]);
  expect(await f.pack()).toEqual([]);
  expect(await f.handler.listSkipped?.()).toEqual([{ entityType: "raw-file", id: "note.txt", label: "note.txt", reason: "This file cannot be sent." }]);
  expect(f.deps.backstop?.fileBlobIndex?.get({ sha256: sha(Buffer.from("deny")) })).toBeUndefined();
});

it.each(["typed refusal", "unexpected error"] as const)("handles a library check %s at precheck without reading the blob", async mode => {
  const fault = new Error("media ownership check unavailable");
  const isLibraryOnlyBlob = vi.fn<RawFileContributorConfig<Ports>["isLibraryOnlyBlob"]>(async () => {
    if (mode === "unexpected error") throw fault;
    return true;
  });
  const f = setup({ ...allow, isLibraryOnlyBlob }, { "note.txt": "text" }, ["note.txt"]);
  const [entity] = await f.pack();
  if (mode === "typed refusal") {
    expect(await f.handler.precheck({ entity: entity! })).toBe("Library documents cannot be published");
    await expect(f.handler.apply({ entity: entity!, expectedVersion: undefined, principalId: "u", idempotencyKey: "test" }))
      .rejects.toThrow(new PublishContentApplyRowError({ rowOutcome: "blocked", message: "Library documents cannot be published" }));
  } else {
    await expect(f.handler.precheck({ entity: entity! })).rejects.toBe(fault);
  }
  expect(isLibraryOnlyBlob.mock.calls[0]?.[0]).toMatchObject({ workspaceId: "ws", sha256: sha(Buffer.from("text")) });
});

it("executes registered compensation but refuses to undo a newer edit", async () => {
  const f = setup(allow, { "note.txt": "old" }, ["note.txt"]);
  const source = setup(allow, { "note.txt": "new" }, ["note.txt"]);
  const [entity] = await source.pack();
  const blobs = f.deps.backstop!.blobs!;
  const bytes = Buffer.from("new");
  const storageKey = allow.blobStorageKey({ workspaceId: "ws", sha256: sha(bytes) });
  blobs.exists = async input => input.storageKey === storageKey;
  blobs.get = async input => {
    if (input.storageKey !== storageKey) throw new Error("unexpected blob address");
    return bytes;
  };
  const live = await f.handler.inspect({ id: "note.txt" });
  await f.handler.apply({ entity: entity!, expectedVersion: live!.version, principalId: "u", idempotencyKey: "rollback" });
  const [rollback] = f.deps.backstop!.fileRollbacks!;
  expect(f.files.store.get("note.txt")?.toString()).toBe("new");
  f.files.store.set("note.txt", Buffer.from("edited"));
  await expect(rollback!()).rejects.toThrow("File 'note.txt' changed on live after this send; it was left alone.");
  expect(f.files.store.get("note.txt")?.toString()).toBe("edited");
  f.files.store.set("note.txt", bytes);
  await rollback!();
  expect(f.files.store.get("note.txt")?.toString()).toBe("old");
});

/** A real packed source and a separate destination with addressed staged bytes. */
async function stagedFile({ initial = { "note.txt": "old" } }: { initial?: Record<string, string> }) {
  const source = setup(allow, { "note.txt": "new" }, ["note.txt"]);
  const [entity] = await source.pack();
  if (!entity) throw new Error("source file was not packed");
  const bytes = Buffer.from("new");
  const blobs = new Map<string, Uint8Array>([[allow.blobStorageKey({ workspaceId: "ws", sha256: sha(bytes) }), bytes]]);
  const f = setup(allow, initial, [], { blobs });
  const deps = { ...f.deps, backstop: { ...f.deps.backstop! } };
  const handler = f.bound.contributeRawFilePublish().build(deps);
  return { ...f, deps, handler, entity, blobs };
}

it.each([
  { name: "non-string path", patch: { path: 1 }, reason: "Choose a regular file inside the site folder." },
  { name: "different address", patch: { path: "other.txt" }, reason: "The raw file has an invalid address, size, mode or checksum." },
  { name: "non-string checksum", patch: { sha256: null }, reason: "The raw file has an invalid address, size, mode or checksum." },
  { name: "malformed checksum", patch: { sha256: "a".repeat(63) }, reason: "The raw file has an invalid address, size, mode or checksum." },
  { name: "non-number size", patch: { size: "3" }, reason: "The raw file has an invalid address, size, mode or checksum." },
  { name: "fractional size", patch: { size: 1.5 }, reason: "The raw file has an invalid address, size, mode or checksum." },
  { name: "negative size", patch: { size: -1 }, reason: "The raw file has an invalid address, size, mode or checksum." },
  { name: "oversized file", patch: { size: 11 }, reason: "The raw file has an invalid address, size, mode or checksum." },
  { name: "unapproved mode", patch: { mode: 0o600 }, reason: "The raw file has an invalid address, size, mode or checksum." },
])("refuses $name before accessing staged bytes", async ({ patch, reason }) => {
  const f = await stagedFile({});
  const get = vi.spyOn(f.deps.backstop!.blobs!, "get");
  expect(await f.handler.precheck({ entity: { ...f.entity, state: { ...f.entity.state, ...patch } } })).toBe(reason);
  expect(get).not.toHaveBeenCalled();
  expect(f.files.store.get("note.txt")?.toString()).toBe("old");
});

it.each([
  { requiredBlobs: [] },
  { requiredBlobs: ["wrong"] },
  { requiredBlobs: ["extra", "blob"] },
])("requires exactly the advertised checksum blob $requiredBlobs", async ({ requiredBlobs }) => {
  const f = await stagedFile({});
  expect(await f.handler.precheck({ entity: { ...f.entity, requiredBlobs } }))
    .toBe("The raw file has an invalid address, size, mode or checksum.");
});

it.each(["no blob port", "missing blob", "wrong length", "wrong checksum"] as const)("refuses %s without replacing the destination", async scenario => {
  const f = await stagedFile({});
  if (scenario === "no blob port") delete f.deps.backstop!.blobs;
  else if (scenario === "missing blob") f.blobs.clear();
  else for (const key of f.blobs.keys()) f.blobs.set(key, Buffer.from(scenario === "wrong length" ? "longer" : "bad"));
  await expect(f.handler.apply({ entity: f.entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "bad-bytes" }))
    .rejects.toThrow(new PublishContentApplyRowError({ rowOutcome: "blocked", message: "The file's verified bytes are missing on live; send it again." }));
  expect(f.files.store.get("note.txt")?.toString()).toBe("old");
  expect(f.deps.backstop!.inverses).toEqual([]);
});

it("checks content hash after verifying staged bytes and preserves an executable file mode", async () => {
  const f = await stagedFile({ initial: {} });
  expect(await f.handler.precheck({ entity: { ...f.entity, contentHash: "changed" } }))
    .toBe("The raw file does not match its checked content hash.");
  const state = { ...f.entity.state, mode: 0o755 };
  const entity = { ...f.entity, state, contentHash: contentHash({ entityType: "raw-file", state }) };
  const replace = vi.spyOn(f.files.port, "replace");
  await f.handler.apply({ entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "executable" });
  expect(replace).toHaveBeenCalledExactlyOnceWith({ relPath: "note.txt", bytes: Buffer.from("new"), mode: 0o755 });
  expect(f.files.store.get("note.txt")?.toString()).toBe("new");
});

it.each(["missing file port", "missing index", "missing selection"] as const)("packs nothing for %s", async missing => {
  const f = setup(allow, { "note.txt": "old" }, ["note.txt"]);
  const backstop = { ...f.deps.backstop! };
  if (missing === "missing file port") delete backstop.files;
  else if (missing === "missing index") delete backstop.fileBlobIndex;
  else delete backstop.selection;
  const handler = f.bound.contributeRawFilePublish().build({ ...f.deps, backstop });
  const packed: PackedEntity[] = [];
  for await (const entity of handler.pack()) packed.push(entity);
  expect(packed).toEqual([]);
  expect(await handler.listSkipped!()).toEqual([]);
  expect(f.files.store.get("note.txt")?.toString()).toBe("old");
});

it("reports a missing selected file and clears old skipped rows on the next pack", async () => {
  const f = setup(allow, {}, ["note.txt"]);
  expect(await f.pack()).toEqual([]);
  expect(await f.handler.listSkipped!()).toEqual([{ entityType: "raw-file", id: "note.txt", label: "note.txt", reason: "The selected file no longer exists." }]);
  f.files.store.set("note.txt", Buffer.from("now"));
  expect((await f.pack()).map(entity => entity.id)).toEqual(["note.txt"]);
  expect(await f.handler.listSkipped!()).toEqual([]);
});

it("refuses an unwired file handler and a host-denied path during inspect and precheck", async () => {
  const f = await stagedFile({});
  const { backstop: _backstop, ...deps } = f.deps;
  const unwired = f.bound.contributeRawFilePublish().build(deps);
  expect(await unwired.inspect({ id: "note.txt" })).toBeNull();
  expect(await unwired.precheck({ entity: f.entity })).toBe("Send by hand is not available on this destination.");
  expect(await f.handler.inspect({ id: "Themes" })).toBeNull();
  expect(await f.handler.inspect({ id: "missing.txt" })).toBeNull();
  f.files.port.check = async ({ relPath }) => relPath === "note.txt" ? "File is locked by host policy." : null;
  expect(await f.handler.precheck({ entity: f.entity })).toBe("File is locked by host policy.");
});

it.each(["changeSets", "outbox", "authorize"] as const)("refuses a missing raw-file gateway %s before writing", async missing => {
  const f = await stagedFile({ initial: {} });
  delete f.deps[missing];
  await expect(f.handler.apply({ entity: f.entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "unwired" }))
    .rejects.toThrow("The raw file command gateway is not wired.");
  expect([...f.files.store]).toEqual([]);
});

it.each(["captured version", "current version"] as const)("preserves live edits when the %s changes", async scenario => {
  const f = await stagedFile({});
  const live = await f.handler.inspect({ id: "note.txt" });
  if (scenario === "captured version") f.files.store.set("note.txt", Buffer.from("edit"));
  else {
    const capture = f.files.port.capture;
    f.files.port.capture = async required => { const inverse = await capture(required); f.files.store.set("note.txt", Buffer.from("edit")); return inverse; };
  }
  await expect(f.handler.apply({ entity: f.entity, expectedVersion: live!.version, principalId: "u", idempotencyKey: "stale" }))
    .rejects.toThrow(new PublishContentApplyRowError({ rowOutcome: "conflict", message: "This file changed on live after it was checked." }));
  expect(f.files.store.get("note.txt")?.toString()).toBe("edit");
  expect(f.deps.backstop!.inverses).toEqual([]);
});

it.each(["missing", "replaced"] as const)("re-verifies a blob that is %s between precheck and apply", async scenario => {
  const f = await stagedFile({ initial: {} });
  const authorize = f.deps.authorize!;
  f.deps.authorize = async required => {
    if (scenario === "missing") f.blobs.clear();
    else for (const key of f.blobs.keys()) f.blobs.set(key, Buffer.from("bad"));
    return authorize(required);
  };
  await expect(f.handler.apply({ entity: f.entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "blob-race" }))
    .rejects.toThrow("The raw file bytes changed before apply.");
  expect([...f.files.store]).toEqual([]);
  expect(f.deps.backstop!.inverses).toEqual([]);
});

it.each(["existing", "created"] as const)("rolls back an %s file when its change-set cannot be saved", async scenario => {
  const f = await stagedFile({ initial: scenario === "existing" ? { "note.txt": "old" } : {} });
  const expectedVersion = (await f.handler.inspect({ id: "note.txt" }))?.version;
  const fault = new Error("audit storage full");
  const insert = vi.spyOn(f.deps.changeSets!, "insert").mockImplementation(async () => {
    expect(f.files.store.get("note.txt")?.toString()).toBe("new");
    throw fault;
  });
  try {
    await expect(f.handler.apply({ entity: f.entity, expectedVersion, principalId: "u", idempotencyKey: "audit-failure" })).rejects.toBe(fault);
    expect(f.files.store.get("note.txt")?.toString()).toBe(scenario === "existing" ? "old" : undefined);
    expect(f.deps.backstop!.inverses).toEqual([]);
    expect(f.deps.backstop!.fileRollbacks).toEqual([]);
  } finally { insert.mockRestore(); }
});

it.each(["missing port", "different address", "host refusal", "covered root", "missing current file"] as const)("leaves files alone on undo with %s", async scenario => {
  const f = await stagedFile({});
  const before = await f.files.port.capture({ relPath: "note.txt" });
  let entity = f.entity;
  let reason: string;
  if (scenario === "missing port") { delete f.deps.backstop!.files; reason = "Send by hand is not available on this destination."; }
  else if (scenario === "different address") { entity = { ...entity, id: "other.txt" }; reason = "The saved undo file does not match this item."; }
  else if (scenario === "host refusal") { f.files.port.check = async () => "Host refuses undo."; reason = "Host refuses undo."; }
  else if (scenario === "covered root") { f.deps.backstop!.coveredRoots = ["NOTE.TXT/"]; reason = "File 'note.txt' already publishes normally; it was left alone."; }
  else { f.files.store.clear(); reason = "File 'note.txt' changed on live after this send; it was left alone."; }
  expect(await f.bound.undoRawFile({ deps: f.deps, entity, before, afterHash: entity.contentHash })).toBe(reason);
  expect(f.files.store.get("note.txt")?.toString()).toBe(scenario === "missing current file" ? undefined : "old");
});

it("applies files when optional undo collectors are absent", async () => {
  const f = await stagedFile({ initial: {} });
  delete f.deps.backstop.inverses;
  delete f.deps.backstop.fileRollbacks;
  await f.handler.apply({ entity: f.entity, expectedVersion: undefined, principalId: "u", idempotencyKey: "no-collectors" });
  expect(f.files.store.get("note.txt")?.toString()).toBe("new");
  expect(await f.handler.precheck({ entity: f.entity })).toBeNull();
});

it("honors the injected path policy before consulting the file port during undo", async () => {
  const f = await stagedFile({});
  const before = await f.files.port.capture({ relPath: "note.txt" });
  const check = vi.spyOn(f.files.port, "check");
  const bound = createRawFileContributor({ ...allow, policy: { ...allow.policy, checkRawFilePath: () => "Undo path is restricted." } });
  expect(await bound.undoRawFile({ deps: f.deps, entity: f.entity, before, afterHash: f.entity.contentHash })).toBe("Undo path is restricted.");
  expect(check).not.toHaveBeenCalled();
  expect(f.files.store.get("note.txt")?.toString()).toBe("old");
});
