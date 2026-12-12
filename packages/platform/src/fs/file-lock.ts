/**
 * Atomic writes prevent tears but not lost updates between shared read-modify-writes. Plain readers
 * need no lock. Deliberately non-reentrant: nesting times out rather than silently sharing an
 * exclusive section; compose store operations from unlocked internals instead.
 * Kernel exclusive create chooses the winner: the holder is written in full to a private temp file in
 * the lock directory and hard-linked into the lock path, so link(2) fails with EEXIST for every loser and the
 * lock path never exists empty or partial (a crash between create and write used to leave a 0-byte lock). A unique token AND inode identify that owner;
 * pid alone cannot distinguish a later owner after a stale break. Signal-zero liveness probes
 * treat only ESRCH as death: permission failure must never authorize evicting a live process.
 * Stale removal rechecks inode, bytes and mtime immediately before unlink. There is still a residual
 * check-to-unlink race on filesystems without conditional unlink; rename/restore chains create wider
 * multi-process races and are deliberately avoided. Atomic file replacement independently prevents
 * torn content. Proven live owners are never age-evicted; staleMs: Infinity also disables age
 * recovery for owners whose liveness is unknown.
 */
import { fromEarlierBoot, fromThisBoot, readBootIdentity } from "./boot-identity.js";
import { FileLockLostError, FileLockTimeoutError, type BootIdentity, type FileLockHolder, type FileLockPortOptions, type HeldFileLock, type HeldFileLockSync } from "@jini-ai/core/contracts/runtime";
import fs from "node:fs";
import * as asyncFs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { hostname as nodeHostname } from "node:os";
import path from "node:path";
import type { Clock } from "@jini-ai/core/primitives";
import { defaultPlatformMessages, type PlatformMessages } from "../messages.js";
import { createSystemClock } from "../system.js";
import { errorCodeOf, fallbackIf } from "./errno.js";

/** Re-exported so a host's own process port can record the boot its locks were taken in. */
export { readBootIdentity } from "./boot-identity.js";
export const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
export const DEFAULT_LOCK_STALE_AFTER_MS = 10_000;
export type FileLockSyncFilesystem = Pick<typeof fs, "mkdirSync" | "readdirSync" | "openSync" | "linkSync" | "writeSync" | "fstatSync" | "readFileSync" | "statSync" | "closeSync" | "rmSync">;
export type FileLockAsyncFilesystem = Pick<typeof asyncFs, "mkdir" | "readdir" | "open" | "link" | "stat" | "rm">;
export interface FileLockOptions extends Omit<FileLockPortOptions, "filesystem"> {
  messages?: PlatformMessages;
}
/** Platform-specific contention classification retains the Windows exclusive-open behavior. */
export function isContendedLockError({ code, platform }: { code: string | undefined; platform: NodeJS.Platform }): boolean {
  return code === "EEXIST" || (code === "EPERM" && platform === "win32");
}
function isContended(error: unknown): boolean {
  return isContendedLockError({ code: errorCodeOf({ error }), platform: process.platform });
}
function isAbsentOrContended(error: unknown): boolean {
  const code = errorCodeOf({ error });
  return code === "ENOENT" || isContendedLockError({ code, platform: process.platform });
}
function rethrowUnlessMissing(error: unknown): void { if (errorCodeOf({ error }) !== "ENOENT") throw error; }
function validPid(pid: unknown): pid is number { return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0; }
function parseRecord(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}
function holderFromRecord(record: Record<string, unknown> | undefined): FileLockHolder | undefined {
  if (!record) return undefined;
  const { pid, hostname, token, acquiredAt, bootId } = record;
  if (!validPid(pid) || typeof hostname !== "string" || typeof token !== "string" || typeof acquiredAt !== "string") return undefined;
  return { pid, hostname, token, acquiredAt, ...(typeof bootId === "string" ? { bootId } : {}) };
}
interface LockSnapshot extends FileIdentity {
  raw: string; record: Record<string, unknown> | undefined; holder: FileLockHolder | undefined; mtimeMs: number;
}
interface FileIdentity { ino: number; dev: number; }
function lockSnapshot({ raw, info }: { raw: string; info: FileIdentity & { mtimeMs: number } }, _optional = {}): LockSnapshot {
  const record = parseRecord(raw);
  return { raw, record, holder: holderFromRecord(record), mtimeMs: info.mtimeMs, ino: info.ino, dev: info.dev };
}
/** One pure stale decision serves both I/O adapters. Invalid/foreign pids have unknown liveness,
 * never false liveness; otherwise kill(0/negative, 0) would address a process group.
 * @returns Whether a dead or aged unknown owner may be reclaimed on the unchanged identity.
 * @complexity O(1) time and space; no I/O.
 */
