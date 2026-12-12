import fs from "node:fs";
import * as asyncFs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { defaultPlatformMessages, type PlatformMessages } from "../../messages.js";
import { withFileLock, withFileLockSync } from "../file-lock.js";
import { FileLockLostError, FileLockTimeoutError } from "@jini-ai/core/contracts/runtime";
import { BOOT_CLOCK_TOLERANCE_MS } from "../boot-identity.js";

/** Boundary pins for both lock adapters: failure classification, cleanup ownership and defaults. */
const roots: string[] = [];
function target(): string { const root = fs.mkdtempSync(path.join(os.tmpdir(), "lock-bounds-")); roots.push(root); return path.join(root, "file.lock"); }
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const coded = (code: string) => Object.assign(new Error(code), { code });
const messages: PlatformMessages = { ...defaultPlatformMessages, fileLockIntervalsInvalid: () => "custom intervals", fileLockLost: () => "custom lost", fileLockTimeout: () => "custom timeout" };
const deadOwner = { process: { pid: process.pid, isAlive: () => false }, timeoutMs: 0, staleMs: 30_000 };

test("invalid intervals use the default or the host message", () => {
  for (const invalid of [{ timeoutMs: -1 }, { timeoutMs: 1.5 }, { staleMs: 0 }, { staleMs: -Infinity }, { staleMs: Number.NaN }, { pollMs: 0 }, { pollMs: 0.5 }]) {
    expect(() => withFileLockSync({ lockPath: target(), run: () => undefined }, invalid)).toThrow(RangeError);
  }
  expect(() => withFileLockSync({ lockPath: target(), run: () => undefined }, { pollMs: 0, messages })).toThrow("custom intervals");
  expect(withFileLockSync({ lockPath: target(), run: () => "ok" }, { staleMs: Infinity, timeoutMs: 0 })).toBe("ok");
});

test("token format without a boot identity omits the boot suffix", () => {
  const lockPath = target();
  const raw = withFileLockSync({ lockPath, run: () => fs.readFileSync(lockPath, "utf8") }, { format: "token", token: () => "t", process: { pid: 7, isAlive: () => true } });
  expect(raw).toBe("7:t");
});

test("JSON format without a boot identity omits bootId and the default port reads this process", () => {
  const lockPath = target();
  const holder = withFileLockSync({ lockPath, run: () => JSON.parse(fs.readFileSync(lockPath, "utf8")) }, { process: { pid: 7, isAlive: () => true }, hostname: () => "h", token: () => "t" });
  expect(holder).toEqual({ pid: 7, hostname: "h", token: "t", acquiredAt: expect.any(String) });
  const own = withFileLockSync({ lockPath, run: () => JSON.parse(fs.readFileSync(lockPath, "utf8")) });
  expect(own.pid).toBe(process.pid);
});

test("legacy holders with unusable pids have unknown liveness and are only age-stolen", () => {
  for (const raw of ["0:x", "x:y", "", "{\"pid\":7}", "[1]", "null"]) {
    const lockPath = target(); fs.writeFileSync(lockPath, raw);
    expect(() => withFileLockSync({ lockPath, run: () => undefined }, deadOwner)).toThrow(FileLockTimeoutError);
    expect(fs.readFileSync(lockPath, "utf8")).toBe(raw);
  }
});

test("legacy holders: boot id suffix decides, otherwise lock mtime against boot start", () => {
  const boot = (startedAtMs: number) => ({ process: { pid: process.pid, isAlive: () => true, bootIdentity: () => ({ id: "now", startedAtMs }) }, timeoutMs: 0, staleMs: Infinity });
  const lockPath = target();
  fs.writeFileSync(lockPath, "42:x:now");
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, boot(0))).toThrow(FileLockTimeoutError);
  fs.writeFileSync(lockPath, "42:x:before");
  expect(withFileLockSync({ lockPath, run: () => "reclaimed" }, { ...boot(0), timeoutMs: 100 })).toBe("reclaimed");
  fs.writeFileSync(lockPath, "42:x");
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, boot(0))).toThrow(FileLockTimeoutError);
  // A boot start a minute after the lock's mtime is clock-step noise, not a reboot.
  fs.writeFileSync(lockPath, "42:x");
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, boot(Date.now() + 60_000))).toThrow(FileLockTimeoutError);
  expect(withFileLockSync({ lockPath, run: () => "reclaimed" }, { ...boot(Date.now() + BOOT_CLOCK_TOLERANCE_MS + 60_000), timeoutMs: 100 })).toBe("reclaimed");
});

