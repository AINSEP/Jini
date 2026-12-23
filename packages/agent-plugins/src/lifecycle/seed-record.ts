/**
 * What an earlier boot packed and published for each bundled folder, so an unchanged one is not
 * read, hashed and packed again. Only a shortcut: whatever it cannot prove is packed as before.
 *
 * A match needs the same packing options, the same stat stamp of every file in the shipped folder
 * AND in the published copy, and no update journal. ctime is in the stamp because a same-size edit
 * with its mtime put back still moves it. Inside an Electron `.asar` archive stats are synthesised,
 * so nothing matches there unless the host names the build with `sourceVersion`.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { PackAgentPluginDirectoryOptional } from './bundled-source-archive.js';
import { isPluginFolderName } from './installed-package-roots.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import { createAgentPluginUpdateStore } from './update-store.js';

export const BUNDLED_SEED_RECORDS_FILENAME = 'bundled-seed-records.json';

/** Raise when a change to packing or publishing must repack folders whose files did not change. */
const RECORD_FORMAT = 1;
/** Larger trees are not stamped; packing refuses far below this. */
const MAX_STAMPED_ENTRIES = 8192;

export interface SeededRevision {
  readonly pluginId: string;
  readonly archiveDigest: string;
}

interface SeedRecord extends SeededRevision {
  readonly options: string;
  readonly source: string;
  readonly installed: string;
}

/** A hash of names and stats under `root`, or `undefined` when it cannot be taken whole. The root
 *  is followed when it is a link, as packing follows it; entries below are not.
 *  @complexity O(e) stats for e entries; no file content is read. */
async function treeStamp(ports: AgentPluginLifecyclePorts, root: string): Promise<string | undefined> {
  const hash = createHash('sha256');
  const pending = [''];
  try {
    for (let seen = 0; pending.length > 0; seen += 1) {
      if (seen >= MAX_STAMPED_ENTRIES) return undefined;
      const relative = pending.pop()!;
      const target = path.join(root, relative);
      const info = await (relative ? ports.filesystem.lstat(target) : ports.filesystem.stat(target));
      if (info.isDirectory()) {
        hash.update(JSON.stringify([relative]));
        const names = (await ports.filesystem.readdir(target)).sort();
        pending.push(...names.map(name => path.join(relative, String(name))));
      } else {
        hash.update(JSON.stringify([relative, info.size, info.mtimeMs, info.ctimeMs, info.ino]));
      }
    }
  } catch {
    return undefined;
  }
  return hash.digest('hex');
}

/** `app.asar.unpacked` holds real files and does not match. */
function isInsideAsar(sourceDir: string): boolean {
  return sourceDir.split(/[\\/]/).some(segment => segment.toLowerCase().endsWith('.asar'));
}

function sourceStamp(ports: AgentPluginLifecyclePorts, sourceDir: string, sourceVersion: string | undefined): Promise<string | undefined> {
  if (!isInsideAsar(sourceDir)) return treeStamp(ports, sourceDir);
  return Promise.resolve(sourceVersion === undefined ? undefined : 'asar');
}

/** Every packing choice, with object keys in one order. */
function optionsKey(ports: AgentPluginLifecyclePorts, packing: PackAgentPluginDirectoryOptional, sourceVersion: string | undefined): string {
  return JSON.stringify([RECORD_FORMAT, ports.bundledArchiveMagic, sourceVersion ?? null, packing], (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort()) : value);
}

function isSeedRecord(value: unknown): value is SeedRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  const textual = ['pluginId', 'archiveDigest', 'options', 'source', 'installed'].every(key => typeof record[key] === 'string');
  return textual && isPluginFolderName(record.pluginId as string) && /^[0-9a-f]{64}$/.test(record.archiveDigest as string);
}

async function readRecords(ports: AgentPluginLifecyclePorts, filePath: string): Promise<Readonly<Record<string, unknown>>> {
  try {
    const parsed: unknown = JSON.parse(String(await ports.filesystem.readFile(filePath, 'utf8')));
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

interface RecordScope {
  readonly ports: AgentPluginLifecyclePorts;
  readonly workspaceId: string;
}

function installedStamp({ ports, workspaceId }: RecordScope, { pluginId, archiveDigest }: SeededRevision): Promise<string | undefined> {
  return treeStamp(ports, path.join(ports.layout.forWorkspace({ workspaceId }).pluginPackagesDir({ pluginId }), archiveDigest));
}

/** An interrupted update is the install path's to refuse or settle. */
async function hasNoJournal({ ports, workspaceId }: RecordScope, pluginId: string): Promise<boolean> {
  try {
    return await createAgentPluginUpdateStore({ ports, workspaceId, pluginId }).read({}) === undefined;
  } catch {
    return false;
  }
}

async function proven(scope: RecordScope, record: unknown, expected: { readonly options: string; readonly source: string }): Promise<SeedRecord | undefined> {
  if (!isSeedRecord(record) || record.options !== expected.options || record.source !== expected.source) return undefined;
  if (await installedStamp(scope, record) !== record.installed) return undefined;
  return await hasNoJournal(scope, record.pluginId) ? record : undefined;
}

/** One boot's records: `check` each folder, then `save` what was proven or newly published.
 *  `ports.layout` must be the layout this boot publishes into. */
export async function openSeedRecords(scope: RecordScope, optional: { readonly sourceVersion?: string | undefined } = {}) {
  const { ports, workspaceId } = scope;
  const filePath = path.join(ports.layout.forWorkspace({ workspaceId }).root, BUNDLED_SEED_RECORDS_FILENAME);
  const previous = await readRecords(ports, filePath);
  const next: Record<string, SeedRecord> = {};

  /** `match` is the revision that needs no packing. Without one, pack, publish, then `remember`.
   *  The source is stamped before packing, so a change during it repacks next boot. */
  async function check({ dirName, sourceDir, packing }: { readonly dirName: string; readonly sourceDir: string; readonly packing: PackAgentPluginDirectoryOptional }) {
    const options = optionsKey(ports, packing, optional.sourceVersion);
    const source = await sourceStamp(ports, sourceDir, optional.sourceVersion);
    const match = source === undefined ? undefined : await proven(scope, previous[dirName], { options, source });
    if (match) next[dirName] = match;
    async function remember({ pluginId, archiveDigest }: SeededRevision): Promise<void> {
      const installed = await installedStamp(scope, { pluginId, archiveDigest });
      if (source !== undefined && installed !== undefined) next[dirName] = { pluginId, archiveDigest, options, source, installed };
    }
    return { match, remember };
  }

  /** @throws Nothing; an unwritten record only means the next boot packs again. */
  async function save(): Promise<void> {
    if (JSON.stringify(next) === JSON.stringify(previous)) return;
    try {
      await ports.atomicWriter.writeJson({ filePath, data: next }, { fs: ports.filesystem,
        createParent: true, mode: 0o600, platform: ports.process.platform, tempName: () => ports.ids.newId() });
    } catch {
      ports.onEvent?.({ event: 'agent-plugin-seed-record-warning', message: `Bundled seed record '${BUNDLED_SEED_RECORDS_FILENAME}' could not be written; bundled plugins are packed again next start.` });
    }
  }

  return { check, save };
}