export function isLockStale(required: { nowMs: number; mtimeMs: number; staleMs: number; ownerAlive: boolean | undefined; observedInode: number; currentInode: number; observedDevice: number; currentDevice: number }, _options: Record<string, never> = {}): boolean {
  // A slow live operation still owns its critical section; elapsed age cannot prove death.
  if (required.ownerAlive === true) return false;
  return (required.ownerAlive === false || required.nowMs - required.mtimeMs > required.staleMs) && required.observedInode === required.currentInode && required.observedDevice === required.currentDevice;
}
function intervalsValid({ timeoutMs, staleMs, pollMs }: { timeoutMs: number; staleMs: number; pollMs: number }): boolean {
  const validTimeout = (Number.isSafeInteger(timeoutMs) && timeoutMs >= 0) || timeoutMs === Infinity;
  const validStale = (Number.isSafeInteger(staleMs) || staleMs === Infinity) && staleMs > 0;
  const validPoll = Number.isSafeInteger(pollMs) && pollMs > 0;
  return validTimeout && validStale && validPoll;
}
function intervals(options: FileLockOptions) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS, staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_AFTER_MS, pollMs = options.pollMs ?? 10;
  if (!intervalsValid({ timeoutMs, staleMs, pollMs })) throw new RangeError((options.messages ?? defaultPlatformMessages).fileLockIntervalsInvalid());
  return { timeoutMs, staleMs, pollMs };
}
function defaultProcessPort(): NonNullable<FileLockOptions["process"]> {
  return { pid: process.pid, bootIdentity: () => readBootIdentity({}), isAlive: ({ pid }: { pid: number }) => { try { process.kill(pid, 0); return true; } catch (error) { return errorCodeOf({ error }) !== "ESRCH"; } } };
}
function settings(options: FileLockOptions) {
  const checked = intervals(options);
  const processPort = options.process ?? defaultProcessPort();
  const clock = options.clock ?? createSystemClock();
  const monotonicMs = options.monotonicMs ?? (() => clock.nowMs());
  return { ...checked, processPort, clock, monotonicMs, boot: processPort.bootIdentity?.(), hostname: (options.hostname ?? nodeHostname)(), token: (options.token ?? randomUUID)() };
}
type Settings = ReturnType<typeof settings>;
function ownership(s: Settings, options: FileLockOptions): string {
  if (options.format === "token") return `${s.processPort.pid}:${s.token}${s.boot ? ":" + s.boot.id : ""}`;
  return JSON.stringify({ pid: s.processPort.pid, hostname: s.hostname, token: s.token, acquiredAt: new Date(s.clock.nowMs()).toISOString(), ...(s.boot ? { bootId: s.boot.id } : {}) });
}
/** The first DNS label, case-folded: macOS reports one machine as `name.lan`, `name.local` or `name`
 * as its network changes. O(n) in the hostname length. */
function shortHostname(hostname: string): string { return hostname.split(".", 1)[0]!.toLowerCase(); }
/** Whether `holder` was written on this machine, so a local PID probe can speak for it. The exact
 * hostname, or the same first label in this same kernel boot: a lock a killed process left under one
 * hostname spelling would otherwise read as foreign under the next and, with `staleMs: Infinity`,
 * wedge every later acquisition (demo practice run, 2026-11-02: an Agent Plugin stayed off on every
 * boot). Another machine with the same first label would also need this exact boot to be mistaken. */
