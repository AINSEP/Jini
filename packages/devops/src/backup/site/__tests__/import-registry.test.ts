import Database from 'better-sqlite3';
import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import type { ImportHistoryPolicy } from '@jini-ai/core/contracts/site/site-import-history';
import { migrateImportIndex } from '../import-index/schema.js';
import { createImportIndexStore } from '../import-index/store.js';
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, expect, vi } from "vitest";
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
function setup(log?: (line: string, error: unknown) => void) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "registry-"));
  dirs.push(directory);
  const writes: string[] = [];
  const locks: { lockPath: string; staleMs: number }[] = [];
  const registry = new SiteImportRegistry({ directory, payload: nodePayload({ writes, locks }) }, log ? { log } : {});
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

  it("expiry removes an upload past one hour with its payload, keeps one exactly an hour old, and names an unremovable entry in the log", () => {
    const lines: string[] = [];
    const { registry } = setup((line) => lines.push(line));
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["Date"] });
    registry.saveUpload({ row: upload() });
    fs.writeFileSync(registry.uploadPath({ uploadId: ID_B }), "zip");
    vi.setSystemTime(Date.UTC(2026, 0, 1) + HOUR);
    registry.expire({});
    expect(fs.existsSync(registry.uploadPath({ uploadId: ID_B }))).toBe(true);
    vi.setSystemTime(Date.UTC(2026, 0, 1) + HOUR + 1);
    registry.expire({});
    expect(fs.existsSync(registry.uploadPath({ uploadId: ID_B }))).toBe(false);
    const rm = vi.spyOn(fs, "rmSync").mockImplementation(() => { throw new Error("busy"); });
    // A stage is a directory; an orphan one (no pending record) is swept.
    fs.mkdirSync(path.join(registry.payloadDirectory, `${ID_A}.stage`));
    registry.expire({});
    rm.mockRestore();
    // The payload sweep names the failed operation; one unremovable entry does not stop it.
    expect(lines.some(line => line.includes("expire-import-payload"))).toBe(true);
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

