import { describe, expect, it } from "vitest";
import { createArchiveManifestCodec, requireArchiveFileRecord, type ArchiveManifestDeps } from "../archive-manifest.js";
import { SiteShareRefusal } from "../share-refusal.js";

const hash = "b".repeat(64);
const schema = { index: 2, tag: "two" };
const scopes = { database: true, media: true, themes: true, plugins: true, settings: true };
const base = { schema, site: { name: "Portable" }, scopes, media: [], plugins: [], files: ["content.db", "settings.json"].map(path => ({ path, bytes: 1, sha256: hash })) };
const claimed: string[] = [];
const deps: ArchiveManifestDeps = {
  limits: { maxManifestBytes: 4000, maxFiles: 5 },
  versionMismatchMessage: "host advice: export again",
  claimSharePath: ({ path, aliases, files }) => {
    claimed.push(path);
    const alias = path.toLowerCase();
    if (aliases.has(alias) || files.has(path)) throw new SiteShareRefusal({ code: "UNSAFE_PATH", message: "clash" });
    aliases.set(alias, path); files.add(path);
  },
  isBundledSchemaIdentity: ({ schema: identity }) => identity.index === 1,
};
const codec = createArchiveManifestCodec(deps);
const parse = (value: unknown, expected = schema) => codec.parseArchiveManifest({ bytes: Buffer.from(JSON.stringify(value)), schema: expected });
const valid = { formatVersion: 2, profile: "share", ...base };
const invalid = { code: "INVALID_ARCHIVE" };
const mediaFiles = (count: number) => {
  const rows = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, slug: `s${i}`, path: `media/m${i}.bin`, sha256: hash }));
  return { files: [...base.files, ...rows.map(row => ({ path: row.path, bytes: 1, sha256: hash }))], media: rows };
};

describe("archive manifest codec", () => {
  it("serializes two-space JSON with a trailing newline and round-trips (mutation compact-json)", () => {
    const text = codec.buildArchiveManifest(base);
    expect(text).toBe(JSON.stringify({ formatVersion: 2, profile: "share", ...base }, null, 2) + "\n");
    expect(codec.parseArchiveManifest({ bytes: Buffer.from(text), schema })).toEqual(valid);
  });

  it("claims every path through the host, so aliases cannot share a file (mutation skip-claim)", () => {
    claimed.length = 0;
    parse(valid);
    expect(claimed).toEqual(["manifest.json", "content.db", "settings.json"]);
    expect(() => parse({ ...valid, files: [...base.files, { path: "media/A.bin", bytes: 1, sha256: hash }, { path: "media/a.bin", bytes: 1, sha256: hash }] })).toThrow(expect.objectContaining({ code: "UNSAFE_PATH" }));
  });

  it("refuses a manifest over the host's byte cap before parsing it (mutation ignore-manifest-cap)", () => {
    const padded = Buffer.from(JSON.stringify(valid) + " ".repeat(4000));
    expect(() => codec.parseArchiveManifest({ bytes: padded, schema })).toThrow(expect.objectContaining(invalid));
  });

  it("counts the manifest toward the host's file cap (mutation ignore-file-cap)", () => {
    expect(() => parse({ ...valid, ...mediaFiles(2) })).not.toThrow();
    expect(() => parse({ ...valid, ...mediaFiles(3) })).toThrow(expect.objectContaining(invalid));
  });

  it("gives host advice for a known other schema and names an invented one (mutation always-bundled)", () => {
    const known = { index: 1, tag: "one" };
    expect(() => parse({ ...valid, schema: known })).toThrow(expect.objectContaining({ ...invalid, message: "host advice: export again" }));
    expect(() => parse({ ...valid, schema: { index: 9, tag: "nine" } })).toThrow(expect.objectContaining({ ...invalid, message: 'Unknown archive schema identity {"index":9,"tag":"nine"}.' }));
  });

  it("refuses malformed identity, scopes, media and plugin coverage", () => {
    for (const extra of [{ formatVersion: 1 }, { profile: "repo" }, { scopes: { ...scopes, media: false } }, { site: { name: " " } }, { files: [base.files[0]] }, { media: [{ id: "m", slug: "s", path: "media/x.bin", sha256: hash }] }]) {
      expect(() => parse({ ...valid, ...extra })).toThrow(expect.objectContaining(invalid));
    }
    const files = [...base.files, { path: "plugins/demo/package/plugin.json", bytes: 1, sha256: hash }];
    expect(() => parse({ ...valid, files, plugins: [] })).toThrow(expect.objectContaining(invalid));
    const plugin = { kind: "site", id: "demo", version: "1.0.0", digest: hash, enabled: true, shipped: true };
    expect(() => parse({ ...valid, files, plugins: [plugin] })).not.toThrow();
  });

  it("requireArchiveFileRecord accepts a path/size/hash record and refuses anything else", () => {
    expect(requireArchiveFileRecord({ file: base.files[0] })).toEqual(base.files[0]);
    for (const file of [null, "x", { path: "a" }, { path: "a", bytes: -1, sha256: hash }, { path: "a", bytes: 1, sha256: "bad" }]) {
      expect(() => requireArchiveFileRecord({ file })).toThrow(expect.objectContaining(invalid));
    }
  });
});

