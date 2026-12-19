import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { writeJsonFileAtomicAsync } from './atomic-write.js';
import { withFileLock } from './file-lock.js';
import { fallbackIfMissing } from './errno.js';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Maintain the host's bare ID-to-alias map, including reservations for retired directories. */
export function openDirectoryAliasIndex({ file, isId }: { file: string; isId(id: string): boolean }) {
  async function read(): Promise<Readonly<Record<string, string>>> {
    const aliases: unknown = await readAliasFile(file);
    if (typeof aliases !== 'object' || aliases === null || Array.isArray(aliases)) throw new Error('Invalid directory aliases');
    const entries = Object.entries(aliases);
    const slugs = new Set<string>();
    for (const [id, slug] of entries) {
      // Corrupt or duplicate aliases would make bookmarks ambiguous; preserve the source for repair.
      if (!isId(id) || typeof slug !== 'string' || !slugPattern.test(slug) || slugs.has(slug)) {
        throw new Error('Invalid directory alias entry');
      }
      slugs.add(slug);
    }
    return Object.freeze(Object.fromEntries(entries));
  }

  async function reserve(entries: readonly { id: string; base: string }[]): Promise<Readonly<Record<string, string>>> {
    return withFileLock({ lockPath: `${file}.lock`, run: async lock => {
      const current = await read();
      const next = appendReservations(current, entries, isId);
      if (Object.keys(next).length === Object.keys(current).length) return current;
      await lock.assertHeld({});
      await writeJsonFileAtomicAsync({ filePath: file, data: next }, { refuseSymlink: true });
      return Object.freeze(next);
    } });
  }
  return { read, reserve };
}

async function readAliasFile(file: string): Promise<unknown> {
  // A swapped symlink or special file cannot stand in for the host-owned index.
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw new Error('No safe alias index open flags');
  try {
    const descriptor = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await descriptor.stat()).isFile()) throw new Error('Invalid directory alias index file');
      return JSON.parse(await descriptor.readFile('utf8'));
    } finally {
      await descriptor.close();
    }
  } catch (error) {
    return fallbackIfMissing({ error, fallback: {} });
  }
}

function appendReservations(
  current: Readonly<Record<string, string>>,
  entries: readonly { id: string; base: string }[],
  isId: (id: string) => boolean,
): Record<string, string> {
  const aliases = new Map(Object.entries(current));
  const used = new Set(aliases.values());
  for (const { id, base } of entries) {
    if (!isId(id) || !slugPattern.test(base)) throw new Error('Invalid directory alias reservation');
    if (aliases.has(id)) continue;
    let slug = base;
    for (let suffix = 2; used.has(slug); suffix++) slug = `${base}-${suffix}`;
    used.add(slug);
    aliases.set(id, slug);
  }
  return Object.fromEntries(aliases);
}