function sameMachine(holder: FileLockHolder, s: Settings): boolean {
  if (holder.hostname === s.hostname) return true;
  return shortHostname(holder.hostname) === shortHostname(s.hostname) && fromThisBoot({ boot: s.boot, bootId: holder.bootId, atMs: Date.parse(holder.acquiredAt) });
}
function holderAlive(holder: FileLockHolder, s: Settings): boolean | undefined {
  if (!sameMachine(holder, s)) return undefined;
  // A recorded boot id decides; without one, only an acquisition before this boot proves a restart.
  if (fromEarlierBoot({ boot: s.boot, bootId: holder.bootId, atMs: Date.parse(holder.acquiredAt) })) return false;
  return s.processPort.isAlive({ pid: holder.pid });
}
// Legacy synchronous stores wrote pid:random rather than JSON. Malformed pids remain unknown.
function legacyOwnerAlive(snapshot: LockSnapshot, s: Settings): boolean | undefined {
  if (!/^\d+:/.test(snapshot.raw)) return undefined;
  const parts = snapshot.raw.split(":");
  const pid = Number(parts[0]);
  if (!validPid(pid)) return undefined;
  if (fromEarlierBoot({ boot: s.boot, bootId: parts[2] || undefined, atMs: snapshot.mtimeMs })) return false;
  return s.processPort.isAlive({ pid });
}
/** Incomplete JSON may still prove a local owner's death. Display/release metadata is not
 * required for a PID probe; absent/invalid PIDs and foreign hosts remain unknown, never dead.
 * This prevents an incomplete dead holder from wedging Infinity-staleness stores forever.
 * @complexity O(1) after snapshot parsing, one local process probe.
 */
function incompleteOwnerAlive({ record, s }: { record: LockSnapshot["record"]; s: Settings }, _options = {}): boolean | undefined {
  if (!validPid(record?.pid) || record.hostname !== s.hostname) return undefined;
  return s.processPort.isAlive({ pid: record.pid });
}
function ownerAlive(snapshot: LockSnapshot, s: Settings): boolean | undefined {
  return snapshot.holder ? holderAlive(snapshot.holder, s) : legacyOwnerAlive(snapshot, s) ?? incompleteOwnerAlive({ record: snapshot.record, s });
}
function sameFile(a: FileIdentity, b: FileIdentity): boolean { return a.ino === b.ino && a.dev === b.dev; }
function sameStat(a: FileIdentity & { mtimeMs: number }, b: FileIdentity & { mtimeMs: number }): boolean { return sameFile(a, b) && a.mtimeMs === b.mtimeMs; }
function unchanged(a: LockSnapshot, b: LockSnapshot): boolean { return sameStat(a, b) && a.raw === b.raw; }
function stale(observed: LockSnapshot, current: LockSnapshot, s: Settings): boolean {
  if (!unchanged(observed, current)) return false;
  const alive = ownerAlive(current, s);
  if (current.holder !== undefined && alive !== false) return false;
  return isLockStale({ nowMs: s.clock.nowMs(), mtimeMs: observed.mtimeMs, staleMs: s.staleMs, ownerAlive: alive, observedInode: observed.ino, currentInode: current.ino, observedDevice: observed.dev, currentDevice: current.dev });
}
function messagesOption(options: FileLockOptions): { messages?: PlatformMessages } { return options.messages ? { messages: options.messages } : {}; }
function checkTimeout(lockPath: string, holder: FileLockHolder | undefined, start: number, s: Settings, options: FileLockOptions): void {
  const waitedMs = s.monotonicMs() - start;
  if (waitedMs >= s.timeoutMs) {
    const message = options.timeoutMessage?.({ lockPath, waitMs: s.timeoutMs });
    throw new FileLockTimeoutError({ lockPath, holder, waitedMs }, { ...messagesOption(options), ...(message !== undefined ? { message } : {}) });
  }
}
function ownsSnapshot(current: LockSnapshot | undefined, raw: string, identity: FileIdentity): boolean {
  return current !== undefined && current.raw === raw && sameFile(current, identity);
}
// A failed critical section keeps its original error; durable hosts also suppress release-only failures.
function rethrowReleaseError(error: unknown, completed: boolean, options: FileLockOptions): void {
  if (completed && !options.suppressReleaseErrors) rethrowUnlessMissing(error);
}
interface LockContext<Filesystem> { lockPath: string; raw: string; filesystem: Filesystem; s: Settings; options: FileLockOptions; }
function inspectSync(lockPath: string, filesystem: FileLockSyncFilesystem): LockSnapshot | undefined {
  let descriptor: number;
  try { descriptor = filesystem.openSync(lockPath, "r"); } catch (error) { return fallbackIf({ error, matches: isAbsentOrContended, fallback: undefined }); }
  try {
    const info = filesystem.fstatSync(descriptor), raw = filesystem.readFileSync(descriptor, "utf8");
    return lockSnapshot({ raw, info });
  } finally { filesystem.closeSync(descriptor); }
}
async function inspectAsync(lockPath: string, filesystem: FileLockAsyncFilesystem): Promise<LockSnapshot | undefined> {
  let handle: Awaited<ReturnType<FileLockAsyncFilesystem["open"]>>;
  try { handle = await filesystem.open(lockPath, "r"); } catch (error) { return fallbackIf({ error, matches: isAbsentOrContended, fallback: undefined }); }
  try {
    const info = await handle.stat(), raw = await handle.readFile("utf8");
    return lockSnapshot({ raw, info });
  } finally { await handle.close(); }
}
function writeOwnershipSync({ raw, filesystem, options }: LockContext<FileLockSyncFilesystem>, descriptor: number): void {
  const bytes = Buffer.from(raw); let offset = 0;
  while (offset < bytes.length) {
    const written = filesystem.writeSync(descriptor, bytes, offset, bytes.length - offset);
    if (written === 0) throw new Error((options.messages ?? defaultPlatformMessages).fileLockWriteNoProgress());
    offset += written;
  }
}
const LINK_UNSUPPORTED: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
type LinkOutcome = "linked" | "busy" | "unsupported";
/** Classifies a failed link: contention loses the race; a filesystem without hard links
 * (FAT, some network shares) is not contention and falls back to an in-place exclusive create. */