test("without a boot identity, a live owner is never treated as restarted", () => {
  const options = { hostname: () => "here", process: { pid: process.pid, isAlive: () => true }, timeoutMs: 0, staleMs: Infinity };
  for (const raw of ["42:x:other-boot", JSON.stringify({ pid: 42, hostname: "here", token: "x", acquiredAt: "2000-01-01T00:00:00Z", bootId: "other-boot" })]) {
    const lockPath = target(); fs.writeFileSync(lockPath, raw);
    expect(() => withFileLockSync({ lockPath, run: () => undefined }, options)).toThrow(FileLockTimeoutError);
    expect(fs.readFileSync(lockPath, "utf8")).toBe(raw);
  }
});

test("JSON holders: foreign hosts are unknown; boot id or acquiredAt decides a restart", () => {
  const options = (startedAtMs: number) => ({ hostname: () => "here", process: { pid: process.pid, isAlive: () => true, bootIdentity: () => ({ id: "now", startedAtMs }) }, timeoutMs: 0, staleMs: Infinity });
  const lockPath = target();
  const plant = (holder: Record<string, unknown>) => fs.writeFileSync(lockPath, JSON.stringify({ pid: 42, hostname: "here", token: "x", acquiredAt: "2000-01-01T00:00:00Z", ...holder }));
  plant({ hostname: "there", bootId: "before" });
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, options(0))).toThrow(FileLockTimeoutError);
  plant({ bootId: "now" });
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, options(0))).toThrow(FileLockTimeoutError);
  plant({ bootId: 5 });
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, options(0))).toThrow(FileLockTimeoutError);
  expect(withFileLockSync({ lockPath, run: () => "reclaimed" }, { ...options(Date.parse("2001-01-01T00:00:00Z")), timeoutMs: 100 })).toBe("reclaimed");
});

test("timeouts carry host messages, the custom timeout copy and the observed holder", async () => {
  const lockPath = target(); fs.writeFileSync(lockPath, `${process.pid}:live`);
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, { timeoutMs: 0, messages })).toThrow("custom timeout");
  await expect(withFileLock({ lockPath, run: () => undefined }, { timeoutMs: 0, timeoutMessage: ({ lockPath: at, waitMs }) => `${path.basename(at)} ${waitMs}` })).rejects.toThrow("file.lock 0");
});

test("inspection: a vanished or contended lock retries; other open failures surface", async () => {
  for (const code of ["ENOENT", "EEXIST"]) {
    const lockPath = target(); fs.writeFileSync(lockPath, `${process.pid}:live`);
    const real = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => { if (flags === "r") throw coded(code); return real(file, flags, mode); }) as typeof fs.openSync);
    expect(() => withFileLockSync({ lockPath, run: () => undefined }, { timeoutMs: 0 })).toThrow(expect.objectContaining({ holder: undefined }));
    vi.restoreAllMocks();
    const filesystem = { ...asyncFs, open: async (file: Parameters<typeof asyncFs.open>[0], flags: Parameters<typeof asyncFs.open>[1], mode?: Parameters<typeof asyncFs.open>[2]) => { if (flags === "r") throw coded(code); return asyncFs.open(file, flags, mode); } };
    await expect(withFileLock({ lockPath, run: () => undefined }, { timeoutMs: 0, filesystem })).rejects.toMatchObject({ holder: undefined });
  }
  const lockPath = target(); fs.writeFileSync(lockPath, `${process.pid}:live`);
  const real = fs.openSync;
  vi.spyOn(fs, "openSync").mockImplementation(((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => { if (flags === "r") throw "not an error object"; return real(file, flags, mode); }) as typeof fs.openSync);
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, { timeoutMs: 0 })).toThrow("not an error object");
  vi.restoreAllMocks();
  const filesystem = { ...asyncFs, open: async (file: Parameters<typeof asyncFs.open>[0], flags: Parameters<typeof asyncFs.open>[1], mode?: Parameters<typeof asyncFs.open>[2]) => { if (flags === "r") throw coded("EIO"); return asyncFs.open(file, flags, mode); } };
  await expect(withFileLock({ lockPath, run: () => undefined }, { timeoutMs: 0, filesystem })).rejects.toThrow("EIO");
});

