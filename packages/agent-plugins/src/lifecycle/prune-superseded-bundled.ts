/** Removes revisions of bundled plugins that an earlier build published and nothing has touched. */
import path from 'node:path';
import { createBundledSourceArchiveModule } from './bundled-source-archive.js';
import type { PackAgentPluginDirectoryOptional } from './bundled-source-archive.js';
import { listInstalledPackageRoots, type InstalledPackageRoot } from './installed-package-roots.js';
import { createPersistentStateModule } from './persistent-state.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import { createUninstallModule } from './uninstall.js';
import { createAgentPluginUpdateStore } from './update-store.js';

export interface ShippedRevision {
  readonly pluginId: string;
  /** This build's revision: the active one, never removed. */
  readonly archiveDigest: string;
  readonly digestEncoding?: PackAgentPluginDirectoryOptional['digestEncoding'];
}

/**
 * Whether a revision's files still pack to its own folder name. Only the bundled packing produces
 * such a name, so a user-installed archive never does, and neither does a copy an operator edited or
 * added a file to: every file is packed (no host filter), and a link or special file refuses.
 */
async function isUntouchedBundled(ports: AgentPluginLifecyclePorts, root: InstalledPackageRoot, digestEncoding: ShippedRevision['digestEncoding']): Promise<boolean> {
  const packed = await createBundledSourceArchiveModule(ports).packAgentPluginDirectory(root.packageRoot, {
    includeTests: true, symlinkPolicy: 'reject', specialFilePolicy: 'reject', ...(digestEncoding ? { digestEncoding } : {}),
  });
  return packed.sha256 === root.archiveDigest;
}

async function hasUnfinishedUpdate(ports: AgentPluginLifecyclePorts, { workspaceId, pluginId }: { readonly workspaceId: string; readonly pluginId: string }): Promise<boolean> {
  const journal = await createAgentPluginUpdateStore({ ports, workspaceId, pluginId }).read({});
  return journal !== undefined && journal.state !== 'committed';
}

async function pruneOne(ports: AgentPluginLifecyclePorts, root: InstalledPackageRoot, shipped: ShippedRevision): Promise<void> {
  try {
    if (!await isUntouchedBundled(ports, root, shipped.digestEncoding)) return;
    const removal = createUninstallModule(ports);
    const staged = await removal.stageForRemoval(path.dirname(root.packageRoot), root.packageRoot);
    await removal.removeFrozenPackageTree(staged.quarantined);
  } catch {
    ports.onEvent?.({ event: 'agent-plugin-revision-prune-warning', message: `Plugin '${shipped.pluginId}': a superseded revision could not be pruned.` });
  }
}

/**
 * For each shipped plugin, under the workspace identity lock and then its own lock (the order an
 * install takes): removes every other revision that is provably an
 * unchanged bundled one. A plugin with an unfinished update is left whole.
 * @throws Nothing; a fault is reported through `onEvent` and the revision stays.
 */
export async function pruneSupersededBundledRevisions({ ports, workspaceId, shipped }: {
  readonly ports: AgentPluginLifecyclePorts; readonly workspaceId: string; readonly shipped: readonly ShippedRevision[];
}, _optional: Record<string, never> = {}): Promise<void> {
  const workspaceRoot = ports.layout.forWorkspace({ workspaceId }).root;
  for (const revision of shipped) {
    const { pluginId, archiveDigest } = revision;
    try {
      const persistent = createPersistentStateModule(ports);
      await persistent.withIdentityLock({ workspaceRoot, run: () => persistent.withPluginLock({ workspaceRoot, pluginId, run: async () => {
        if (await hasUnfinishedUpdate(ports, { workspaceId, pluginId })) return;
        for (const root of await listInstalledPackageRoots({ ports, workspaceRoot }, { pluginId })) {
          if (root.localId === pluginId && root.archiveDigest !== archiveDigest) await pruneOne(ports, root, revision);
        }
      } }) });
    } catch {
      ports.onEvent?.({ event: 'agent-plugin-revision-prune-warning', message: `Plugin '${pluginId}': superseded revisions could not be scanned for pruning.` });
    }
  }
}
