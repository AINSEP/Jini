import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, expect, vi } from "vitest";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { SiteImportRecord } from "@jini-ai/core/contracts/site/site-import-history";
import { SiteImportRegistry, importSourceDigest, withoutQuery, type SiteImportUpload } from "../import-registry.js";
import { nodePayload } from "./node-payload.fixture.js";
import { SiteShareRefusal } from "../share-refusal.js";

const ID_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ID_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const HOUR = 3_600_000;
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** Plain-fs payload ports and a recording lock: the registry is exercised against injected deps only. */
function setup(options: ConstructorParameters<typeof SiteImportRegistry>[1] = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "registry-"));
  dirs.push(directory);
  const writes: string[] = [];
  const locks: { lockPath: string; staleMs: number }[] = [];
  const registry = new SiteImportRegistry({ directory, payload: nodePayload({ writes, locks }) }, options);
  fs.mkdirSync(registry.payloadDirectory, { mode: 0o700 });
  return { registry, directory, writes, locks };
}
const record = (over: Partial<SiteImportRecord> = {}): SiteImportRecord => ({ importId: ID_A, principalId: "owner", source: { url: "https://share.example.test/s/token?k=1" }, newSiteId: null, newSiteName: null, displayName: "Site", status: "verifying", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: Date.now() + HOUR, ...over });
const upload = (over: Partial<SiteImportUpload> = {}): SiteImportUpload => ({ uploadId: ID_B, principalId: "owner", createdAt: Date.now(), ...over });
const mode = (file: string) => fs.statSync(file).mode & 0o777;

