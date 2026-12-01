import { describe, it, expect, vi } from "vitest";
import { SiteShareRefusal } from "../share-refusal.js";
import type { ArchiveManifest } from "../archive-manifest.js";
import { buildManifestInventory, checkArchiveMatchesInventory, parseShareManifest, readListedFiles, refuseArchive, scanArchiveMetadata, sha256Hex, ignoredArchivePath, type ImportInventoryHost } from "../import-verifier-inventory.js";

type Entry = { kind: "file" | "directory" | "symlink"; entryPath: string; declaredSize?: number; body?: Buffer };

function reader(entries: readonly Entry[]) {
  return { entries: async function* () { for (const e of entries) yield { kind: e.kind, entryPath: e.entryPath, declaredSize: e.declaredSize ?? e.body?.length, openReadStream: async function* () { if (e.body) yield new Uint8Array(e.body); } }; } } as never;
}

function host(over: Partial<ImportInventoryHost> = {}): ImportInventoryHost {
  const refuse = (message: string) => { throw new SiteShareRefusal({ code: "UNSAFE_PATH", message }); };
  return {
    limits: { maxFiles: 5, maxManifestBytes: 64, maxExpandedBytes: 100 },
    inventoryRoots: /^(?:media|themes|plugins)\/.+/,
    settingsFiles: ["settings.json"],
    changedArchiveMessage: "Changed since export.",
    checkShareLimits: () => {},
    validateSharePath: ({ path }) => { if (path.includes("..")) refuse("bad path"); },
    excludedSharePath: ({ path }) => path.startsWith("private/"),
    requireShareSecretFree: () => true,
    claimSharePath: ({ path, aliases, files }) => { const key = path.toLowerCase(); if (aliases.has(key)) refuse("collision"); aliases.set(key, path); files.add(key); },
    parseArchiveManifest: ({ bytes }) => JSON.parse(bytes.toString()),
    archiveCodeUnit: ({ path }) => /^plugins\/[^/]+\//.exec(path)?.[0].slice(0, -1),
    archiveSecretScanPath: ({ path }) => `scan/${path}`,
    ...over,
  };
}

const manifest = Buffer.from("{}");
const file = (entryPath: string, text = "x"): Entry => ({ kind: "file", entryPath, body: Buffer.from(text) });

describe("scanArchiveMetadata", () => {
  it("returns the manifest and no wrapper for a root manifest", async () => {
    const scan = await scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([file("manifest.json", "{}"), file("media/a.png")]), host: host() });
    expect(scan.wrapper).toBe("");
    expect(scan.manifestBytes.toString()).toBe("{}");
    expect([...scan.fileAliases].sort()).toEqual(["manifest.json", "media/a.png"]);
  });
  it("detects one wrapper folder holding every entry (mutation: wrapper-always-empty)", async () => {
    const scan = await scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([{ kind: "directory", entryPath: "bundle/" }, file("bundle/manifest.json", "{}"), file("bundle/media/a.png")]), host: host() });
    expect(scan.wrapper).toBe("bundle/");
    expect([...scan.fileAliases]).toContain("media/a.png");
  });
  it("refuses a second top-level folder as no wrapper, so the root manifest is required", async () => {
    await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([file("a/manifest.json", "{}"), file("b/x")]), host: host() })).rejects.toThrow(/manifest\.json at root/);
  });
  it("enforces the injected entry cap (mutation: drop-entry-cap)", async () => {
    const many = Array.from({ length: 6 }, (_, i) => file(`media/${i}.png`));
    await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([file("manifest.json", "{}"), ...many]), host: host() })).rejects.toThrow(/entry cap/);
  });
  it("bounds the manifest read by the injected size (mutation: drop-manifest-bound)", async () => {
    const big = file("manifest.json", "x".repeat(65));
    await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([big]), host: host() })).rejects.toThrow(/ZIP bomb/);
  });
  it("refuses links and special entries", async () => {
    await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([file("manifest.json", "{}"), { kind: "symlink", entryPath: "media/l" }]), host: host() })).rejects.toThrow(/links and special/);
  });
  it("claims every path through the host policy (mutation: skip-claim)", async () => {
    const claim = vi.fn(host().claimSharePath);
    await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([file("manifest.json", "{}"), file("media/A.png"), file("media/a.png")]), host: host({ claimSharePath: claim }) })).rejects.toThrow(/collision/);
    expect(claim).toHaveBeenCalled();
  });
  it("refuses a declared size that is not a safe integer and passes sizes to the injected limit check", async () => {
    const check = vi.fn();
    await scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([file("manifest.json", "{}"), file("media/a.png", "abc")]), host: host({ checkShareLimits: check }) });
    expect(check).toHaveBeenLastCalledWith({ files: [{ path: "manifest.json", bytes: 2 }, { path: "media/a.png", bytes: 3 }] });
    await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([file("manifest.json", "{}"), { kind: "file", entryPath: "media/b", body: Buffer.alloc(0), declaredSize: -1 }]), host: host() })).rejects.toThrow(/invalid declared size/);
  });
  it("ignores Finder metadata in both passes", () => {
    expect(ignoredArchivePath({ path: "__MACOSX/x" })).toBe(true);
    expect(ignoredArchivePath({ path: "media/.DS_Store" })).toBe(true);
    expect(ignoredArchivePath({ path: "media/a.png" })).toBe(false);
  });
});

