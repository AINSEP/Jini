import * as fs from "node:fs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createSiteKeyEnsurer } from "../ensure.js";
import { createSiteKeySources } from "../sources.js";
import { fingerprintSiteKeyHex } from "../../index.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "site-key-ensure-"));
  const reads = createSiteKeySources({ envName: "HOST_KEY", metadataFilename: ".meta.json", fields: { siteId: "id", siteKeyId: "keyId", fingerprint: "fingerprint" },
    localSegments: ["keys"], sharedSegments: ["legacy.hex"], volumeSegments: ["volume.hex"], legacyVolumeSegments: ["old.hex"], assertHomeIsolation: () => {}, fs });
  const randomBytes = vi.fn(() => Buffer.from("aa".repeat(32), "hex"));
  const randomUUID = vi.fn(() => "candidate");
  const findSiteKeyDependentData = vi.fn(async () => false);
  const buildSiteMetaForNewKey = vi.fn(async () => ({ keyId: "candidate", schema: "complete" }));
  const logBootError = vi.fn();
  const required: Parameters<typeof createSiteKeyEnsurer>[0] = {
    ...reads, fs, env: () => ({}), resolveRuntimeMode: () => "local", home: () => dir, cwd: () => dir,
    findSiteKeyDependentData, randomBytes, randomUUID, buildSiteMetaForNewKey,
    metadataFilename: ".meta.json", fields: { siteKeyId: "keyId", fingerprint: "fingerprint" },
    writeJsonFileAtomic: ({ filePath, data }) => writeFileSync(filePath, JSON.stringify(data)), logBootError,
    nowIso: () => "2026-11-25T00:00:00.000Z", pid: 1, directoryMode: 0o700, fileMode: 0o600,
  };
  return { dir, required, randomBytes, randomUUID, findSiteKeyDependentData, buildSiteMetaForNewKey, logBootError };
}