test("sync ownership write that makes no progress fails and removes its own lock", () => {
  const lockPath = target();
  vi.spyOn(fs, "writeSync").mockReturnValue(0);
  expect(() => withFileLockSync({ lockPath, run: () => undefined })).toThrow(defaultPlatformMessages.fileLockWriteNoProgress());
  vi.restoreAllMocks();
  expect(fs.existsSync(lockPath)).toBe(false);
  vi.spyOn(fs, "writeSync").mockReturnValue(0);
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, { messages: { ...messages, fileLockWriteNoProgress: () => "custom stall" } })).toThrow("custom stall");
});

test("sync ownership write keeps a partially written chunked holder", () => {
  const lockPath = target(); const real = fs.writeSync;
  vi.spyOn(fs, "writeSync").mockImplementation(((fd: number, buffer: Buffer, offset: number) => real(fd, buffer, offset, 1)) as typeof fs.writeSync);
  expect(withFileLockSync({ lockPath, run: () => fs.readFileSync(lockPath, "utf8") }, { format: "token", token: () => "abc", process: { pid: 9, isAlive: () => true } })).toBe("9:abc");
});

const holderLeftovers = (lockPath: string) => fs.readdirSync(path.dirname(lockPath)).filter(name => name.endsWith(".holder"));

test("sync creation failure keeps a replacement owner, leaves no temp file and preserves the original error", () => {
  const lockPath = target();
  vi.spyOn(fs, "writeSync").mockImplementationOnce(() => { fs.writeFileSync(lockPath, "replacement"); throw new Error("write failed"); });
  expect(() => withFileLockSync({ lockPath, run: () => undefined })).toThrow("write failed");
  expect(fs.readFileSync(lockPath, "utf8")).toBe("replacement");
  expect(holderLeftovers(lockPath)).toEqual([]);
  vi.restoreAllMocks(); fs.rmSync(lockPath);
  vi.spyOn(fs, "writeSync").mockImplementationOnce(() => { throw new Error("write failed"); });
  expect(() => withFileLockSync({ lockPath, run: () => undefined })).toThrow("write failed");
  expect(fs.existsSync(lockPath)).toBe(false);
  expect(holderLeftovers(lockPath)).toEqual([]);
});

test("async creation failure never creates the lock path, leaves no temp file and preserves the original error", async () => {
  const lockPath = target();
  const failing = (before: () => void, extra: Partial<typeof asyncFs> = {}) => ({ ...asyncFs, ...extra, open: async (file: Parameters<typeof asyncFs.open>[0], flags: Parameters<typeof asyncFs.open>[1], mode?: Parameters<typeof asyncFs.open>[2]) => {
    const handle = await asyncFs.open(file, flags, mode);
    if (flags !== "wx") return handle;
    return Object.assign(Object.create(handle) as typeof handle, { stat: handle.stat.bind(handle), close: handle.close.bind(handle), writeFile: async () => { before(); throw new Error("write failed"); } });
  } });
  await expect(withFileLock({ lockPath, run: () => undefined }, { filesystem: failing(() => {}) })).rejects.toThrow("write failed");
  expect(fs.existsSync(lockPath)).toBe(false);
  expect(holderLeftovers(lockPath)).toEqual([]);
  await expect(withFileLock({ lockPath, run: () => undefined }, { filesystem: failing(() => fs.writeFileSync(lockPath, "replacement")) })).rejects.toThrow("write failed");
  expect(fs.readFileSync(lockPath, "utf8")).toBe("replacement");
  fs.rmSync(lockPath);
  await expect(withFileLock({ lockPath, run: () => undefined }, { filesystem: failing(() => {}, { rm: async () => { throw coded("EACCES"); } }) })).rejects.toThrow("write failed");
});