describe("manifest inventory", () => {
  const record = (path: string) => ({ path, bytes: 1, sha256: "a".repeat(64) });
  it("keys valid records, the database and settings files", () => {
    const inv = buildManifestInventory({ files: [record("media/a.png"), record("content.db"), record("settings.json")], host: host() });
    expect([...inv.keys()]).toEqual(["media/a.png", "content.db", "settings.json"]);
  });
  it("refuses a file outside the injected roots (mutation: skip-roots-check)", () => {
    expect(() => buildManifestInventory({ files: [record("other/a.png")], host: host() })).toThrow(/Unrecognized or private/);
  });
  it("refuses a path the host marks private after scan-path mapping (mutation: skip-private-check)", () => {
    const h = host({ archiveSecretScanPath: ({ path }) => `private/${path}` });
    expect(() => buildManifestInventory({ files: [record("media/a.png")], host: h })).toThrow(/Unrecognized or private/);
  });
  it("refuses duplicates and the manifest itself", () => {
    expect(() => buildManifestInventory({ files: [record("media/a.png"), record("media/a.png")], host: host() })).toThrow(/Duplicate manifest file/);
    expect(() => buildManifestInventory({ files: [record("manifest.json")], host: host() })).toThrow(/Duplicate manifest file/);
  });
  it("delegates manifest parsing to the host codec", () => {
    expect(parseShareManifest({ manifestBytes: Buffer.from('{"a":1}'), schema: { index: 1, tag: "t" }, host: host() })).toEqual({ a: 1 });
  });
  it("requires the database and a file under every directory", () => {
    const inventory = new Map([["content.db", record("content.db")]]);
    expect(() => checkArchiveMatchesInventory({ inventory, fileAliases: new Set(["manifest.json", "content.db"]), directories: new Set() })).not.toThrow();
    expect(() => checkArchiveMatchesInventory({ inventory: new Map(), fileAliases: new Set(["manifest.json"]), directories: new Set() })).toThrow(/differs from the manifest/);
    expect(() => checkArchiveMatchesInventory({ inventory, fileAliases: new Set(["manifest.json", "content.db"]), directories: new Set(["empty"]) })).toThrow(/Unlisted ZIP directory/);
  });
});

describe("readListedFiles", () => {
  const rec = (path: string, text: string) => ({ path, bytes: Buffer.byteLength(text), sha256: sha256Hex({ bytes: Buffer.from(text) }) });
  const run = (entries: Entry[], inventory: Map<string, ReturnType<typeof rec>>, h = host(), extra: { modified?: Set<string> } = {}) =>
    readListedFiles({ archive: Buffer.alloc(0), reader: reader(entries), inventory, manifestBytes: manifest, host: h, ...extra });
  it("returns verified files and scans non-structured ones under the mapped path", async () => {
    const scan = vi.fn((_required: { path: string; bytes: Uint8Array }) => true as const);
    const inv = new Map([["media/a.png", rec("media/a.png", "abc")], ["content.db", rec("content.db", "db")]]);
    const files = await run([file("manifest.json", "{}"), file("media/a.png", "abc"), file("content.db", "db")], inv, host({ requireShareSecretFree: scan }));
    expect([...files.keys()]).toEqual(["media/a.png", "content.db"]);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan.mock.calls[0]![0]).toMatchObject({ path: "scan/media/a.png" });
  });
  it("refuses changed bytes with the host sentence (mutation: drop-hash-check)", async () => {
    const inv = new Map([["media/a.png", { ...rec("media/a.png", "abc"), sha256: "0".repeat(64) }]]);
    await expect(run([file("media/a.png", "abc")], inv)).rejects.toThrow("Changed since export.");
  });
  it("switches a code unit off instead of refusing when its bytes changed (mutation: ignore-code-unit)", async () => {
    const modified = new Set<string>();
    const inv = new Map([["plugins/p1/a.js", { ...rec("plugins/p1/a.js", "abc"), sha256: "0".repeat(64) }]]);
    await run([file("plugins/p1/a.js", "abc")], inv, host(), { modified });
    expect([...modified]).toEqual(["plugins/p1"]);
  });
  it("refuses unlisted files and a size mismatch", async () => {
    await expect(run([file("media/a.png")], new Map())).rejects.toThrow(/Unlisted ZIP file/);
    await expect(run([file("media/a.png", "abcd")], new Map([["media/a.png", rec("media/a.png", "abc")]]))).rejects.toThrow(/size mismatch/);
  });
  it("counts expanded bytes against the injected budget (mutation: drop-expanded-budget)", async () => {
    const text = "x".repeat(99);
    await expect(run([file("media/a.png", text)], new Map([["media/a.png", rec("media/a.png", text)]]))).rejects.toThrow(/ZIP bomb/);
  });
});