const savedKeys = { version: 1, path: "secrets/saved-keys.json", format: "jini-passphrase-envelope" };
const encrypted = { ...valid, encryptedKeys: savedKeys, files: [...base.files, { path: savedKeys.path, bytes: 23, sha256: hash }] };

it("round-trips the versioned encrypted attachment when it is in the inventory", () => {
  expect(parse(encrypted)).toEqual(encrypted);
});

it.each([
  ["version", { ...encrypted, encryptedKeys: { ...savedKeys, version: 2 } }],
  ["path", { ...encrypted, encryptedKeys: { ...savedKeys, path: "secrets/other.json" } }],
  ["format", { ...encrypted, encryptedKeys: { ...savedKeys, format: "plaintext" } }],
  ["missing inventory record", { ...encrypted, files: base.files }],
  ["missing descriptor", { ...encrypted, encryptedKeys: undefined }],
])("rejects an inconsistent encrypted attachment (%s)", (_reason, manifest) => {
  expect(() => parse(manifest)).toThrow(expect.objectContaining({
    code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity.",
  }));
});

it.each([null, [], 0, "manifest", { ...valid, schema: null }, { ...valid, schema: { index: "2", tag: "two" } },
  { ...valid, schema: { index: 2, tag: 9 } }, { ...valid, site: null }, { ...valid, scopes: null },
  { ...valid, files: {} }, { ...valid, media: {} }, { ...valid, plugins: {} },
])("rejects malformed manifest structure %j with the archive refusal", manifest => {
  expect(() => parse(manifest)).toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity." }));
});

it("rejects invalid JSON before consulting the schema journal", () => {
  const identities: unknown[] = [];
  const local = createArchiveManifestCodec({ ...deps, isBundledSchemaIdentity: input => { identities.push(input); return true; } });
  expect(() => local.parseArchiveManifest({ bytes: Buffer.from("{"), schema }))
    .toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity." }));
  expect(identities).toEqual([]);
});

it.each([
  { path: 3, bytes: 1, sha256: hash }, { bytes: 1, sha256: hash },
  { path: "media/x", bytes: "1", sha256: hash }, { path: "media/x", bytes: 0.5, sha256: hash },
  { path: "media/x", bytes: Infinity, sha256: hash }, { path: "media/x", bytes: 1 },
  { path: "media/x", bytes: 1, sha256: 3 }, { path: "media/x", bytes: 1, sha256: "B".repeat(64) },
])("rejects malformed file metadata %j independently of path claiming", file => {
  expect(() => requireArchiveFileRecord({ file })).toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity." }));
});

it.each([
  { id: null }, { id: "" }, { slug: 7 }, { path: 7 }, { path: "media/nested/x" },
  { sha256: "bad" }, { sha256: "c".repeat(64) },
])("rejects malformed or inventory-mismatched media %j", patch => {
  const media = { id: "m1", slug: "photo", path: "media/x.bin", sha256: hash };
  const manifest = { ...valid, files: [...base.files, { path: media.path, bytes: 1, sha256: hash }], media: [{ ...media, ...patch }] };
  expect(() => parse(manifest)).toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity." }));
});