describe("site import registry (injected durable store)", () => {
  it("creates its directory private and resolved to an absolute path", () => {
    const { registry, directory } = setup();
    expect({ dir: registry.directory, mode: mode(directory) }).toEqual({ dir: path.resolve(directory), mode: 0o700 });
  });

  it("refuses an id that is not a lowercase UUID before touching disk", () => {
    const { registry } = setup();
    for (const id of ["../x", ID_A.toUpperCase(), `${ID_A}x`, ""]) {
      expect(() => registry.get({ importId: id, principalId: "owner" })).toThrow(expect.objectContaining({ code: "INVALID_INPUT", message: "Invalid import or upload id." }));
    }
  });

  it("stores a record owner-only and shows it only to its principal", () => {
    const { registry, directory } = setup();
    registry.put({ row: record() });
    expect(mode(path.join(directory, `${ID_A}.json`))).toBe(0o600);
    expect(registry.get({ importId: ID_A, principalId: "owner" }).importId).toBe(ID_A);
    expect(() => registry.get({ importId: ID_A, principalId: "other" })).toThrow(expect.objectContaining({ code: "NOT_FOUND", message: "Import not found." }));
    expect(registry.list({ principalId: "other" })).toEqual([]);
    expect(registry.list({}).map(r => r.importId)).toEqual([ID_A]);
  });

  it("refuses an unreadable record by name and leaves its bytes in place", () => {
    const { registry, directory } = setup();
    fs.writeFileSync(path.join(directory, `${ID_A}.json`), "{torn");
    expect(() => registry.get({ importId: ID_A, principalId: "owner" })).toThrow(expect.objectContaining({ code: "REGISTRY_UNREADABLE" }));
    expect(fs.readFileSync(path.join(directory, `${ID_A}.json`), "utf8")).toBe("{torn");
  });

  it("keeps only the share origin once an import is finished, but the full link while it runs", () => {
    const { registry } = setup();
    registry.put({ row: record({ status: "ready" }) });
    expect(registry.get({ importId: ID_A, principalId: "owner" }).source).toEqual({ url: "https://share.example.test" });
    registry.put({ row: record({ status: "creating" }) });
    expect(registry.get({ importId: ID_A, principalId: "owner" }).source).toEqual({ url: "https://share.example.test/s/token?k=1" });
  });

  it("writes its stores through the injected payload ports and runs transfers through the injected lock", async () => {
    const { registry, writes, locks, directory } = setup();
    registry.saveUpload({ row: upload() });
    expect(writes).toHaveLength(1);
    expect(path.dirname(writes[0]!)).toBe(registry.payloadDirectory);
    expect(await registry.exclusive({ run: async () => 42 })).toBe(42);
    expect(locks).toEqual([{ lockPath: path.join(directory, ".import.lock"), staleMs: Infinity }]);
  });

  it("claims an upload only for its principal within one hour", () => {
    const { registry } = setup();
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["Date"] });
    registry.saveUpload({ row: upload() });
    expect(registry.getUpload({ uploadId: ID_B, principalId: "owner" }).uploadId).toBe(ID_B);
    expect(() => registry.getUpload({ uploadId: ID_B, principalId: "other" })).toThrow(SiteShareRefusal);
    vi.setSystemTime(Date.UTC(2026, 0, 1) + HOUR + 1);
    expect(() => registry.getUpload({ uploadId: ID_B, principalId: "owner" })).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
  });

  it("expiry keeps the one-hour boundary and continues after reporting an unremovable payload", () => {
    const log = vi.fn();
    const errorId = "ERR-0123-4567-89AB-CDEF";
    const recordFailure = vi.fn<ErrorReporter["record"]>(() => ({ errorId }));
    const { registry } = setup({ log, reporter: { record: recordFailure } });
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["Date"] });
    registry.saveUpload({ row: upload() });
    fs.writeFileSync(registry.uploadPath({ uploadId: ID_B }), "zip");
    vi.setSystemTime(Date.UTC(2026, 0, 1) + HOUR);
    registry.expire({});
    expect(fs.existsSync(registry.uploadPath({ uploadId: ID_B }))).toBe(true);
    vi.setSystemTime(Date.UTC(2026, 0, 1) + HOUR + 1);
    registry.expire({});
    expect(fs.existsSync(registry.uploadPath({ uploadId: ID_B }))).toBe(false);
    const failure = new Error("busy");
    // A stage is a directory; an orphan one (no pending record) is swept.
    // Both stages are orphaned. Whichever removal comes first fails and the next must still run.
    const stages = [ID_A, ID_B].map(importId => registry.stagePath({ importId }));
    for (const stage of stages) fs.mkdirSync(stage);
    const rm = vi.spyOn(fs, "rmSync").mockImplementationOnce(() => { throw failure; });
    try {
      registry.expire({});
      expect(rm).toHaveBeenCalledTimes(2);
      expect(stages.filter(stage => fs.existsSync(stage))).toHaveLength(1);
      // The payload sweep names the failed operation. One unremovable entry does not stop it.
      expect(log).toHaveBeenCalledExactlyOnceWith(`Could not clear an expired import payload. (error ${errorId})`, "Error");
      expect(recordFailure).toHaveBeenCalledExactlyOnceWith({ error: failure, step: "expire-import-payload", operation: "site.import.registry" });
    } finally {
      rm.mockRestore();
    }
  });

  it("fails an owner setup past its deadline and discards its stage", () => {
    const { registry } = setup();
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["Date"] });
    registry.put({ row: record({ status: "needs-owner", expiresAt: Date.now() + 10 }) });
    fs.mkdirSync(registry.stagePath({ importId: ID_A }));
    registry.expire({});
    expect(fs.existsSync(registry.stagePath({ importId: ID_A }))).toBe(true);
    vi.setSystemTime(Date.UTC(2026, 0, 1) + 11);
    registry.expire({});
    expect(registry.get({ importId: ID_A, principalId: "owner" })).toMatchObject({ status: "failed", error: "Owner setup expired. Import the archive again." });
    expect(fs.existsSync(registry.stagePath({ importId: ID_A }))).toBe(false);
  });
});

describe("import source helpers", () => {
  it("reduces a link source to its origin and leaves an upload source unchanged", () => {
    expect(withoutQuery({ source: { url: "https://a.example.test/p?q=1" } })).toEqual({ url: "https://a.example.test" });
    expect(withoutQuery({ source: { uploadId: ID_B } })).toEqual({ uploadId: ID_B });
  });
  it("digests only a link source, over its full href", () => {
    expect(importSourceDigest({ source: { uploadId: ID_B } })).toBeUndefined();
    const a = importSourceDigest({ source: { url: "https://a.example.test/p?q=1" } });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(importSourceDigest({ source: { url: "https://a.example.test/p?q=2" } }));
  });
});