// REGRESSION: fails if the holder is written into the lock path itself (create-then-write leaves a 0-byte lock on a crash).
test("sync lock path never exists empty or partial while the holder is written, and contention still times out", () => {
  const lockPath = target(); const real = fs.writeSync; const seen: boolean[] = [];
  vi.spyOn(fs, "writeSync").mockImplementation(((fd: number, buffer: Buffer, offset: number) => { seen.push(fs.existsSync(lockPath)); return real(fd, buffer, offset, 1); }) as typeof fs.writeSync);
  const held = withFileLockSync({ lockPath, run: () => fs.readFileSync(lockPath, "utf8") }, { token: () => "abc", process: { pid: 9, isAlive: () => true } });
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every(exists => !exists)).toBe(true);
  expect(JSON.parse(held)).toMatchObject({ pid: 9, token: "abc" });
  vi.restoreAllMocks();
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: "owner", acquiredAt: new Date().toISOString() }));
  const before = fs.readFileSync(lockPath, "utf8");
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, { timeoutMs: 0, staleMs: 60_000 })).toThrow(FileLockTimeoutError);
  expect(fs.readFileSync(lockPath, "utf8")).toBe(before);
  expect(holderLeftovers(lockPath)).toEqual([]);
});

// REGRESSION: same contract for the async adapter.
test("async lock path never exists empty or partial while the holder is written, and contention still times out", async () => {
  const lockPath = target(); const seen: boolean[] = [];
  const filesystem = { ...asyncFs, open: async (file: Parameters<typeof asyncFs.open>[0], flags: Parameters<typeof asyncFs.open>[1], mode?: Parameters<typeof asyncFs.open>[2]) => {
    const handle = await asyncFs.open(file, flags, mode);
    if (flags !== "wx") return handle;
    return Object.assign(Object.create(handle) as typeof handle, { stat: handle.stat.bind(handle), close: handle.close.bind(handle), writeFile: async (data: string) => { seen.push(fs.existsSync(lockPath)); await handle.writeFile(data.slice(0, 5), "utf8"); seen.push(fs.existsSync(lockPath)); await handle.writeFile(data.slice(5), "utf8"); } });
  } };
  const held = await withFileLock({ lockPath, run: () => fs.readFileSync(lockPath, "utf8") }, { filesystem, token: () => "abc", process: { pid: 9, isAlive: () => true } });
  expect(seen).toEqual([false, false]);
  expect(JSON.parse(held)).toMatchObject({ pid: 9, token: "abc" });
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: "owner", acquiredAt: new Date().toISOString() }));
  const before = fs.readFileSync(lockPath, "utf8");
  await expect(withFileLock({ lockPath, run: () => undefined }, { timeoutMs: 0, staleMs: 60_000 })).rejects.toThrow(FileLockTimeoutError);
  expect(fs.readFileSync(lockPath, "utf8")).toBe(before);
  expect(holderLeftovers(lockPath)).toEqual([]);
});

test("non-contention create failures surface from the async adapter", async () => {
  const filesystem = { ...asyncFs, open: async () => { throw coded("EACCES"); } };
  await expect(withFileLock({ lockPath: target(), run: () => undefined }, { filesystem })).rejects.toThrow("EACCES");
});

test("async createParent makes the private parent directory", async () => {
  const lockPath = path.join(path.dirname(target()), "nested", "deeper", "file.lock");
  await expect(withFileLock({ lockPath, run: () => fs.existsSync(lockPath) }, { createParent: true })).resolves.toBe(true);
  expect(fs.statSync(path.dirname(lockPath)).mode & 0o777).toBe(0o700);
  expect(withFileLockSync({ lockPath, run: () => "sync" }, { createParent: true })).toBe("sync");
});

