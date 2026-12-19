import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';

const MAX_RESULTS = 32;
const RETAINED_CHARS = 32_000_000;
const IDLE_MS = 30 * 60_000;
const WRITE_CHARS = 64 * 1024;
const logger = createConsoleLogger({ prefix: 'mcp' });
const cleanup = (work: () => void) => orFallbackSync({ work, fallback: undefined, step: 'Release catalog continuation' }, {
  observe: ({ error, step }) => logger.warn({ message: step }, { error }),
});

export type ResultScope = object | string;
export type PageText = Pick<string, 'length' | 'slice'>;
type CatalogEntry = { scope: ResultScope; text: PageText; dispose: () => void; idle: NodeJS.Timeout };

/** Catalog continuations share the caller's paging scope and have a separate retention budget. */
export function createCatalogResultStorage(generateId: () => string) {
  const entries = new Map<string, CatalogEntry>();
  let storedChars = 0;
  function remove(id: string, entry: CatalogEntry) {
    entries.delete(id);
    storedChars -= entry.text.length;
    clearTimeout(entry.idle);
    cleanup(entry.dispose);
  }

  return {
    save(scope: ResultScope, text: string) {
      const id = generateId();
      const file = saveText(text);
      const entry: CatalogEntry = { ...file, scope, idle: setTimeout(() => remove(id, entry), IDLE_MS).unref() };
      const previous = entries.get(id);
      // Test and host ID generators may reuse IDs. Release the previous backing file before replacing it.
      if (previous !== undefined) remove(id, previous);
      entries.set(id, entry);
      storedChars += text.length;
      // Keep one complete result even when it exceeds the retention target by itself.
      while (entries.size > MAX_RESULTS || (entries.size > 1 && storedChars > RETAINED_CHARS)) {
        const [oldestId, oldest] = entries.entries().next().value!;
        remove(oldestId, oldest);
      }
      return id;
    },
    read(scope: ResultScope, id: string) {
      const entry = entries.get(id);
      // A rejected read must neither expose nor refresh another caller's continuation.
      if (entry === undefined || entry.scope !== scope) return undefined;
      entries.delete(id);
      entries.set(id, entry);
      entry.idle.refresh();
      return entry.text;
    },
    clear() {
      for (const [id, entry] of entries) remove(id, entry);
    },
  };
}

function saveText(text: string): { text: PageText; dispose: () => void } {
  const directory = mkdtempSync(join(tmpdir(), 'jini-mcp-catalog-'));
  const removeDirectory = () => rmSync(directory, { recursive: true, force: true });
  const length = text.length;
  let descriptor: number | undefined;
  try {
    const fd = openSync(join(directory, 'result'), 'wx+', 0o600);
    descriptor = fd;
    // POSIX allows us to remove the name immediately, so abrupt process exit releases the data too.
    if (process.platform !== 'win32') removeDirectory();
    // UTF-16LE gives direct access by cursor offset and preserves the exact original code units.
    for (let start = 0; start < length; start += WRITE_CHARS) {
      writeFileSync(fd, Buffer.from(text.slice(start, start + WRITE_CHARS), 'utf16le'));
    }
    return {
      text: { length, slice: (start = 0, end = length) => readText(fd, start, end) },
      dispose: () => {
        try { closeSync(fd); } finally { removeDirectory(); }
      },
    };
  } catch (error) {
    // Roll back partially written results before reporting a failed save.
    if (descriptor !== undefined) cleanup(() => closeSync(descriptor!));
    cleanup(removeDirectory);
    throw error;
  }
}

function readText(fd: number, start: number, end: number): string {
  const buffer = Buffer.alloc((end - start) * 2);
  let read = 0;
  while (read < buffer.length) {
    const bytes = readSync(fd, buffer, read, buffer.length - read, start * 2 + read);
    // A truncated backing file is an I/O failure. Returning a partial page would corrupt reconstruction.
    if (bytes === 0) throw new Error('Catalog continuation ended before the requested page.');
    read += bytes;
  }
  return buffer.toString('utf16le');
}