it.each(['id', 'path'] as const)("rejects duplicate media %s without confusing the inventory with the media list", field => {
  const inventory = mediaFiles(2);
  const first = inventory.media[0]!;
  const second = { ...inventory.media[1]!, [field]: first[field] };
  expect(() => parse({ ...valid, ...inventory, media: [first, second] }))
    .toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity." }));
});

it("requires every media inventory file to have a media record", () => {
  expect(() => parse({ ...valid, files: [...base.files, { path: "media/unlisted.bin", bytes: 1, sha256: hash }] }))
    .toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity." }));
});

it.each([
  { kind: "unsupported" }, { id: null }, { id: "a".repeat(65) },
  { id: "-demo" }, { id: "demo-" }, { id: "Demo" }, { id: "demo..x" }, { id: "demo!" },
  { version: null }, { version: "" }, { digest: "short" }, { enabled: 1 }, { shipped: false },
])("rejects malformed plugin declaration %j", patch => {
  const plugin = { kind: "site", id: "demo", version: "1.0", digest: hash, enabled: false, shipped: true };
  const id = "id" in patch && typeof patch.id === "string" ? patch.id : "demo";
  const files = [...base.files, { path: `plugins/${id}/package/manifest.json`, bytes: 1, sha256: hash }];
  expect(() => parse({ ...valid, files, plugins: [{ ...plugin, ...patch }] }))
    .toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: "Invalid v2 share manifest, inventory or schema identity." }));
});

it.each(['site', 'agent'] as const)("valid %s plugin metadata must name a present package and be unique", kind => {
  const plugin = { kind, id: "demo", version: "1.0", digest: hash, enabled: true, shipped: true };
  const root = kind === 'site' ? 'plugins' : 'agent-plugins';
  const manifest = { ...valid, files: [...base.files, { path: `${root}/demo/package/manifest.json`, bytes: 0, sha256: hash }], plugins: [plugin] };
  expect(parse(manifest)).toEqual(manifest);
  expect(() => parse({ ...manifest, plugins: [plugin, plugin] })).toThrow(expect.objectContaining(invalid));
  expect(() => parse({ ...manifest, files: base.files })).toThrow(expect.objectContaining(invalid));
});

it.each(["a", "a".repeat(64), "demo.name-1"])("accepts the valid plugin id boundary %s", id => {
  const plugin = { kind: "site", id, version: "1", digest: hash, enabled: false, shipped: true };
  const manifest = { ...valid, files: [...base.files, { path: `plugins/${id}/package/manifest.json`, bytes: 0, sha256: hash }], plugins: [plugin] };
  expect(parse(manifest)).toEqual(manifest);
});

it.each(["content-other.db", "unknown/file.json", "secrets/plaintext.json"])("rejects an unsupported inventory root %s", path => {
  expect(() => parse({ ...valid, files: [...base.files, { path, bytes: 0, sha256: hash }] })).toThrow(expect.objectContaining(invalid));
});

it("matching schema indices with different tags still require the trusted journal", () => {
  expect(() => parse({ ...valid, schema: { index: 2, tag: "forged" } }))
    .toThrow(expect.objectContaining({ code: "INVALID_ARCHIVE", message: 'Unknown archive schema identity {"index":2,"tag":"forged"}.' }));
});

it.each([null, 0, { path: null, bytes: 1, sha256: hash }])("rejects malformed inventory record %j through the full manifest parser", record => {
  expect(() => parse({ ...valid, files: [...base.files, record] })).toThrow(expect.objectContaining({
    code: 'INVALID_ARCHIVE', message: 'Invalid v2 share manifest, inventory or schema identity.',
  }));
});

it('a null encrypted-key descriptor cannot authorize a saved-key attachment', () => {
  expect(() => parse({ ...encrypted, encryptedKeys: null })).toThrow(expect.objectContaining({
    code: 'INVALID_ARCHIVE', message: 'Invalid v2 share manifest, inventory or schema identity.',
  }));
});

it('informational static files do not become restore inventory dependencies', () => {
  const manifest = { ...valid, files: [...base.files, { path: 'static_site/index.html', bytes: -1, sha256: 'not-trusted' }] };
  expect(parse(manifest)).toEqual(manifest);
});