it("requires legacy writes to recheck authority under the lock and resets the session on exit", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "import-legacy-authority-"));
  dirs.push(directory);
  const writes: string[] = [];
  const fault = new Error("lost legacy authority");
  const confirm = vi.fn().mockImplementationOnce(() => { throw fault; });
  const history: NonNullable<SiteImportRegistry["history"]> = {
    read: ({ run }) => run({ kind: "legacy" }),
    locked: ({ run }) => run({ kind: "legacy", confirm }),
  };
  const registry = new SiteImportRegistry({ directory, history, payload: nodePayload({ writes, locks: [] }) });
  const data = record({ expiresAt: 60_000 });
  const lookup = { importId: data.importId, principalId: data.principalId };

  expect(() => registry.put({ row: data })).toThrow("Legacy import history writes need the import lock.");
  await expect(registry.exclusive({ run: async () => registry.put({ row: data }) })).rejects.toBe(fault);
  expect(writes).toEqual([]);
  expect(() => registry.get(lookup)).toThrow(expect.objectContaining({ code: "NOT_FOUND", message: "Import not found." }));
  await registry.exclusive({ run: async () => registry.put({ row: data }) });
  expect(registry.get(lookup)).toEqual(data);
  expect(confirm.mock.calls).toEqual([[{}], [{}]]);
  expect(() => registry.put({ row: { ...data, status: "failed" } })).toThrow("Legacy import history writes need the import lock.");
  expect(registry.get(lookup)).toEqual(data);
  expect(writes).toEqual([path.join(directory, `${data.importId}.json`)]);
});

it("leaves an inaccessible record intact and continues expiring the other owner's setup", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "import-expiry-fault-"));
  dirs.push(directory);
  const payload = nodePayload({ writes: [], locks: [] });
  const log = vi.fn();
  const blocked = path.join(directory, `${ID_A}.json`);
  const fault = Object.assign(new Error(`private-expiry-canary: ${blocked}`), { code: "EBUSY" });
  const report = vi.fn<ErrorReporter["record"]>(() => ({ errorId: "ERR-0123-4567-89AB-CDEF" }));
  log.mockImplementationOnce(() => { throw new Error("log unavailable"); });
  let readable = true;
  const registry = new SiteImportRegistry({ directory, payload: {
    ...payload, clock: { nowMs: () => 500 },
    readJsonAt: (args, options) => {
      if (args.file === blocked && !readable) throw fault;
      return payload.readJsonAt(args, options);
    },
  } }, { log, reporter: { record: report } });
  const a = record({ status: "needs-owner", expiresAt: 100 });
  const b = record({ importId: ID_B, principalId: "another-owner", status: "needs-owner", expiresAt: 200 });
  await registry.exclusive({ run: async () => {
    for (const row of [a, b]) {
      registry.put({ row });
      fs.mkdirSync(registry.stagePath(row));
    }
    readable = false;
    registry.expireHistory({});
  } });

  expect(log.mock.calls).toEqual([["Could not clear an expired import entry. The rest of the sweep continues. (error ERR-0123-4567-89AB-CDEF)", "Error"]]);
  expect(report).toHaveBeenCalledExactlyOnceWith({ error: fault, step: "Expire owner setup", operation: "site.import.registry" }, { attributes: { "import.id": ID_A } });
  expect(JSON.stringify(log.mock.calls)).not.toContain(blocked);
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-expiry-canary");
  expect(JSON.parse(fs.readFileSync(blocked, "utf8"))).toEqual(a);
  expect(fs.existsSync(registry.stagePath(a))).toBe(true);
  expect(registry.get({ importId: ID_B, principalId: "another-owner" })).toMatchObject({
    status: "failed", error: "Owner setup expired. Import the archive again.",
  });
  expect(fs.existsSync(registry.stagePath(b))).toBe(false);
});
