/**
 * @file The crashes waiting beside a trace file. Every call is synchronous: the writer runs inside a
 * crash handler, which has only until it returns.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseCrashRecord, type CrashRecord, type ParsedCrash } from './crash-record.js';

/** An app that crashes at every start must not fill the disk. The first ones are kept. */
export const MAX_WAITING_CRASHES = 20;
const MAX_FILE_BYTES = 512 * 1_024;
/** A temporary file this old belongs to a write that will never finish. */
const ABANDONED_AFTER_MS = 10 * 60_000;

class CrashLimitError extends RangeError {
  readonly code = 'sqlite_trace_crash_limit' as const;

  constructor() {
    super(`SQLite trace already has ${MAX_WAITING_CRASHES} crashes waiting to be imported.`);
  }
}

class DamagedCrashRecord extends Error {
  readonly code = 'sqlite_trace_crash_damaged';

  constructor() {
    super('A saved crash record could not be imported because its file was invalid.');
  }
}

type CrashDiagnostic = (input: { error: unknown }) => void;

export interface WaitingCrash { readonly file: string; readonly record: CrashRecord }

/** A trace held only in memory has no place beside it. */
export function crashDirectory(tracePath: string): string | undefined {
  return tracePath === ':memory:' ? undefined : `${resolve(tracePath)}.crashes`;
}

/** One name per crash in one set of tags, so writing it again replaces it. */
export function crashFileName({ tags, crashId }: Pick<CrashRecord, 'tags' | 'crashId'>): string {
  const hash = createHash('sha256').update(JSON.stringify([tags.app, tags.scenario, tags.commit, crashId])).digest('hex');
  return `${hash.slice(0, 32)}.json`;
}

function names(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** A temporary file, flushed to disk, then renamed. */
function writeThenRename(target: string, text: string): void {
  // Unique per write: two writes of one crash in one process must not share it.
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  const file = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(file, text);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** A recursive mkdir can answer ENOENT on a read-only disk; a plain one names the real cause. */
function ensureDirectory(directory: string): void {
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    mkdirSync(directory, { mode: 0o700 });
  }
}

/** Written whole or not at all. */
export function writeCrashFile({ directory, name, text }: { directory: string; name: string; text: string }): void {
  ensureDirectory(directory);
  const waiting = names(directory).filter(entry => entry.endsWith('.json'));
  if (!waiting.includes(name) && waiting.length >= MAX_WAITING_CRASHES) throw new CrashLimitError();
  writeThenRename(join(directory, name), text);
}

/** Only a plain file: a link would read some other file, and a pipe would block the start. */
function readCrashFile(file: string): ParsedCrash {
  const found = lstatSync(file);
  if (!found.isFile() || found.size > MAX_FILE_BYTES) return { kind: 'damaged' };
  return parseCrashRecord(readFileSync(file, 'utf8'));
}

function abandoned(file: string): boolean {
  return Date.now() - lstatSync(file).mtimeMs > ABANDONED_AFTER_MS;
}

function removeAbandoned(file: string): void {
  if (abandoned(file)) rmSync(file, { force: true });
}

/** A damaged file is removed, so it neither blocks later ones nor counts toward the limit. */
function waitingCrash(file: string, damaged: CrashDiagnostic): WaitingCrash | undefined {
  if (file.endsWith('.tmp')) removeAbandoned(file);
  if (!file.endsWith('.json')) return undefined;
  const parsed = readCrashFile(file);
  if (parsed.kind === 'damaged') {
    damaged({ error: new DamagedCrashRecord() });
    rmSync(file, { force: true });
  }
  return parsed.kind === 'record' ? { file, record: parsed.record } : undefined;
}

/** Whether an import has anything to look at. */
export function hasCrashFiles(directory: string): boolean {
  return names(directory).some(name => name.endsWith('.json') || name.endsWith('.tmp'));
}

/** A file that cannot be removed is reported, so the rest are still removed. */
export function removeCrashFile(file: string, report: (input: { error: unknown }) => void): void {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    report({ error });
  }
}

/** One file that cannot be read is reported and left; the rest are still returned. */
export function readWaitingCrashes(directory: string, report: CrashDiagnostic, damaged: CrashDiagnostic = report): WaitingCrash[] {
  return names(directory).flatMap(name => {
    try {
      const crash = waitingCrash(join(directory, name), damaged);
      return crash === undefined ? [] : [crash];
    } catch (error) {
      // Another importer may have removed it since the folder was listed.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') report({ error });
      return [];
    }
  });
}

/** A crash still being saved stays, in any clear: its writer is about to rename it, so it belongs after
 * the clear. With `before`, a waiting crash from that time or later stays too; anything else goes. */
function keptByClear(file: string, before: number | undefined): boolean {
  try {
    if (file.endsWith('.tmp')) return !abandoned(file);
    if (before === undefined || !file.endsWith('.json')) return false;
    const parsed = readCrashFile(file);
    return parsed.kind === 'newer' || (parsed.kind === 'record' && parsed.record.at >= before);
  } catch {
    // Removing it is right both for a file that cannot be read and for one already gone.
    return false;
  }
}

export function removeCrashFiles(directory: string, before: number | undefined, report: (input: { error: unknown }) => void): void {
  for (const name of names(directory)) {
    const file = join(directory, name);
    if (!keptByClear(file, before)) removeCrashFile(file, report);
  }
}