function linkFailure(error: unknown): LinkOutcome {
  // Windows EPERM on link needs the fallback. Exclusive open still treats it as contention.
  if (LINK_UNSUPPORTED.has(errorCodeOf({ error }) ?? "")) return "unsupported";
  // A concurrent sweep can remove our source before publication. Retry with a fresh file.
  if (isAbsentOrContended(error)) return "busy";
  throw error;
}
/** The owner pid of a leftover `<lock>.<pid>.<token>.holder` sibling, or undefined for any other name. */
function orphanCandidatePid({ name, lockPath }: { name: string; lockPath: string }, _options = {}): number | undefined {
  const prefix = `${path.basename(lockPath)}.`;
  if (!name.startsWith(prefix) || !name.endsWith(".holder")) return undefined;
  const pid = Number(/^(\d+)\./.exec(name.slice(prefix.length))?.[1]);
  return validPid(pid) ? pid : undefined;
}
function* holderCandidates(names: string[], ctx: LockContext<unknown>): Iterable<string> {
  const { lockPath } = ctx, own = path.basename(holderFilePath(ctx));
  for (const name of names) {
    if (name !== own && orphanCandidatePid({ name, lockPath }) !== undefined) yield path.join(path.dirname(lockPath), name);
  }
}
/** Previously: A temp holder is an orphan once its writer is dead or it has outlived the stale threshold.
 * A filename has no host or boot identity, so a local PID probe cannot establish death.
 * Publication normally takes milliseconds. Allow a full minute regardless of lock staleMs. */