test("stale removal tolerates a lock that vanished first and surfaces other removal failures", async () => {
  const plant = () => { const lockPath = target(); fs.writeFileSync(lockPath, "4242:dead"); return lockPath; };
  let lockPath = plant(); const realRm = fs.rmSync;
  // Only the stale lock's own removal is faulted: the contender's private temp holder is removed first and must not consume the fault.
  vi.spyOn(fs, "rmSync").mockImplementation(((at: fs.PathLike, options?: fs.RmOptions) => { realRm(at, options); if (at === lockPath) throw coded("ENOENT"); }) as typeof fs.rmSync);
  const removed = vi.fn();
  expect(withFileLockSync({ lockPath, run: () => "won" }, { ...deadOwner, timeoutMs: 100, onStaleLockRemoved: removed })).toBe("won");
  expect(removed).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  lockPath = plant();
  const realRmAgain = fs.rmSync;
  vi.spyOn(fs, "rmSync").mockImplementation(((at: fs.PathLike, options?: fs.RmOptions) => { if (at === lockPath) throw coded("EACCES"); realRmAgain(at, options); }) as typeof fs.rmSync);
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, deadOwner)).toThrow("EACCES");
  vi.restoreAllMocks();
  lockPath = plant();
  const vanish = { ...asyncFs, stat: async (at: Parameters<typeof asyncFs.stat>[0]) => { fs.rmSync(String(at)); throw coded("ENOENT"); } };
  await expect(withFileLock({ lockPath, run: () => "won" }, { ...deadOwner, timeoutMs: 100, filesystem: vanish })).resolves.toBe("won");
  lockPath = plant();
  const denied = { ...asyncFs, rm: async (at: Parameters<typeof asyncFs.rm>[0], options?: Parameters<typeof asyncFs.rm>[1]) => { if (fs.readFileSync(String(at), "utf8") === "4242:dead") throw coded("EACCES"); return asyncFs.rm(at, options); } };
  await expect(withFileLock({ lockPath, run: () => undefined }, { ...deadOwner, filesystem: denied })).rejects.toThrow("EACCES");
  lockPath = plant();
  const removedAsync = vi.fn();
  await expect(withFileLock({ lockPath, run: () => "won" }, { ...deadOwner, timeoutMs: 100, onStaleLockRemoved: removedAsync })).resolves.toBe("won");
  expect(removedAsync).toHaveBeenCalledWith({ holder: undefined });
  lockPath = plant();
  expect(withFileLockSync({ lockPath, run: () => "won" }, { ...deadOwner, timeoutMs: 100, onStaleLockRemoved: removed })).toBe("won");
  expect(removed).toHaveBeenCalledWith({ holder: undefined });
});

test("async stale removal skips a lock that vanished before the final inspection", async () => {
  const lockPath = target(); fs.writeFileSync(lockPath, "4242:dead");
  let reads = 0;
  const filesystem = { ...asyncFs, open: async (file: Parameters<typeof asyncFs.open>[0], flags: Parameters<typeof asyncFs.open>[1], mode?: Parameters<typeof asyncFs.open>[2]) => {
    if (flags === "r" && ++reads === 3) { fs.rmSync(lockPath); throw coded("ENOENT"); }
    return asyncFs.open(file, flags, mode);
  } };
  const removed = vi.fn();
  await expect(withFileLock({ lockPath, run: () => "won" }, { ...deadOwner, timeoutMs: 100, filesystem, onStaleLockRemoved: removed })).resolves.toBe("won");
  expect(removed).not.toHaveBeenCalled();
});

test("async stale removal skips a lock whose pathname stat changed after the final inspection", async () => {
  const lockPath = target(); fs.writeFileSync(lockPath, "4242:dead");
  const filesystem = { ...asyncFs, stat: (async (at: Parameters<typeof asyncFs.stat>[0]) => { const info = await asyncFs.stat(at); return Object.assign(info, { mtimeMs: info.mtimeMs + 1 }); }) as typeof asyncFs.stat };
  await expect(withFileLock({ lockPath, run: () => undefined }, { ...deadOwner, filesystem })).rejects.toThrow(FileLockTimeoutError);
  expect(fs.readFileSync(lockPath, "utf8")).toBe("4242:dead");
});

test("lost ownership uses host messages in both adapters", async () => {
  const lockPath = target();
  expect(() => withFileLockSync({ lockPath, run: (lock) => { fs.writeFileSync(lockPath, "other"); lock.assertHeld({}); } }, { messages })).toThrow(new FileLockLostError({ lockPath }, { messages }));
  fs.rmSync(lockPath);
  expect(() => withFileLockSync({ lockPath, run: (lock) => { fs.writeFileSync(lockPath, "other"); lock.assertHeld({}); } })).toThrow(defaultPlatformMessages.fileLockLost());
  fs.rmSync(lockPath);
  await expect(withFileLock({ lockPath, run: async (lock) => { fs.writeFileSync(lockPath, "other"); await lock.assertHeld({}); } }, { messages })).rejects.toThrow("custom lost");
  expect(fs.readFileSync(lockPath, "utf8")).toBe("other");
});

