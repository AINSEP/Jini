import { BackstopRefusal } from "../backstop-refusal.js";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { InMemoryChangeSetRepo } from "../../../core/commands/repo.memory.js";
import { createFileBlobIndex, PublishContentApplyRowError } from "../../transfer/index.js";
import type { PackedEntity, RawFileInverse, RawFilePort } from "../../transfer/index.js";
import { normalizeMode } from "../file-tree-policy.js";
import { createRawFileContributor } from "../raw-file-contributor.js";
import type { RawFileContributorConfig } from "../raw-file-contributor.js";
import type { PublishContentDeps } from "../type-registry.js";

type Ports = { media?: { repo: unknown; assetBlobRepo: unknown } };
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

it.each([
  { name: 'missing path', state: { path: null } },
  { name: 'different address', state: { path: 'other.txt' } },
  { name: 'non-string checksum', state: { sha256: 12 } },
  { name: 'malformed checksum', state: { sha256: 'wrong' } },
  { name: 'non-number size', state: { size: '3' } },
  { name: 'fractional size', state: { size: 1.5 } },
  { name: 'negative size', state: { size: -1 } },
  { name: 'oversized file', state: { size: 11 } },
  { name: 'unsafe mode', state: { mode: 0o777 } },
])('rejects raw-file metadata with $name before reading any blob', async ({ name, state }) => {
  const f = setup(allow, { 'a.txt': 'abc' }, ['a.txt']);
  const [entity] = await f.pack();
  const exists = vi.fn(f.deps.backstop!.blobs!.exists);
  f.deps.backstop!.blobs!.exists = exists;
  expect(await f.handler.precheck({ entity: { ...entity!, state: { ...entity!.state, ...state } } })).toBe(
    name === 'missing path' ? 'Choose a regular file inside the site folder.' : 'The raw file has an invalid address, size, mode or checksum.');
  expect(exists).not.toHaveBeenCalled();
});

it.each([{ requiredBlobs: [] }, { requiredBlobs: ['another-checksum'] }, { requiredBlobs: ['one', 'two'] }])('rejects a required-blob list that does not identify exactly the file bytes (%j)', async ({ requiredBlobs }) => {
  const f = setup(allow, { 'a.txt': 'abc' }, ['a.txt']);
  const [entity] = await f.pack();
  expect(await f.handler.precheck({ entity: { ...entity!, requiredBlobs } }))
    .toBe('The raw file has an invalid address, size, mode or checksum.');
});

it.each(['absent', 'wrong length', 'wrong checksum'] as const)('blocks a raw file whose staged bytes are %s', async mode => {
  const source = setup(allow, { 'a.txt': 'abc' }, ['a.txt']);
  const [entity] = await source.pack();
  const blobs = new Map<string, Uint8Array>();
  if (mode !== 'absent') blobs.set(allow.blobStorageKey({ workspaceId: 'ws', sha256: entity!.state.sha256 as string }), Buffer.from(mode === 'wrong length' ? 'ab' : 'xyz'));
  const f = setup(allow, { 'a.txt': 'old' }, [], { blobs });
  expect(await f.handler.precheck({ entity: entity! })).toBe("The file's verified bytes are missing on live; send it again.");
  expect(f.files.store.get('a.txt')?.toString()).toBe('old');
});

it('refuses a raw file with a forged checked hash even when its bytes are present', async () => {
  const bytes = Buffer.from('abc');
  const blobs = new Map([[allow.blobStorageKey({ workspaceId: 'ws', sha256: sha(bytes) }), bytes]]);
  const f = setup(allow, { 'a.txt': 'abc' }, ['a.txt'], { blobs });
  const [entity] = await f.pack();
  expect(await f.handler.precheck({ entity: { ...entity!, contentHash: 'forged' } }))
    .toBe('The raw file does not match its checked content hash.');
});

it('reports a deleted selection and clears old skipped rows on a second pack', async () => {
  const f = setup(allow, {}, ['gone.txt']);
  expect(await f.pack()).toEqual([]);
  expect(await f.handler.listSkipped!()).toEqual([{ entityType: 'raw-file', id: 'gone.txt', label: 'gone.txt', reason: 'The selected file no longer exists.' }]);
  f.files.store.set('gone.txt', Buffer.from('back'));
  expect((await f.pack()).map(entity => entity.id)).toEqual(['gone.txt']);
  expect(await f.handler.listSkipped!()).toEqual([]);
});