it('omits a null history record while retaining owner filtering and newest-first ordering', () => {
  const { registry, directory } = setup();
  const newest = record({ importId: ID_B, createdAt: '2026-01-03T00:00:00.000Z' });
  const oldest = record({ createdAt: '2026-01-01T00:00:00.000Z' });
  const other = record({ importId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', principalId: 'other', createdAt: '2026-01-02T00:00:00.000Z' });
  for (const row of [oldest, other, newest]) registry.put({ row });
  const empty = path.join(directory, 'dddddddd-dddd-dddd-dddd-dddddddddddd.json');
  fs.writeFileSync(empty, 'null');

  expect(registry.list({ principalId: 'owner' })).toEqual([newest, oldest]);
  expect(registry.list({})).toEqual([newest, other, oldest]);
  expect(fs.readFileSync(empty, 'utf8')).toBe('null');
});

it('discards unowned and terminal legacy stages while retaining a live stage and all history', () => {
  const { registry, directory } = setup();
  const liveId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const terminalId = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  const live = record({ importId: liveId });
  const terminal = record({ importId: terminalId, status: 'failed', source: { uploadId: ID_B } });
  registry.put({ row: live });
  registry.put({ row: terminal });
  const empty = path.join(directory, `${ID_B}.json`);
  fs.writeFileSync(empty, 'null');
  for (const importId of [ID_A, ID_B, liveId, terminalId]) {
    const stage = registry.stagePath({ importId });
    fs.mkdirSync(stage);
    fs.writeFileSync(path.join(stage, 'payload'), importId);
  }

  registry.expirePayloads({});

  expect(fs.existsSync(registry.stagePath({ importId: ID_A }))).toBe(false);
  expect(fs.existsSync(registry.stagePath({ importId: ID_B }))).toBe(false);
  expect(fs.existsSync(registry.stagePath({ importId: terminalId }))).toBe(false);
  expect(fs.readFileSync(path.join(registry.stagePath({ importId: liveId }), 'payload'), 'utf8')).toBe(liveId);
  expect(registry.get({ importId: liveId, principalId: 'owner' })).toEqual(live);
  expect(registry.get({ importId: terminalId, principalId: 'owner' })).toEqual(terminal);
  expect(fs.readFileSync(empty, 'utf8')).toBe('null');
});

it('refuses missing and unreadable upload metadata without deleting the unreadable evidence', () => {
  const { registry } = setup();
  const claim = () => registry.getUpload({ uploadId: ID_B, principalId: 'owner' });
  const refusal = { code: 'NOT_FOUND', message: 'Upload not found or expired. Upload the ZIP again.' };
  expect(claim).toThrow(SiteShareRefusal);
  expect(claim).toThrow(expect.objectContaining(refusal));
  const metadata = path.join(registry.payloadDirectory, `${ID_B}.upload.json`);
  expect(fs.readdirSync(registry.payloadDirectory)).toEqual([]);
  fs.writeFileSync(metadata, '{torn');

  expect(claim).toThrow(SiteShareRefusal);
  expect(claim).toThrow(expect.objectContaining(refusal));
  expect(fs.readFileSync(metadata, 'utf8')).toBe('{torn');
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
  const fault = Object.assign(new Error("entry is locked"), { code: "EBUSY" });
  const blocked = path.join(directory, `${ID_A}.json`);
  let readable = true;
  const registry = new SiteImportRegistry({ directory, payload: {
    ...payload, clock: { nowMs: () => 500 },
    readJsonAt: (args, options) => {
      if (args.file === blocked && !readable) throw fault;
      return payload.readJsonAt(args, options);
    },
  } }, { log });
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

  expect(log.mock.calls).toEqual([[`[site-backup] import registry could not clear expired entry ${ID_A}.json; the rest of the sweep continues`, fault]]);
  expect(JSON.parse(fs.readFileSync(blocked, "utf8"))).toEqual(a);
  expect(fs.existsSync(registry.stagePath(a))).toBe(true);
  expect(registry.get({ importId: ID_B, principalId: "another-owner" })).toMatchObject({
    status: "failed", error: "Owner setup expired. Import the archive again.",
  });
  expect(fs.existsSync(registry.stagePath(b))).toBe(false);
});

it('keeps unreadable and null history intact while migrating finished links to origin-only records', async () => {
  const { registry, directory } = setup();
  const unreadable = path.join(directory, `${ID_A}.json`);
  const empty = path.join(directory, `${ID_B}.json`);
  const completedId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  fs.writeFileSync(unreadable, '{torn');
  fs.writeFileSync(empty, 'null');
  fs.writeFileSync(path.join(directory, 'unrelated.json'), '{}');
  fs.writeFileSync(path.join(directory, `${completedId}.json`), JSON.stringify(record({ importId: completedId, status: 'ready' })));
  fs.mkdirSync(registry.stagePath({ importId: ID_A }));
  fs.mkdirSync(registry.stagePath({ importId: ID_B }));
  registry.expire({});
  expect(fs.readFileSync(unreadable, 'utf8')).toBe('{torn');
  expect(fs.readFileSync(empty, 'utf8')).toBe('null');
  expect(fs.existsSync(registry.stagePath({ importId: ID_A }))).toBe(true);
  expect(fs.existsSync(registry.stagePath({ importId: ID_B }))).toBe(false);
  expect(registry.get({ importId: completedId, principalId: 'owner' }).source).toEqual({ url: 'https://share.example.test' });
  expect(fs.readFileSync(path.join(directory, 'unrelated.json'), 'utf8')).toBe('{}');
});

it('performs reads and expiry through a legacy authority while requiring confirmation only for writes', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-read-authority-'));
  dirs.push(directory);
  const confirm = vi.fn();
  const history: NonNullable<SiteImportRegistry['history']> = {
    read: ({ run }) => run({ kind: 'legacy' }), locked: ({ run }) => run({ kind: 'legacy', confirm }),
  };
  const registry = new SiteImportRegistry({ directory, history, payload: nodePayload({ writes: [], locks: [] }) });
  const data = record({ expiresAt: 1, source: { uploadId: ID_B }, status: 'failed' });
  await registry.exclusive({ run: async () => { registry.put({ row: data }); } });
  expect(registry.get({ importId: ID_A, principalId: 'owner' })).toEqual(data);
  await registry.exclusive({ run: async () => { registry.expireHistory({}); } });
  expect(registry.list({ principalId: 'owner' })).toEqual([data]);
  expect(confirm.mock.calls).toEqual([[{}]]);
});

it('uses indexed statuses to keep active stages and retire absent or terminal ones under the import lock', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-index-status-'));
  dirs.push(directory);
  const native = new Database(':memory:');
  const db = native as unknown as SqliteSyncClient;
  const clock = { nowMs: () => 500 };
  const policy: ImportHistoryPolicy = { cutoverPolicy: 'enable', historyVisibleMs: 2_592_000_000, replayFenceMs: 31_536_000_000, legacyRetireMs: 2_592_000_000, sweepOnClockRollback: false };
  try {
    migrateImportIndex({ db, clock });
    const store = createImportIndexStore({ db, clock, policy });
    const session: Extract<SiteImportRegistry['session'], { kind: 'index' }> = { kind: 'index', db, store, policy, beforeWrite: () => {}, expireHistory: () => {}, sweep: () => {} };
    const registry = new SiteImportRegistry({ directory, payload: { ...nodePayload({ writes: [], locks: [] }), clock },
      history: { read: ({ run }) => run(session), locked: ({ run }) => run(session) } });
    const active = record({ expiresAt: 900 });
    const terminal = record({ importId: ID_B, expiresAt: 900 });
    const absent = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    await registry.exclusive({ run: async () => {
      registry.put({ row: active });
      registry.put({ row: terminal });
      registry.put({ row: { ...terminal, status: 'failed' } });
      for (const importId of [ID_A, ID_B, absent]) fs.mkdirSync(registry.stagePath({ importId }));
      registry.expirePayloads({});
      expect(registry.get({ importId: ID_A, principalId: 'owner' })).toEqual(active);
    } });
    expect(fs.existsSync(registry.stagePath({ importId: ID_A }))).toBe(true);
    expect(fs.existsSync(registry.stagePath({ importId: ID_B }))).toBe(false);
    expect(fs.existsSync(registry.stagePath({ importId: absent }))).toBe(false);
    expect(store.statusOf({ importId: ID_B })).toBe('failed');
    expect(registry.session).toEqual({ kind: 'legacy' });
    expect(fs.existsSync(path.join(directory, `${ID_A}.json`))).toBe(false);
  } finally { native.close(); }
});