describe("pure helpers", () => {
  it("refuseArchive throws INVALID_ARCHIVE and sha256Hex hashes", () => {
    expect(() => refuseArchive({ message: "no" })).toThrow(SiteShareRefusal);
    expect(sha256Hex({ bytes: Buffer.from("abc") })).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

it("claims explicit archive directories as directories without counting them as files", async () => {
  const claims: Array<{ path: string; directory: boolean }> = [];
  const h = host({ claimSharePath: ({ path, directory, aliases, files }) => {
    claims.push({ path, directory });
    aliases.set(path.toLowerCase(), path);
    if (!directory) files.add(path.toLowerCase());
  } });
  const entries = [file("manifest.json", "{}"), { kind: "directory", entryPath: "media/" } as const, file("media/a.png")];
  const scanned = await scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader(entries), host: h });
  expect(claims).toEqual([
    { path: "manifest.json", directory: false }, { path: "media", directory: true }, { path: "media/a.png", directory: false },
  ]);
  expect([...scanned.directories]).toEqual(["media"]);
  expect([...scanned.fileAliases]).toEqual(["manifest.json", "media/a.png"]);

  await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader([...entries, { kind: "directory", entryPath: "media/" }]), host: h })).rejects.toMatchObject({
    code: "INVALID_ARCHIVE", message: "Duplicate directory or file/directory collision.",
  });
});

it('discards static copies and Finder files in both archive passes without reading their contents', async () => {
  const entries = [file('manifest.json', '{}'), { kind: 'directory', entryPath: 'static_site/' } as const,
    file('static_site/index.html', 'ignored'), file('.DS_Store', 'ignored'), file('content.db', 'db')];
  const h = host();
  const scan = await scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader(entries), host: h });
  expect([...scan.fileAliases]).toEqual(['manifest.json', 'content.db']);
  expect([...scan.directories]).toEqual([]);
  const inventory = buildManifestInventory({ files: [
    { path: 'static_site/index.html', bytes: 7, sha256: 'a'.repeat(64) },
    { path: 'content.db', bytes: 2, sha256: sha256Hex({ bytes: Buffer.from('db') }) },
  ], host: h });
  const files = await readListedFiles({ archive: Buffer.alloc(0), reader: reader(entries), inventory, manifestBytes: manifest, host: h });
  expect([...inventory.keys()]).toEqual(['content.db']);
  expect([...files]).toEqual([['content.db', Buffer.from('db')]]);
});

it('refuses a second-pass entry outside the declared wrapper', async () => {
  await expect(readListedFiles({
    archive: Buffer.alloc(0), reader: reader([file('outside/a.txt')]), inventory: new Map(),
    wrapper: 'bundle/', manifestBytes: manifest, host: host(),
  })).rejects.toMatchObject({ code: 'INVALID_ARCHIVE', message: 'Files outside the single wrapper folder are forbidden.' });
});

it.each([NaN, 1.5, -1])('refuses an invalid declared size on editable code (%s)', async declaredSize => {
  const entry = { ...file('plugins/p/a.js', 'x'), declaredSize };
  const inventory = new Map([['plugins/p/a.js', { path: 'plugins/p/a.js', bytes: 1, sha256: 'a'.repeat(64) }]]);
  await expect(readListedFiles({ archive: Buffer.alloc(0), reader: reader([entry]), inventory,
    manifestBytes: manifest, modified: new Set(), host: host() })).rejects.toMatchObject({
    code: 'INVALID_ARCHIVE', message: 'ZIP has an invalid declared size.',
  });
});

it('refuses a truncated stream even when its declared size matches the inventory', async () => {
  const inventory = new Map([['media/a.png', { path: 'media/a.png', bytes: 3, sha256: 'a'.repeat(64) }]]);
  await expect(readListedFiles({ archive: Buffer.alloc(0), reader: reader([{ ...file('media/a.png', 'ab'), declaredSize: 3 }]),
    inventory, manifestBytes: manifest, host: host() })).rejects.toMatchObject({ code: 'INVALID_ARCHIVE', message: 'ZIP declared and actual size differ.' });
});