it('fails closed without a file port or blob store and packs nothing without an index', async () => {
  const f = setup(allow, { 'a.txt': 'abc' }, ['a.txt']);
  const [entity] = await f.pack();
  const { backstop: omittedBackstop, ...unwired } = f.deps;
  const unavailable = f.bound.contributeRawFilePublish().build(unwired);
  expect(await unavailable.precheck({ entity: entity! })).toBe('Send by hand is not available on this destination.');
  expect(await unavailable.inspect({ id: 'a.txt' })).toBeNull();
  const packed: PackedEntity[] = [];
  for await (const item of unavailable.pack()) packed.push(item);
  expect(packed).toEqual([]);
  const { blobs: omittedBlobs, fileBlobIndex: omittedIndex, ...backstop } = omittedBackstop!;
  const noBlobs = f.bound.contributeRawFilePublish().build({ ...f.deps, backstop: { ...backstop, fileBlobIndex: omittedIndex! } });
  expect(await noBlobs.precheck({ entity: entity! })).toBe("The file's verified bytes are missing on live; send it again.");
  const noIndex = f.bound.contributeRawFilePublish().build({ ...f.deps, backstop: { ...backstop, blobs: omittedBlobs! } });
  const unindexed: PackedEntity[] = [];
  for await (const item of noIndex.pack()) unindexed.push(item);
  expect(unindexed).toEqual([]);
});

it('refuses undo for a different path, a covered root, or an absent file port', async () => {
  const f = setup(allow, { 'a.txt': 'abc' }, ['a.txt']);
  const [entity] = await f.pack();
  const before = await f.files.port.capture({ relPath: 'other.txt' });
  const input = { deps: f.deps, entity: entity!, before, afterHash: entity!.contentHash };
  expect(await f.bound.undoRawFile(input)).toBe('The saved undo file does not match this item.');
  const { backstop: omittedBackstop, ...unwired } = f.deps;
  expect(await f.bound.undoRawFile({ ...input, deps: unwired })).toBe('Send by hand is not available on this destination.');
  expect(await f.bound.undoRawFile({ ...input, before: { ...before, relPath: 'a.txt' },
    deps: { ...f.deps, backstop: { ...omittedBackstop!, coveredRoots: ['A.TXT/'] } } }))
    .toBe("File 'a.txt' already publishes normally; it was left alone.");
  expect(f.files.store.get('a.txt')?.toString()).toBe('abc');
});

it.each([false, true])('restores the captured raw file when change-set recording fails (existing=%s)', async existing => {
  const bytes = Buffer.from('new');
  const source = setup(allow, { 'a.txt': 'new' }, ['a.txt']);
  const [entity] = await source.pack();
  const blobs = new Map([[allow.blobStorageKey({ workspaceId: 'ws', sha256: sha(bytes) }), bytes]]);
  const f = setup(allow, existing ? { 'a.txt': 'old' } : {}, [], { blobs });
  const expectedVersion = (await f.handler.inspect({ id: 'a.txt' }))?.version;
  const fault = new Error('audit store failed');
  f.deps.changeSets!.insert = async () => { throw fault; };
  await expect(f.handler.apply({ entity: entity!, expectedVersion, principalId: 'u', idempotencyKey: 'audit-failure' })).rejects.toBe(fault);
  expect(f.files.store.get('a.txt')?.toString()).toBe(existing ? 'old' : undefined);
  expect(f.deps.backstop!.inverses).toEqual([]);
});

it.each(['checked version', 'changed during capture'] as const)('refuses a raw-file write with a stale %s', async mode => {
  const bytes = Buffer.from('new');
  const blobs = new Map([[allow.blobStorageKey({ workspaceId: 'ws', sha256: sha(bytes) }), bytes]]);
  const source = setup(allow, { 'a.txt': 'new' }, ['a.txt']);
  const [entity] = await source.pack();
  const f = setup(allow, { 'a.txt': 'old' }, [], { blobs });
  const live = await f.handler.inspect({ id: 'a.txt' });
  const capture = f.files.port.capture;
  if (mode === 'changed during capture') f.files.port.capture = async required => {
    const prior = await capture(required);
    f.files.store.set('a.txt', Buffer.from('concurrent edit'));
    return prior;
  };
  await expect(f.handler.apply({ entity: entity!, expectedVersion: mode === 'checked version' ? live!.version + 1 : live!.version,
    principalId: 'u', idempotencyKey: 'stale-file' })).rejects.toThrow('This file changed on live after it was checked.');
  expect(f.files.store.get('a.txt')?.toString()).toBe(mode === 'checked version' ? 'old' : 'concurrent edit');
  expect(f.deps.backstop!.inverses).toEqual([]);
});