const HOLDER_ORPHAN_AGE_MS = 60_000;
function holderOrphaned(mtimeMs: number, s: Settings): boolean {
  return s.clock.nowMs() - mtimeMs >= HOLDER_ORPHAN_AGE_MS;
}
/** Private holder file beside the lock, so the final link stays on one filesystem. */
function holderFilePath({ lockPath, s }: { lockPath: string; s: Settings }): string {
  return `${lockPath}.${s.processPort.pid}.${s.token}.holder`;
}
function discardHolderFileSync(filesystem: FileLockSyncFilesystem, holderPath: string): void {
  try { filesystem.rmSync(holderPath, { force: true }); } catch { /* the temp file is not the lock; preserve the creation outcome */ }
}
function linkHolderSync({ lockPath, filesystem }: LockContext<FileLockSyncFilesystem>, holderPath: string): LinkOutcome {
  try { filesystem.linkSync(holderPath, lockPath); return "linked"; }
  catch (error) { return linkFailure(error); }
}
/** Exclusive create in the lock path itself, for filesystems that cannot hard-link. */
function createInPlaceSync(ctx: LockContext<FileLockSyncFilesystem>): FileIdentity | undefined {
  const { lockPath, filesystem } = ctx;
  let descriptor: number;
  try { descriptor = filesystem.openSync(lockPath, "wx", 0o600); }
  catch (error) { return fallbackIf({ error, matches: isContended, fallback: undefined }); }
  let identity: FileIdentity;
  try {
    identity = filesystem.fstatSync(descriptor);
    // An unidentifiable lock would wedge writers until stale timeout; clean a failed creation
    // only while its inode still matches, rather than deleting a replacement owner.
    writeOwnershipSync(ctx, descriptor);
  } catch (error) {
    try { if (sameFile(filesystem.fstatSync(descriptor), filesystem.statSync(lockPath))) filesystem.rmSync(lockPath, { force: true }); } catch { /* preserve creation failure */ }
    throw error;
  } finally { filesystem.closeSync(descriptor); }
  return identity;
}
/** Exclusive create; undefined means another owner holds the path. The holder is complete before the
 * lock path appears: an unidentifiable lock would wedge writers until stale timeout, and a failed write
 * now only discards the private temp file, never a path another owner may have taken. */
function tryCreateSync(ctx: LockContext<FileLockSyncFilesystem>): FileIdentity | undefined {
  const { filesystem } = ctx;
  const holderPath = holderFilePath(ctx);
  const descriptor = filesystem.openSync(holderPath, "wx", 0o600);
  let outcome: LinkOutcome, identity: FileIdentity;
  try {
    identity = filesystem.fstatSync(descriptor);
    writeOwnershipSync(ctx, descriptor);
    outcome = linkHolderSync(ctx, holderPath);
  } finally { filesystem.closeSync(descriptor); discardHolderFileSync(filesystem, holderPath); }
  if (outcome === "unsupported") return createInPlaceSync(ctx);
  return outcome === "linked" ? identity : undefined;
}
/** Removes temp holders a crashed attempt left beside the lock; never this attempt's own file. */
function sweepOrphanHoldersSync(ctx: LockContext<FileLockSyncFilesystem>): void {
  const { lockPath, filesystem, s } = ctx;
  let names: string[];
  try { names = filesystem.readdirSync(path.dirname(lockPath)); }
  catch { /* housekeeping only: a vanished file or unreadable directory must not block acquiring */ return; }
  for (const file of holderCandidates(names, ctx)) {
    try {
      if (holderOrphaned(filesystem.statSync(file).mtimeMs, s)) filesystem.rmSync(file, { force: true });
    } catch (error) { if (errorCodeOf({ error }) !== "ENOENT") return; }
  }
}
function removeIfStaleSync(observed: LockSnapshot, { lockPath, filesystem, s, options }: LockContext<FileLockSyncFilesystem>): void {
  const current = inspectSync(lockPath, filesystem);
  if (!current || !stale(observed, current, s)) return;
  const last = filesystem.statSync(lockPath, { throwIfNoEntry: false });
  if (!last || !sameStat(last, current)) return;
  try { filesystem.rmSync(lockPath, { force: true }); options.onStaleLockRemoved?.({ holder: current.holder }); } catch (error) { rethrowUnlessMissing(error); }
}
function acquireSync(ctx: LockContext<FileLockSyncFilesystem>, start: number, sleep: (required: { durationMs: number }) => void): FileIdentity {
  sweepOrphanHoldersSync(ctx);
  for (;;) {
    const identity = tryCreateSync(ctx);
    if (identity) return identity;
    const observed = inspectSync(ctx.lockPath, ctx.filesystem);
    if (observed) removeIfStaleSync(observed, ctx);
    // Every contention path, including repeated stale breaks and release races, is bounded.
    checkTimeout(ctx.lockPath, observed?.holder, start, ctx.s, ctx.options);
    sleep({ durationMs: ctx.s.pollMs });
  }
}
function runHeldSync<T>({ lockPath, raw, filesystem, options }: LockContext<FileLockSyncFilesystem>, identity: FileIdentity, run: (lock: HeldFileLockSync) => T): T {
  const held = () => ownsSnapshot(inspectSync(lockPath, filesystem), raw, identity);
  let completed = false;
  try {
    const value = run({ lockPath, assertHeld: (_required) => { if (!held()) throw new FileLockLostError({ lockPath }, messagesOption(options)); } });
    completed = true; return value;
  } finally {
    try { if (held()) filesystem.rmSync(lockPath, { force: true }); } catch (error) { rethrowReleaseError(error, completed, options); }
  }
}
const waitCell = new Int32Array(new SharedArrayBuffer(4));
/** Synchronous read-modify-write guard. Durable stores pass their former 5s/30s/10ms values.
 * Release never evicts a later owner, even when the old owner reaches finally after a steal. */
