import { chmod, mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { archiveEntries, type ArchiveEntry } from './archive.js';
import { damagedArchive, ReleaseInstallError, unsafeArchive as refuse } from './errors.js';
import { writeAll } from './files.js';

/** The most entries an archive may hold, and the most bytes its files may write once unpacked. */
export type UnpackLimits = { entries: number; bytes: number };

export type UnpackRequest = {
  archive: string;
  /** An empty folder; the contents of the archive's top folder are written straight into it. */
  target: string;
  /** The one top folder every entry must sit in. */
  root: string;
  /** The program's name inside the top folder: the only file written executable, and only when
   * `runnable`. It must be present. */
  executable: string;
  /** Whether that file is the program, the only one written executable. */
  runnable: boolean;
  signal: AbortSignal;
  limits: UnpackLimits;
};

type Item = { kind: 'file' | 'directory'; relative: string };

/**
 * Unpack a verified release archive, one entry at a time. Every name must be a plain relative path inside the
 * expected top folder: no absolute paths, drive letters, backslashes, `.` or `..` segments, duplicates or names that
 * differ only by case. Symlinks and devices are refused. The entry count is capped, and so are the
 * bytes actually written (not the sizes the headers claim). Archive permissions are ignored: files get 0644 and only a
 * runnable program gets 0755. Directories are created as needed; nothing outside `target` is touched.
 */
export async function unpack(request: UnpackRequest) {
  try { await unpackEntries(request); }
  catch (error) { throw request.signal.aborted ? request.signal.reason : damaged(error); }
}

/**
 * zlib reports broken compressed data as a Z_* error. Preserve filesystem and validation errors.
 */
function damaged(error: unknown) {
  if (error instanceof ReleaseInstallError || !(error instanceof Error)) return error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== undefined && !code.startsWith('Z_')) return error;
  return damagedArchive();
}

async function unpackEntries(request: UnpackRequest) {
  const names = new Map<string, Item>();
  let written = 0;
  let count = 0;
  const source = { path: request.archive, signal: request.signal, maxEntries: request.limits.entries };
  for await (const entry of archiveEntries(source)) {
    request.signal.throwIfAborted();
    if (++count > request.limits.entries) throw refuse('it holds too many files');
    const item = classify(entry, request.root);
    remember(names, item);
    written += await place({ entry, item }, request, request.limits.bytes - written);
  }
  requireFile(names, request);
}

function requireFile(names: Map<string, Item>, { executable, runnable }: UnpackRequest) {
  const found = names.get(fold(executable));
  if (found?.kind === 'file' && found.relative === executable) return;
  throw refuse(runnable ? 'the program is missing' : 'a required file is missing');
}

/** Check the name and return its path inside the top folder. */
function classify({ name, kind }: ArchiveEntry, root: string): Item {
  const segments = segmentsOf(name);
  const relative = segments.slice(1).join('/');
  if (segments[0] !== root || (kind === 'file' && !relative)) throw refuse('a file is outside the expected folder');
  return { kind, relative };
}

// Windows treats these names as devices even with an extension. Refuse portable archives that could address one.
const reservedSegment = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;

function unsafeSegment(segment: string): boolean {
  return segment === '' || /[. ]$/.test(segment) || segment.length > 255 || reservedSegment.test(segment);
}

/** Split a name into plain segments, refusing anything that could point outside the target folder. */
export function segmentsOf(name: string) {
  const plain = !/[\\:\0]/.test(name) && !name.startsWith('/');
  const segments = (name.endsWith('/') ? name.slice(0, -1) : name).split('/');
  if (!plain || segments.some(unsafeSegment)) throw refuse('a file name is not a plain relative path');
  return segments;
}

function fold(path: string) { return path.normalize('NFC').toLowerCase(); }

/**
 * Record an entry and the folders above it. A second entry for the same path, or one that differs only by case or
 * Unicode normalization (which would land on the same file on macOS), is refused. A folder may be named more than
 * once, but never as a file.
 */
function remember(names: Map<string, Item>, item: Item) {
  if (!item.relative) return;
  const parts = item.relative.split('/');
  parts.forEach((_, index) => {
    const relative = parts.slice(0, index + 1).join('/');
    const kind = index === parts.length - 1 ? item.kind : 'directory';
    const prior = names.get(fold(relative));
    if (prior && (prior.relative !== relative || prior.kind !== kind)) throw refuse('two files share a name');
    if (prior && kind === 'file') throw refuse('two files share a name');
    names.set(fold(relative), { kind, relative });
  });
}

type Placement = { entry: ArchiveEntry; item: Item };

/** Create a folder, or stream a file into a new file and return the bytes written. */
async function place({ entry, item }: Placement, request: UnpackRequest, budget: number) {
  const path = join(request.target, item.relative);
  if (item.kind === 'directory') {
    await mkdir(path, { recursive: true, mode: 0o755 });
    return 0;
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o755 });
  const mode = request.runnable && item.relative === request.executable ? 0o755 : 0o644;
  const file = await open(path, 'wx', mode);
  let bytes = 0;
  try {
    for await (const chunk of await entry.stream()) {
      request.signal.throwIfAborted();
      bytes += chunk.length;
      if (bytes > budget) throw refuse('it unpacks to more than ' + Math.round(request.limits.bytes / 1_000_000) + ' MB');
      await writeAll(file, chunk);
    }
  } finally {
    await file.close();
  }
  await chmod(path, mode);
  return bytes;
}