it.each(['missing', 'changed'] as const)('reverifies a blob that becomes %s between precheck and the write', async mode => {
  const f = setup(allow, { 'a.txt': 'new' }, ['a.txt']);
  const [entity] = await f.pack();
  f.files.store.set('a.txt', Buffer.from('old'));
  const expectedVersion = (await f.handler.inspect({ id: 'a.txt' }))!.version;
  let probes = 0;
  let reads = 0;
  f.deps.backstop!.blobs!.exists = async () => ++probes === 1 || mode !== 'missing';
  f.deps.backstop!.blobs!.get = async () => Buffer.from(++reads === 1 ? 'new' : 'bad');
  await expect(f.handler.apply({ entity: entity!, expectedVersion, principalId: 'u', idempotencyKey: 'blob-race' }))
    .rejects.toThrow('The raw file bytes changed before apply.');
  expect(f.files.store.get('a.txt')?.toString()).toBe('old');
  expect(await f.deps.changeSets!.listByWorkspace({ workspaceId: 'ws' })).toEqual([]);
});

it('preserves filesystem policy refusals for precheck and undo without touching file bytes', async () => {
  const f = setup(allow, { 'a.txt': 'new' }, ['a.txt']);
  const [entity] = await f.pack();
  const before = await f.files.port.capture({ relPath: 'a.txt' });
  f.files.port.check = async () => 'The path is locked.';
  expect(await f.handler.precheck({ entity: entity! })).toBe('The path is locked.');
  expect(await f.bound.undoRawFile({ deps: f.deps, entity: entity!, before, afterHash: entity!.contentHash })).toBe('The path is locked.');
  expect(f.files.store.get('a.txt')?.toString()).toBe('new');
});

it.each([undefined, {}])('does not implicitly select files when hand-send selection is %j', async selection => {
  const f = setup(allow, { 'a.txt': 'abc' }, ['a.txt']);
  const { selection: _selection, ...backstop } = f.deps.backstop!;
  const handler = f.bound.contributeRawFilePublish().build({ ...f.deps, backstop: {
    ...backstop, ...(selection === undefined ? {} : { selection }),
  } });
  const read = vi.spyOn(f.files.port, 'read');
  try {
    const packed: PackedEntity[] = [];
    for await (const entity of handler.pack()) packed.push(entity);
    expect(packed).toEqual([]);
    expect(await handler.listSkipped!()).toEqual([]);
    expect(read.mock.calls).toEqual([]);
    expect(backstop.fileBlobIndex!.get({ sha256: sha(Buffer.from('abc')) })).toBeUndefined();
  } finally { read.mockRestore(); }
});

it.each(['changeSets', 'outbox', 'authorize'] as const)('refuses a verified file when the command gateway lacks %s', async missing => {
  const bytes = Buffer.from('new');
  const source = setup(allow, { 'a.txt': 'new' }, ['a.txt']);
  const [entity] = await source.pack();
  const blobs = new Map([[allow.blobStorageKey({ workspaceId: 'ws', sha256: sha(bytes) }), bytes]]);
  const f = setup(allow, { 'a.txt': 'old' }, [], { blobs });
  const { changeSets, outbox, authorize, ...base } = f.deps;
  const handler = f.bound.contributeRawFilePublish().build({ ...base,
    ...(missing === 'changeSets' ? {} : { changeSets: changeSets! }),
    ...(missing === 'outbox' ? {} : { outbox: outbox! }),
    ...(missing === 'authorize' ? {} : { authorize: authorize! }),
  });
  const expectedVersion = (await handler.inspect({ id: 'a.txt' }))!.version;
  await expect(handler.apply({ entity: entity!, expectedVersion, principalId: 'u', idempotencyKey: 'unwired' }))
    .rejects.toThrow('The raw file command gateway is not wired.');
  expect(f.files.store.get('a.txt')?.toString()).toBe('old');
  expect(await changeSets!.listByWorkspace({ workspaceId: 'ws' })).toEqual([]);
  expect(f.deps.backstop!.inverses).toEqual([]);
});