test("async release: completed sections surface failures unless suppressed; failed sections keep their error", async () => {
  const lockPath = target();
  const filesystem = { ...asyncFs, rm: async () => { throw coded("EACCES"); } };
  await expect(withFileLock({ lockPath, run: () => "done" }, { filesystem })).rejects.toThrow("EACCES");
  fs.rmSync(lockPath);
  await expect(withFileLock({ lockPath, run: () => "done" }, { filesystem, suppressReleaseErrors: true })).resolves.toBe("done");
  fs.rmSync(lockPath);
  await expect(withFileLock({ lockPath, run: () => { throw new Error("section failed"); } }, { filesystem })).rejects.toThrow("section failed");
  fs.rmSync(lockPath);
  const vanished = { ...asyncFs, rm: async () => { throw coded("ENOENT"); } };
  await expect(withFileLock({ lockPath, run: () => "done" }, { filesystem: vanished })).resolves.toBe("done");
  fs.rmSync(lockPath);
  vi.spyOn(fs, "rmSync").mockImplementation(() => { throw coded("EACCES"); });
  expect(withFileLockSync({ lockPath, run: () => "done" }, { suppressReleaseErrors: true })).toBe("done");
  expect(() => withFileLockSync({ lockPath: target(), run: () => { throw new Error("section failed"); } })).toThrow("section failed");
});

const unsupportedLink = (code: string) => coded(code);

// REGRESSION: fails if a filesystem without hard links makes every acquisition throw instead of falling back to an exclusive in-place create.
test.each(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"])("sync lock falls back to an exclusive in-place create when link fails with %s", code => {
  const lockPath = target();
  vi.spyOn(fs, "linkSync").mockImplementation(() => { throw unsupportedLink(code); });
  const held = withFileLockSync({ lockPath, run: () => fs.readFileSync(lockPath, "utf8") }, { token: () => "abc", process: { pid: 9, isAlive: () => true } });
  expect(JSON.parse(held)).toMatchObject({ pid: 9, token: "abc" });
  expect(fs.existsSync(lockPath)).toBe(false);
  expect(holderLeftovers(lockPath)).toEqual([]);
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: "owner", acquiredAt: new Date().toISOString() }));
  expect(() => withFileLockSync({ lockPath, run: () => undefined }, { timeoutMs: 0, staleMs: 60_000 })).toThrow(FileLockTimeoutError);
});

test.each(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"])("async lock falls back to an exclusive in-place create when link fails with %s", async code => {
  const lockPath = target();
  const filesystem = { ...asyncFs, link: async () => { throw unsupportedLink(code); } };
  const held = await withFileLock({ lockPath, run: () => fs.readFileSync(lockPath, "utf8") }, { filesystem, token: () => "abc", process: { pid: 9, isAlive: () => true } });
  expect(JSON.parse(held)).toMatchObject({ pid: 9, token: "abc" });
  expect(fs.existsSync(lockPath)).toBe(false);
  expect(holderLeftovers(lockPath)).toEqual([]);
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: "owner", acquiredAt: new Date().toISOString() }));
  await expect(withFileLock({ lockPath, run: () => undefined }, { filesystem, timeoutMs: 0, staleMs: 60_000 })).rejects.toThrow(FileLockTimeoutError);
});

test("an unexpected link failure still surfaces rather than silently falling back", async () => {
  const lockPath = target();
  vi.spyOn(fs, "linkSync").mockImplementation(() => { throw coded("EACCES"); });
  expect(() => withFileLockSync({ lockPath, run: () => undefined })).toThrow("EACCES");
  await expect(withFileLock({ lockPath, run: () => undefined }, { filesystem: { ...asyncFs, link: async () => { throw coded("EACCES"); } } })).rejects.toThrow("EACCES");
});