export function withFileLockSync<T>(
  { lockPath, run }: { lockPath: string; run: (lock: HeldFileLockSync) => T },
  options: Omit<FileLockOptions, "sleep"> & { sleep?: (required: { durationMs: number }) => void; filesystem?: FileLockSyncFilesystem } = {},
): T {
  const filesystem = options.filesystem ?? fs, s = settings(options), start = s.monotonicMs(), raw = ownership(s, options);
  if (options.createParent) filesystem.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const ctx = { lockPath, raw, filesystem, s, options };
  const identity = acquireSync(ctx, start, options.sleep ?? (({ durationMs }) => { Atomics.wait(waitCell, 0, 0, durationMs); }));
  return runHeldSync(ctx, identity, run);
}
async function discardHolderFileAsync(filesystem: FileLockAsyncFilesystem, holderPath: string): Promise<void> {
  try { await filesystem.rm(holderPath, { force: true }); } catch { /* the temp file is not the lock; preserve the creation outcome */ }
}
async function linkHolderAsync({ lockPath, filesystem }: LockContext<FileLockAsyncFilesystem>, holderPath: string): Promise<LinkOutcome> {
  try { await filesystem.link(holderPath, lockPath); return "linked"; }
  catch (error) { return linkFailure(error); }
}
/** Exclusive create in the lock path itself, for filesystems that cannot hard-link. */
async function createInPlaceAsync(ctx: LockContext<FileLockAsyncFilesystem>): Promise<FileIdentity | undefined> {
  const { lockPath, filesystem } = ctx;
  let handle: Awaited<ReturnType<FileLockAsyncFilesystem["open"]>>;
  try { handle = await filesystem.open(lockPath, "wx", 0o600); }
  catch (error) { return fallbackIf({ error, matches: isContended, fallback: undefined }); }
  let identity: FileIdentity;
  try { identity = await handle.stat(); await handle.writeFile(ctx.raw, "utf8"); }
  catch (error) {
    try { const current = await inspectAsync(lockPath, filesystem); if (current && sameFile(await handle.stat(), current)) await filesystem.rm(lockPath, { force: true }); } catch { /* preserve creation failure */ }
    throw error;
  } finally { await handle.close(); }
  return identity;
}
/** Exclusive create; undefined means another owner holds the path. Same temp-file-then-link contract as the sync path. */
async function tryCreateAsync(ctx: LockContext<FileLockAsyncFilesystem>): Promise<FileIdentity | undefined> {
  const holderPath = holderFilePath(ctx);
  const handle = await ctx.filesystem.open(holderPath, "wx", 0o600);
  let outcome: LinkOutcome, identity: FileIdentity;
  try {
    identity = await handle.stat();
    await handle.writeFile(ctx.raw, "utf8");
    outcome = await linkHolderAsync(ctx, holderPath);
  } finally { await handle.close(); await discardHolderFileAsync(ctx.filesystem, holderPath); }
  if (outcome === "unsupported") return createInPlaceAsync(ctx);
  return outcome === "linked" ? identity : undefined;
}
/** Removes temp holders a crashed attempt left beside the lock; never this attempt's own file. */
async function sweepOrphanHoldersAsync(ctx: LockContext<FileLockAsyncFilesystem>): Promise<void> {
  const { lockPath, filesystem, s } = ctx;
  let names: string[];
  try { names = await filesystem.readdir(path.dirname(lockPath)); }
  catch { /* housekeeping only: a vanished file or unreadable directory must not block acquiring */ return; }
  for (const file of holderCandidates(names, ctx)) {
    try {
      if (holderOrphaned((await filesystem.stat(file)).mtimeMs, s)) await filesystem.rm(file, { force: true });
    } catch (error) { if (errorCodeOf({ error }) !== "ENOENT") return; }
  }
}
async function removeIfStaleAsync(observed: LockSnapshot, { lockPath, filesystem, s, options }: LockContext<FileLockAsyncFilesystem>): Promise<void> {
  const current = await inspectAsync(lockPath, filesystem);
  if (!current || !stale(observed, current, s)) return;
  const last = await inspectAsync(lockPath, filesystem);
  if (!last || !unchanged(current, last)) return;
  // Reading a descriptor pins an inode, not the pathname. Re-stat the pathname after the
  // final descriptor closes, so replacement during awaited inspection cannot be stolen.
  try {
    if (!sameStat(await filesystem.stat(lockPath), last)) return;
    await filesystem.rm(lockPath, { force: true }); options.onStaleLockRemoved?.({ holder: current.holder });
  } catch (error) { rethrowUnlessMissing(error); }
}
async function acquireAsync(ctx: LockContext<FileLockAsyncFilesystem>, start: number, sleep: (required: { durationMs: number }) => void | Promise<void>): Promise<FileIdentity> {
  await sweepOrphanHoldersAsync(ctx);
  for (;;) {
    const identity = await tryCreateAsync(ctx);
    if (identity) return identity;
    const observed = await inspectAsync(ctx.lockPath, ctx.filesystem);
    if (observed) await removeIfStaleAsync(observed, ctx);
    checkTimeout(ctx.lockPath, observed?.holder, start, ctx.s, ctx.options);
    await sleep({ durationMs: ctx.s.pollMs });
  }
}
async function runHeldAsync<T>({ lockPath, raw, filesystem, options }: LockContext<FileLockAsyncFilesystem>, identity: FileIdentity, run: (lock: HeldFileLock) => Promise<T> | T): Promise<T> {
  const held = async () => ownsSnapshot(await inspectAsync(lockPath, filesystem), raw, identity);
  let completed = false;
  try {
    const value = await run({ lockPath, assertHeld: async (_required) => { if (!await held()) throw new FileLockLostError({ lockPath }, messagesOption(options)); } });
    completed = true; return value;
  } finally {
    try { if (await held()) await filesystem.rm(lockPath, { force: true }); } catch (error) { rethrowReleaseError(error, completed, options); }
  }
}
/** Async adapter of the same stale and ownership policy; polling yields to other writers. */
export async function withFileLock<T>(
  { lockPath, run }: { lockPath: string; run: (lock: HeldFileLock) => Promise<T> | T },
  options: FileLockOptions & { filesystem?: FileLockAsyncFilesystem } = {},
): Promise<T> {
  const filesystem = options.filesystem ?? asyncFs, s = settings(options), start = s.monotonicMs(), raw = ownership(s, options);
  if (options.createParent) await filesystem.mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const ctx = { lockPath, raw, filesystem, s, options };
  const identity = await acquireAsync(ctx, start, options.sleep ?? (({ durationMs }) => new Promise<void>(resolve => setTimeout(resolve, durationMs))));
  return runHeldAsync(ctx, identity, run);
}
