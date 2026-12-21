import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, watch } from 'node:fs';
import { link, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseConnectorFile, previewServerFile, type ConnectorServerFile } from '../catalog/connector-file.js';
import { ConnectorError } from '../core/errors.js';
import type { ConnectorFolderPort, ConnectorFolderRow } from '../ports/index.js';

function failedRow(file: string, cause: unknown): ConnectorFolderRow {
  // Parsed connector errors already have user-facing details. Filesystem exceptions remain host diagnostics.
  if (cause instanceof ConnectorError) return { file, code: cause.code, message: cause.message };
  return { file, code: 'CONNECTOR_FILE_READ_FAILED', message: `Could not read connector file "${file}"` };
}

function loadFile(folder: string, file: string): ConnectorFolderRow[] {
  try {
    return parseConnectorFile(readFileSync(join(folder, file), 'utf8')).map(({ listing }) => ({ file, listing }));
  } catch (cause) {
    return [failedRow(file, cause)];
  }
}

function scan(folder: string): ConnectorFolderRow[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name).sort()
      .flatMap((file) => loadFile(folder, file));
  } catch (cause) {
    return [failedRow(folder, cause)];
  }
}

function watchFolder(folder: string, schedule: (event: string, file: string | null) => void) {
  try {
    return watch(folder, { persistent: false }, schedule);
  } catch (cause) {
    throw new ConnectorError({
      code: 'CONNECTOR_FOLDER_WATCH_FAILED',
      message: `Could not watch connector folder "${folder}" for changes`,
      cause,
    });
  }
}

/** Open a live folder. Call close when the host is finished with it. */
export function createConnectorFolder(folder: string, debounceMs = 50): ConnectorFolderPort & { close(): void } {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rows: readonly ConnectorFolderRow[] = [];
  const publish = (next: readonly ConnectorFolderRow[]) => {
    rows = next;
    for (const notify of listeners) notify();
  };
  const schedule = (_event: string, file: string | null) => {
    // Temporary writes are ignored. A missing filename requires a complete rescan.
    if (file !== null && !file.endsWith('.json')) return;
    clearTimeout(timer);
    timer = setTimeout(() => publish(scan(folder)), debounceMs);
  };
  const watcher = watchFolder(folder, schedule);
  watcher.on('error', () => publish([...rows, {
    file: folder,
    code: 'CONNECTOR_FOLDER_WATCH_FAILED',
    message: `Could not watch connector folder "${folder}" for changes`,
  }]));
  rows = scan(folder);
  return {
    list: () => rows,
    subscribe(notify) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    close() {
      watcher.close();
      clearTimeout(timer);
      listeners.clear();
    },
  };
}

/** Atomically publish a fully written server.json with a unique name. */
export async function writeConnectorFile(folder: string, input: ConnectorServerFile): Promise<string> {
  const { server } = previewServerFile(input);
  const slug = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'connector';
  const file = join(folder, `${slug}-${randomUUID()}.json`);
  const temporary = `${file}.tmp`;
  try {
    await mkdir(folder, { recursive: true });
    const handle = await open(temporary, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(JSON.stringify(server, null, 2) + '\n');
      } finally {
        await handle.close();
      }
      // A hard link publishes atomically and cannot overwrite an existing connector.
      await link(temporary, file);
    } finally {
      // Cleanup must not turn a published connector into a failed save that can be retried.
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    return file;
  } catch (cause) {
    throw new ConnectorError({
      code: 'CONNECTOR_FILE_WRITE_FAILED',
      message: `Could not save connector "${server.name}" into "${folder}"`,
      cause,
    });
  }
}