describe("site key ensure binding", () => {
  it("never mints a production key or metadata and installs recovery only in the writable volume", async () => {
    const f = fixture();
    try {
      const ensure = createSiteKeyEnsurer(f.required);
      expect(await ensure.ensureSiteKey({ siteDir: f.dir, siteKeyId: "id", mode: "production" })).toEqual({ action: "production-noop" });
      expect(await ensure.ensureSiteKeyForBoot({ siteDir: f.dir, mode: "production" })).toBeUndefined();
      expect(f.randomBytes).not.toHaveBeenCalled();
      expect(f.randomUUID).not.toHaveBeenCalled();
      expect(f.buildSiteMetaForNewKey).not.toHaveBeenCalled();
      const hex = "bb".repeat(32);
      expect(ensure.installSiteKey({ siteDir: f.dir, mode: "production", hex })).toEqual({ outcome: "installed", keyFilePath: join(f.dir, "volume.hex"), fingerprint: fingerprintSiteKeyHex({ hex }) });
      expect(readFileSync(join(f.dir, "volume.hex"), "utf8")).toBe(hex);
      expect(fs.existsSync(join(f.dir, ".meta.json"))).toBe(false);
      expect(fs.existsSync(join(f.dir, "old.hex"))).toBe(false);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  it("rereads the metadata race winner and the exclusive key-file race winner", async () => {
    const f = fixture();
    try {
      const winner = "bb".repeat(32);
      const writeFileSyncOnRace: typeof fs.writeFileSync = (file, data, options) => {
        if (file === join(f.dir, ".meta.json")) {
          writeFileSync(file, JSON.stringify({ keyId: "winner", keep: true }), options);
          throw Object.assign(new Error("exists"), { code: "EEXIST" });
        }
        writeFileSync(file, data, options);
      };
      const linkSyncOnRace: typeof fs.linkSync = (_from, to) => {
        writeFileSync(to, winner);
        throw Object.assign(new Error("exists"), { code: "EEXIST" });
      };
      const ensure = createSiteKeyEnsurer({ ...f.required, fs: { ...fs, writeFileSync: writeFileSyncOnRace, linkSync: linkSyncOnRace } });
      expect(await ensure.ensureSiteKeyForSite({ siteDir: f.dir })).toEqual({ action: "mint", perSiteFilePath: join(f.dir, "keys", "winner.hex"), fingerprint: fingerprintSiteKeyHex({ hex: winner }) });
      expect(JSON.parse(readFileSync(join(f.dir, ".meta.json"), "utf8"))).toEqual({ keyId: "winner", keep: true, fingerprint: fingerprintSiteKeyHex({ hex: winner }) });
      expect(fs.existsSync(join(f.dir, "keys", "candidate.hex"))).toBe(false);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  it("preserves malformed existing metadata without repairing or minting a key", async () => {
    const f = fixture();
    try {
      writeFileSync(join(f.dir, ".meta.json"), "{broken");
      const ensure = createSiteKeyEnsurer(f.required);
      expect(await ensure.ensureSiteKeyForSite({ siteDir: f.dir })).toBeUndefined();
      expect(ensure.installSiteKey({ siteDir: f.dir, hex: "aa".repeat(32) })).toBeUndefined();
      expect(readFileSync(join(f.dir, ".meta.json"), "utf8")).toBe("{broken");
      expect(f.randomBytes).not.toHaveBeenCalled();
      expect(fs.existsSync(join(f.dir, "keys"))).toBe(false);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  it("refuses a fresh key when absent metadata accompanies dependent data", async () => {
    const f = fixture();
    try {
      f.findSiteKeyDependentData.mockResolvedValue(true);
      const ensure = createSiteKeyEnsurer(f.required);
      expect(await ensure.ensureSiteKeyForBoot({ siteDir: f.dir })).toEqual({ action: "refuse", perSiteFilePath: join(f.dir, "keys", "candidate.hex") });
      expect(f.findSiteKeyDependentData).toHaveBeenCalledWith({ siteDir: f.dir });
      expect(f.randomBytes).not.toHaveBeenCalled();
      expect(fs.existsSync(join(f.dir, "keys"))).toBe(false);
      expect(JSON.parse(readFileSync(join(f.dir, ".meta.json"), "utf8"))).toEqual({ keyId: "candidate", schema: "complete" });
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });
});

it("logs a boot-time failure once while the direct writer surfaces it", async () => {
  const f = fixture();
  const error = Object.assign(new Error("metadata directory is read-only"), { code: "EACCES" });
  try {
    const writeFileSync: typeof fs.writeFileSync = () => { throw error; };
    const ensure = createSiteKeyEnsurer({ ...f.required, fs: { ...fs, writeFileSync } });
    await expect(ensure.ensureSiteKeyForBoot({ siteDir: f.dir })).resolves.toBeUndefined();
    expect(f.logBootError.mock.calls).toEqual([[{ siteDir: f.dir, error }]]);
    await expect(ensure.ensureSiteKeyForSite({ siteDir: f.dir })).rejects.toBe(error);
    expect(fs.readdirSync(f.dir)).toEqual([]);
    expect(f.randomBytes).not.toHaveBeenCalled();
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it("refuses an unsafe local key id before reading other sources or creating files", async () => {
  const f = fixture();
  try {
    const ensure = createSiteKeyEnsurer(f.required);
    await expect(ensure.ensureSiteKey({ siteDir: f.dir, siteKeyId: "../out" })).rejects
      .toThrow("ensureSiteKey: siteKeySources did not return a per-site-file candidate for a given siteKeyId");
    expect(fs.readdirSync(f.dir)).toEqual([]);
    expect(f.randomBytes).not.toHaveBeenCalled();
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it("backs up a different installed key and stamps only the requested fingerprint while preserving metadata", () => {
  const f = fixture();
  try {
    const metaPath = join(f.dir, ".meta.json");
    const keyPath = join(f.dir, "keys", "current.hex");
    const previous = "11".repeat(32);
    const replacement = "bb".repeat(32);
    writeFileSync(metaPath, JSON.stringify({ keyId: "current", untouched: "keep", fingerprint: "old" }));
    fs.mkdirSync(join(f.dir, "keys"));
    writeFileSync(keyPath, previous);
    const randomBytes = vi.fn((size: number) => Buffer.alloc(size, 0xab));
    const ensure = createSiteKeyEnsurer({ ...f.required, randomBytes });
    const fingerprint = "4ca14526b275";
    expect(ensure.installSiteKey({ siteDir: f.dir, hex: replacement })).toEqual({ outcome: "installed", keyFilePath: keyPath, fingerprint });
    expect(readFileSync(keyPath, "utf8")).toBe(replacement);
    expect(readFileSync(keyPath + ".wrong-2026-11-25T00-00-00-000Z-abab", "utf8")).toBe(previous);
    expect(JSON.parse(readFileSync(metaPath, "utf8"))).toEqual({ keyId: "current", untouched: "keep", fingerprint });
    expect(randomBytes.mock.calls).toEqual([[2], [4]]);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it('exposes key minting and exclusive creation with injected entropy and configured file modes', () => {
  const f = fixture();
  try {
    const randomBytes = vi.fn((size: number) => Buffer.alloc(size, 0xbc));
    const ensure = createSiteKeyEnsurer({ ...f.required, randomBytes });
    const filePath = join(f.dir, 'direct.hex');
    expect(ensure.mintSiteKeyHex()).toBe('bc'.repeat(32));
    expect(ensure.atomicCreateSiteKeyFile({ filePath, hex: 'aa'.repeat(32) })).toBe('aa'.repeat(32));
    expect(ensure.atomicCreateSiteKeyFile({ filePath, hex: 'bb'.repeat(32) })).toBe('aa'.repeat(32));
    expect(readFileSync(filePath, 'utf8')).toBe('aa'.repeat(32));
    expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    expect(randomBytes.mock.calls).toEqual([[32], [4], [4]]);
    expect(fs.readdirSync(f.dir)).toEqual(['direct.hex']);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it('recovers the stamped key from env by backing up a substituted per-site key', async () => {
  const f = fixture();
  try {
    const keyPath = join(f.dir, 'keys', 'current.hex');
    writeFileSync(join(f.dir, '.meta.json'), JSON.stringify({ keyId: 'current', fingerprint: 'e0e77a507412', keep: true }));
    fs.mkdirSync(join(f.dir, 'keys'));
    writeFileSync(keyPath, 'bb'.repeat(32));
    const ensure = createSiteKeyEnsurer({ ...f.required, randomBytes: size => Buffer.alloc(size, 0xab) });
    expect(await ensure.ensureSiteKey({ siteDir: f.dir, siteKeyId: 'current', env: { HOST_KEY: 'aa'.repeat(32) } }))
      .toEqual({ action: 'adopt', perSiteFilePath: keyPath, fingerprint: 'e0e77a507412' });
    expect(readFileSync(keyPath, 'utf8')).toBe('aa'.repeat(32));
    expect(readFileSync(keyPath + '.wrong-2026-11-25T00-00-00-000Z-abab', 'utf8')).toBe('bb'.repeat(32));
    expect(JSON.parse(readFileSync(join(f.dir, '.meta.json'), 'utf8'))).toEqual({ keyId: 'current', fingerprint: 'e0e77a507412', keep: true });
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it('can mint a key without metadata when the caller already supplies its site key ID', async () => {
  const f = fixture();
  try {
    const ensure = createSiteKeyEnsurer(f.required);
    expect(await ensure.ensureSiteKey({ siteDir: f.dir, siteKeyId: 'explicit' })).toEqual({
      action: 'mint', perSiteFilePath: join(f.dir, 'keys', 'explicit.hex'), fingerprint: 'e0e77a507412',
    });
    expect(readFileSync(join(f.dir, 'keys', 'explicit.hex'), 'utf8')).toBe('aa'.repeat(32));
    expect(fs.existsSync(join(f.dir, '.meta.json'))).toBe(false);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it('boot writes key-only metadata when the database cannot yet provide complete metadata', async () => {
  const f = fixture();
  try {
    const ensure = createSiteKeyEnsurer({ ...f.required, buildSiteMetaForNewKey: async () => undefined });
    await ensure.ensureSiteKeyForBoot({ siteDir: f.dir });
    expect(JSON.parse(readFileSync(join(f.dir, '.meta.json'), 'utf8'))).toEqual({ keyId: 'candidate', fingerprint: 'e0e77a507412' });
    expect(readFileSync(join(f.dir, 'keys', 'candidate.hex'), 'utf8')).toBe('aa'.repeat(32));
    expect(f.logBootError.mock.calls).toEqual([]);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it('installation reports invalid key material before creating metadata or files', () => {
  const f = fixture();
  try {
    expect(() => createSiteKeyEnsurer(f.required).installSiteKey({ siteDir: f.dir, hex: 'secret-invalid' }))
      .toThrow('installSiteKey: not a valid site key (not-hex)');
    expect(fs.readdirSync(f.dir)).toEqual([]);
    expect(f.randomUUID.mock.calls).toEqual([]);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it('installation reports a missing file target without changing metadata', () => {
  const f = fixture();
  try {
    const meta = '{"keyId":"current","keep":true}';
    writeFileSync(join(f.dir, '.meta.json'), meta);
    const ensure = createSiteKeyEnsurer({ ...f.required, siteKeySources: () => [] });
    expect(() => ensure.installSiteKey({ siteDir: f.dir, hex: 'aa'.repeat(32) }))
      .toThrow('installSiteKey: this site has no key file to write');
    expect(readFileSync(join(f.dir, '.meta.json'), 'utf8')).toBe(meta);
    expect(fs.readdirSync(f.dir)).toEqual(['.meta.json']);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

it('installation preserves the race winner and refuses to stamp the losing candidate', () => {
  const f = fixture();
  try {
    const meta = '{"keyId":"current","keep":true}';
    writeFileSync(join(f.dir, '.meta.json'), meta);
    const linkSync: typeof fs.linkSync = (_from, to) => {
      writeFileSync(to, 'bb'.repeat(32));
      throw Object.assign(new Error('Race lost'), { code: 'EEXIST' });
    };
    const ensure = createSiteKeyEnsurer({ ...f.required, fs: { ...fs, linkSync } });
    expect(() => ensure.installSiteKey({ siteDir: f.dir, hex: 'aa'.repeat(32) }))
      .toThrow('installSiteKey: another process wrote a different key at the same moment; nothing was stamped');
    expect(readFileSync(join(f.dir, 'keys', 'current.hex'), 'utf8')).toBe('bb'.repeat(32));
    expect(readFileSync(join(f.dir, '.meta.json'), 'utf8')).toBe(meta);
    expect(fs.readdirSync(join(f.dir, 'keys'))).toEqual(['current.hex']);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});
