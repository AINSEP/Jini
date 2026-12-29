/** The installed-package walk shared by full indexing and identity admission. Reusing this
 * traversal preserves the same digest grammar, memory-folder exclusion and containment checks. */
import path from 'node:path';
import { createPersistentStateModule } from './persistent-state.js';
import { createPackagePathsModule } from './package-paths.js';
import type { AgentPluginLifecyclePorts } from './ports.js';

export const INSTALLED_PLUGIN_DIGEST_PATTERN = /^[a-f0-9]{64}$/;

/** Whether a workspace directory name can be a plugin's folder. */
export function isPluginFolderName(name: string): boolean {
  return /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/.test(name) && name.length <= 64;
}

export interface InstalledPackageRoot {
  readonly localId: string;
  readonly archiveDigest: string;
  readonly packageRoot: string;
}

/** Which plugin folders to read. A folder left out is not read at all. */
export interface InstalledRootsFilter {
  readonly pluginId?: string | undefined;
  readonly include?: ((pluginId: string) => boolean) | undefined;
  /** Throw when a store cannot be read ({@link isUnreadableFault}) instead of leaving it out, for a
   * caller that needs the complete list. */
  readonly strict?: boolean | undefined;
}

/** File system codes that say what is on disk; the same read would give the same answer again. */
const SETTLED_DAMAGE_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP', 'ENAMETOOLONG']);

/** A file system fault (I/O, open-file limit, permissions) that hides what is on disk, as opposed
 * to content that is known to be missing or malformed. */
export function isUnreadableFault(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : '';
  return /^E[A-Z0-9]+$/.test(code) && !SETTLED_DAMAGE_CODES.has(code);
}

/** Enumerates contained installed revisions (of one plugin when `pluginId` is given, or of those
 * `include` accepts, reading no other plugin's folder); missing stores are empty. A corrupt slot is
 * isolated, matching the full installed-plugin index's existing recovery contract.
 * @complexity O(d) directory/containment operations for d revisions; no executable imports.
 */
export async function listInstalledPackageRoots(
  { ports, workspaceRoot }: { ports: AgentPluginLifecyclePorts; workspaceRoot: string },
  filter: InstalledRootsFilter = {},
): Promise<readonly InstalledPackageRoot[]> {
  const effects: RevisionEffects = {
    readdir: ports.filesystem.readdir.bind(ports.filesystem),
    assertOwnedPath: createPersistentStateModule(ports).assertOwnedPath,
    assertContainedOnDisk: createPackagePathsModule(ports).assertContainedOnDisk,
  };
  if (filter.pluginId !== undefined) {
    return listNamedPluginRevisions({ ports, effects, workspaceRoot, localId: filter.pluginId, filter });
  }
  let folders;
  try { folders = await effects.readdir(workspaceRoot, { withFileTypes: true }); }
  catch (error) {
    if (isEnoent(error)) return [];
    throw error;
  }
  const roots: InstalledPackageRoot[] = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !isPluginFolderName(folder.name) || filter.include?.(folder.name) === false) continue;
    roots.push(...await listFolderRevisions({ effects, workspaceRoot, localId: folder.name, strict: filter.strict === true }));
  }
  return roots;
}

async function listNamedPluginRevisions({ ports, effects, workspaceRoot, localId, filter }: {
  ports: AgentPluginLifecyclePorts; effects: RevisionEffects; workspaceRoot: string; localId: string; filter: InstalledRootsFilter;
}): Promise<readonly InstalledPackageRoot[]> {
  if (!isPluginFolderName(localId) || filter.include?.(localId) === false) return [];
  try {
    // Match the full walk's directory-entry check without enumerating unrelated folders.
    if (!(await ports.filesystem.lstat(path.join(workspaceRoot, localId))).isDirectory()) return [];
  } catch (error) {
    if (isEnoent(error)) return [];
    throw error;
  }
  return listFolderRevisions({ effects, workspaceRoot, localId, strict: filter.strict === true });
}

interface RevisionEffects {
  readonly readdir: AgentPluginLifecyclePorts['filesystem']['readdir'];
  readonly assertOwnedPath: ReturnType<typeof createPersistentStateModule>['assertOwnedPath'];
  readonly assertContainedOnDisk: ReturnType<typeof createPackagePathsModule>['assertContainedOnDisk'];
}

/** One plugin folder's contained digest revisions; a folder with no owned package store has none. */
async function listFolderRevisions(
  { effects, workspaceRoot, localId, strict }: { readonly effects: RevisionEffects; readonly workspaceRoot: string; readonly localId: string; readonly strict: boolean },
): Promise<InstalledPackageRoot[]> {
  const packagesDir = path.join(workspaceRoot, localId, 'package', 'sha256');
  let entries;
  try {
    await effects.assertOwnedPath({ workspaceRoot, entryPath: path.relative(workspaceRoot, packagesDir) });
    entries = await effects.readdir(packagesDir, { withFileTypes: true });
  } catch (error) { return leftOut(error, strict); }
  const roots: InstalledPackageRoot[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !INSTALLED_PLUGIN_DIGEST_PATTERN.test(entry.name)) continue;
    try {
      const packageRoot = await effects.assertContainedOnDisk(workspaceRoot, path.relative(workspaceRoot, path.join(packagesDir, entry.name)));
      roots.push({ localId, archiveDigest: entry.name, packageRoot });
    } catch (error) {
      // One corrupt package never hides another plugin. Memory-only folders are not installs.
      leftOut(error, strict);
    }
  }
  return roots;
}

/** The empty answer for a store that is skipped; a strict caller gets an unreadable fault instead. */
function leftOut(error: unknown, strict: boolean): never[] {
  if (strict && isUnreadableFault(error)) throw error;
  return [];
}

/** Only a genuinely missing store is empty; other filesystem faults propagate unchanged. */
function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "ENOENT";
}