it('honors cancellation during the bounded content read', async () => {
  const controller = new AbortController();
  const reason = new Error('content read cancelled');
  const archiveReader: Parameters<typeof readListedFiles>[0]['reader'] = {
    entries: async function* () {
      yield { kind: 'file', entryPath: 'content.db', declaredSize: 2, openReadStream: async function* () {
        yield new Uint8Array([1]);
        controller.abort(reason);
        yield new Uint8Array([2]);
      } };
    },
  };
  await expect(readListedFiles({ archive: Buffer.alloc(0), reader: archiveReader,
    inventory: new Map([['content.db', { path: 'content.db', bytes: 2, sha256: 'a'.repeat(64) }]]),
    manifestBytes: manifest, host: host(),
  }, { signal: controller.signal })).rejects.toBe(reason);
});

it.each(['file first', 'directory first'])('refuses a file/directory collision with canonical spelling (%s)', async order => {
  const h = host({ claimSharePath: ({ path, directory, aliases, files }) => {
    aliases.set(path.toLowerCase(), path);
    if (!directory) files.add(path.toLowerCase());
  } });
  const directory: Entry = { kind: 'directory', entryPath: 'media/item/' };
  const regular = file('media/item');
  const entries = [file('manifest.json', '{}'), ...(order === 'file first' ? [regular, directory] : [directory, regular])];
  await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: reader(entries), host: h })).rejects.toMatchObject({
    code: 'INVALID_ARCHIVE', message: order === 'file first' ? 'Duplicate directory or file/directory collision.' : 'ZIP file/directory collision.',
  });
});

it.each([1, 2])('honors cancellation in metadata pass %s before reading any payload', async cancelledPass => {
  const controller = new AbortController();
  const error = new Error('metadata read cancelled');
  let pass = 0;
  let reads = 0;
  const archiveReader: Parameters<typeof scanArchiveMetadata>[0]['reader'] = { entries: async function* () {
    if (++pass === cancelledPass) controller.abort(error);
    yield { kind: 'file', entryPath: 'manifest.json', declaredSize: 2, openReadStream: async function* () { reads++; yield new Uint8Array([123, 125]); } };
  } };
  await expect(scanArchiveMetadata({ archive: Buffer.alloc(0), reader: archiveReader, host: host() }, { signal: controller.signal })).rejects.toBe(error);
  expect(pass).toBe(cancelledPass);
  expect(reads).toBe(0);
});

it('maps secret-scan paths using the supplied manifest plugin inventory', async () => {
  const content = Buffer.from('safe guidance');
  const plugin = { kind: 'agent' as const, id: 'writer', version: '1.2.3', digest: 'b'.repeat(64), enabled: true, shipped: true };
  const record = { path: 'agent-plugins/writer/package/SKILL.md', bytes: content.length, sha256: sha256Hex({ bytes: content }) };
  const suppliedManifest: ArchiveManifest = {
    formatVersion: 2, profile: 'share', schema: { index: 1, tag: 'fixture' }, site: { name: 'Writing site' },
    scopes: {}, media: [], plugins: [plugin], files: [record],
  };
  const archiveSecretScanPath = vi.fn<ImportInventoryHost['archiveSecretScanPath']>(({ path, plugins }) => {
    const owner = plugins.find(item => item.kind === 'agent' && item.id === 'writer');
    if (!owner || path !== 'agent-plugins/writer/package/SKILL.md') throw new Error('missing archive plugin ownership');
    return `plugins/${owner.id}/SKILL.md`;
  });
  const requireShareSecretFree = vi.fn<ImportInventoryHost['requireShareSecretFree']>(() => true);
  const files = await readListedFiles({
    archive: Buffer.alloc(0), reader: reader([file(record.path, 'safe guidance')]), inventory: new Map([[record.path, record]]),
    manifestBytes: Buffer.from('{}'), manifest: suppliedManifest,
    host: host({ archiveSecretScanPath, requireShareSecretFree }),
  });
  expect(archiveSecretScanPath.mock.calls).toEqual([[{ path: 'agent-plugins/writer/package/SKILL.md', plugins: [plugin] }]]);
  expect(requireShareSecretFree.mock.calls).toEqual([
    [{ path: 'plugins/writer/SKILL.md', bytes: content }, { shownPath: 'agent-plugins/writer/package/SKILL.md' }],
  ]);
  expect([...files]).toEqual([['agent-plugins/writer/package/SKILL.md', content]]);
});
