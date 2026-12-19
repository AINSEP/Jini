import { constants, type BigIntStats } from 'node:fs';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { createPackagePathsModule, PackagePathViolation } from '../lifecycle/package-paths.js';
import { readBoundedBytes, TEXT_OPEN_FLAGS } from '../lifecycle/bounded-read.js';
import { readAdminSurfaceFile, type LoadedAdminSurface } from './contribution.js';

const missingCodes: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'EISDIR', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE', 'ERR_ENCODING_INVALID_ENCODED_DATA']);
class Missing extends Error {}
class TooLarge extends Error {}

async function pinnedRoot(root: string) {
  if (!path.isAbsolute(root) || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw new Missing();
  const canonical = await filesystem.realpath(root);
  const parent = await filesystem.realpath(path.dirname(root));
  if (!path.basename(root) || canonical !== path.join(parent, path.basename(root))) throw new Missing();
  return canonical;
}

async function inspect(root: string, filename: string) {
  const paths = createPackagePathsModule({ filesystem });
  const normalized = paths.normalizePackageEntryPath(filename);
  const canonical = await pinnedRoot(root);
  const absolute = await paths.assertContainedOnDisk(canonical, normalized);
  let current = canonical;
  for (const segment of normalized.split('/').slice(0, -1)) {
    current = path.join(current, segment);
    if ((await filesystem.lstat(current)).isSymbolicLink()) throw new Missing();
  }
  const expected = await filesystem.lstat(absolute, { bigint: true });
  if (!expected.isFile() || !expected.ino) throw new Missing();
  return { absolute, expected };
}

function verify(expected: BigIntStats, actual: BigIntStats, maxBytes: number) {
  if (!actual.isFile() || actual.ino !== expected.ino || actual.dev !== expected.dev) throw new Missing();
  if (actual.size > maxBytes) throw new TooLarge();
  if (actual.size !== expected.size || actual.ctimeNs !== expected.ctimeNs || actual.mtimeNs !== expected.mtimeNs) throw new Missing();
}

async function installedText(root: string, filename: string, maxBytes: number) {
  const { absolute, expected } = await inspect(root, filename);
  const handle = await filesystem.open(absolute, TEXT_OPEN_FLAGS);
  try {
    verify(expected, await handle.stat({ bigint: true }), maxBytes);
    const bytes = await readBoundedBytes(handle, Number(expected.size));
    if (bytes.length > maxBytes) throw new TooLarge();
    verify(expected, await handle.stat({ bigint: true }), maxBytes);
    verify(expected, await filesystem.lstat(absolute, { bigint: true }), maxBytes);
    if (BigInt(bytes.length) !== expected.size) throw new Missing();
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}

/** The host must hold the admitted installation and its ancestors stable throughout this read.
 * A virtual plugin requires a separate registry reader. Never retry a disk refusal there.
 */
export async function readInstalledAdminSurfaceFile({ surface, path, maxBytes }: {
  surface: LoadedAdminSurface; path: string; maxBytes: number;
}): Promise<Awaited<ReturnType<typeof readAdminSurfaceFile>> | { ok: false; reason: 'not-found' | 'too-large' }> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid surface byte limit');
  try {
    return await readAdminSurfaceFile({ surface, path,
      readFile: ({ plugin, filename }) => installedText(plugin.packageRoot, filename, maxBytes) });
  } catch (error) {
    if (error instanceof TooLarge) return { ok: false, reason: 'too-large' };
    const code = (error as NodeJS.ErrnoException)?.code;
    if (error instanceof Missing || error instanceof PackagePathViolation || missingCodes.has(code ?? '')) {
      return { ok: false, reason: 'not-found' };
    }
    throw new Error('Installed surface read failed');
  }
}