// REGRESSION: fails if a crashed attempt's temp holder is never swept.
test("acquiring removes aged temp holders of both dead and live writers, keeps young ones and the lock itself", async () => {
  const lockPath = target(); const dir = path.dirname(lockPath); const base = path.basename(lockPath);
  const plant = (name: string, ageMs = 0) => { const file = path.join(dir, name); fs.writeFileSync(file, "{"); const at = new Date(Date.now() - ageMs); fs.utimesSync(file, at, at); };
  const alivePids = new Set([4001, 4003]);
  const processPort = { pid: process.pid, isAlive: ({ pid }: { pid: number }) => alivePids.has(pid) };
  const setup = () => { plant(`${base}.4001.young.holder`); plant(`${base}.4002.dead.holder`, 90_000); plant(`${base}.4003.aged.holder`, 60_000); plant(`${base}.notes`); plant(`other.4002.dead.holder`); };
  const expected = [`${base}.4001.young.holder`, `${base}.notes`, "other.4002.dead.holder"];
  setup();
  withFileLockSync({ lockPath, run: () => undefined }, { process: processPort, staleMs: 30_000 });
  expect(fs.readdirSync(dir).sort()).toEqual(expected);
  setup(); plant(`${base}.4002.dead.holder`, 90_000);
  await withFileLock({ lockPath, run: () => undefined }, { process: processPort, staleMs: 30_000 });
  expect(fs.readdirSync(dir).sort()).toEqual(expected);
});

// A shared directory can contain a live writer whose PID is unknown on this host.
test.each(["sync", "async"])("%s sweep preserves a fresh holder with a locally dead PID", async mode => {
  const lockPath = target(), holder = `${lockPath}.4242.foreign.holder`;
  fs.writeFileSync(holder, "in progress");
  const options = { ...deadOwner, staleMs: 1 };
  const request = { lockPath, run: () => fs.readFileSync(holder, "utf8") };
  const content = mode === "sync" ? withFileLockSync(request, options) : await withFileLock(request, options);
  expect(content).toBe("in progress");
});

test.each(["sync", "async"])("%s retries when link loses its source with ENOENT", async mode => {
  const lockPath = target(), sleep = vi.fn();
  const request = { lockPath, run: () => "acquired" };
  if (mode === "sync") {
    const link = vi.spyOn(fs, "linkSync").mockImplementationOnce(() => { throw coded("ENOENT"); });
    expect(withFileLockSync(request, { sleep })).toBe("acquired");
    expect(link).toHaveBeenCalledTimes(2);
  } else {
    const link = vi.fn(asyncFs.link).mockRejectedValueOnce(coded("ENOENT"));
    await expect(withFileLock(request, { sleep, filesystem: { ...asyncFs, link } })).resolves.toBe("acquired");
    expect(link).toHaveBeenCalledTimes(2);
  }
  expect(sleep).toHaveBeenCalledTimes(1);
  expect(fs.readdirSync(path.dirname(lockPath))).toEqual([]);
});

// A directory listing can outlive the first writer's private file.
test.each(["sync", "async"])("%s sweep continues after a listed holder vanishes", async mode => {
  const lockPath = target(), directory = path.dirname(lockPath);
  const names = ["gone", "old", "older"].map(token => `${path.basename(lockPath)}.4242.${token}.holder`);
  for (const name of names) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, "orphan");
    fs.utimesSync(file, 1, 1);
  }
  const listing = () => {
    fs.unlinkSync(path.join(directory, names[0]!));
    return names;
  };
  const request = { lockPath, run: () => "acquired" };
  if (mode === "sync") {
    const filesystem = { ...fs, readdirSync: new Proxy(fs.readdirSync, { apply: listing }) };
    expect(withFileLockSync(request, { filesystem })).toBe("acquired");
  } else {
    const filesystem = { ...asyncFs, readdir: new Proxy(asyncFs.readdir, { apply: async () => listing() }) };
    await expect(withFileLock(request, { filesystem })).resolves.toBe("acquired");
  }
  expect(fs.readdirSync(directory)).toEqual([]);
});

// Windows also reports EPERM for a contended exclusive open. Only link should fall back.
test.each(["sync", "async"])("%s Windows link EPERM falls back to exclusive creation", async mode => {
  const lockPath = target(), platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const request = { lockPath, run: () => fs.readFileSync(lockPath, "utf8") };
  const options = { timeoutMs: 0, process: deadOwner.process, token: () => "windows", format: "token" as const };
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    if (mode === "sync") {
      vi.spyOn(fs, "linkSync").mockImplementation(() => { throw coded("EPERM"); });
      expect(withFileLockSync(request, options)).toBe(`${process.pid}:windows`);
    } else {
      const filesystem = { ...asyncFs, link: async () => { throw coded("EPERM"); } };
      await expect(withFileLock(request, { ...options, filesystem })).resolves.toBe(`${process.pid}:windows`);
    }
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
  expect(fs.readdirSync(path.dirname(lockPath))).toEqual([]);
});
