/** What a host asks often: which plugins are on, and whether anything changed since it last asked. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createActivationModule, ACTIVATIONS_FILENAME, type AgentPluginActivationVerdict } from './activation.js';
import { BUNDLED_DIGESTS_FILENAME } from './bundled-digests.js';
import { createInstalledListingModule } from './installed-listing.js';
import { isPluginFolderName, listInstalledPackageRoots } from './installed-package-roots.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';

export interface InstalledAgentPluginState {
  readonly plugin: InstalledAgentPlugin;
  /** `active` is on. `undetermined` (an unreadable record) is not. */
  readonly verdict: AgentPluginActivationVerdict;
}

/** A plugin's id and verdict, known without reading its manifest. */
export interface InstalledAgentPluginName {
  readonly pluginId: string;
  readonly verdict: AgentPluginActivationVerdict;
}

export interface InstalledAgentPluginQuery {
  /** Look up this plugin alone; no other plugin's folder is read. Empty when it is not installed. */
  readonly pluginId?: string | undefined;
  /** Only plugins that are on. An off one's package is not read. */
  readonly enabledOnly?: boolean | undefined;
}

interface FolderEntry { readonly name: string; isDirectory(): boolean; isFile(): boolean }

function buildModule(ports: AgentPluginLifecyclePorts) {
  const stat = ports.filesystem.stat.bind(ports.filesystem);
  const readdir = ports.filesystem.readdir.bind(ports.filesystem);
  const { resolveAgentPluginActivation, resolveAgentPluginActivations } = createActivationModule(ports);
  const { readInstalledListing, keepListing } = createInstalledListingModule(ports);

  /** The activation record read once, and the folders a query may read by it. */
  async function readSwitches(workspaceRoot: string, enabledOnly: boolean) {
    const verdictOf = await resolveAgentPluginActivations(workspaceRoot);
    const include = enabledOnly ? (pluginId: string) => verdictOf(pluginId).verdict === 'active' : undefined;
    return { verdictOf, include };
  }

  /** Every installed plugin (the shipped revision of a bundled one) with its on/off verdict, from one
   * listing and one read of the activation record. Hand the result of an unnarrowed call to
   * `findTrustedPluginPackages` as `listed` and the trust check reads no second listing. */
  async function listInstalledAgentPluginsWithState(
    { workspaceRoot }: { readonly workspaceRoot: string },
    { pluginId, enabledOnly = false }: InstalledAgentPluginQuery = {},
  ): Promise<readonly InstalledAgentPluginState[]> {
    const { verdictOf, include } = await readSwitches(workspaceRoot, enabledOnly);
    const listing = await readInstalledListing(workspaceRoot, { pluginId, include });
    const states = listing.installed.map(plugin => ({ plugin, verdict: verdictOf(plugin.pluginId) }));
    if (pluginId === undefined && !enabledOnly) keepListing(states, listing);
    return states;
  }

  /** The installed ids and their verdicts, sorted, from directory reads and the activation record.
   * No manifest or guide is read, so a package too damaged for the full listing is still named. */
  async function listInstalledAgentPluginNames(
    { workspaceRoot }: { readonly workspaceRoot: string },
    { pluginId, enabledOnly = false }: InstalledAgentPluginQuery = {},
  ): Promise<readonly InstalledAgentPluginName[]> {
    const { verdictOf, include } = await readSwitches(workspaceRoot, enabledOnly);
    const roots = await listInstalledPackageRoots({ ports, workspaceRoot }, { pluginId, include });
    return [...new Set(roots.map(root => root.localId))].sort().map(id => ({ pluginId: id, verdict: verdictOf(id) }));
  }

  /** Reads only the activation record: an id with no record is on whether or not it is installed,
   * and an unreadable record is off. */
  async function isAgentPluginEnabled({ workspaceRoot, pluginId }: { readonly workspaceRoot: string; readonly pluginId: string }): Promise<boolean> {
    return (await resolveAgentPluginActivation(workspaceRoot, pluginId)).verdict === 'active';
  }

  /** `undefined` for a path that does not exist; any other fault propagates. */
  async function stampOf(target: string): Promise<string | undefined> {
    try {
      const entry = await stat(target);
      return [entry.ino, entry.size, entry.mtimeMs, entry.ctimeMs].join(':');
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async function namesIn(directory: string, accept: (entry: FolderEntry) => boolean): Promise<readonly string[]> {
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      return entries.filter(accept).map(entry => entry.name).sort();
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  async function pluginLines(workspaceRoot: string): Promise<string[]> {
    const lines: string[] = [];
    for (const name of [ACTIVATIONS_FILENAME, BUNDLED_DIGESTS_FILENAME]) {
      lines.push(`${name} ${await stampOf(path.join(workspaceRoot, name))}`);
    }
    for (const pluginId of await namesIn(workspaceRoot, entry => entry.isDirectory() && isPluginFolderName(entry.name))) {
      const stamp = await stampOf(path.join(workspaceRoot, pluginId, 'package', 'sha256'));
      if (stamp !== undefined) lines.push(`${pluginId} ${stamp}`);
    }
    return lines;
  }

  /** One skill folder and the files at its top, where its instructions and on/off record are. */
  async function skillFolderLines(label: string, folder: string): Promise<string[]> {
    const lines = [`${label} ${await stampOf(folder)}`];
    for (const file of await namesIn(folder, entry => entry.isFile())) {
      lines.push(`${label}/${file} ${await stampOf(path.join(folder, file))}`);
    }
    return lines;
  }

  async function skillLines(skillRoots: readonly string[]): Promise<string[]> {
    const lines: string[] = [];
    for (const [index, root] of skillRoots.entries()) {
      for (const name of await namesIn(root, entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
        lines.push(...await skillFolderLines(`skills:${index}/${name}`, path.join(root, name)));
      }
    }
    return lines;
  }

  /** An opaque value: equal values mean nothing to refresh. It moves when a plugin is installed,
   * updated, removed, switched or re-shipped, and, for each folder of installed skills passed in
   * `skillRoots`, when a skill there is installed, removed, switched or has a top-level file
   * changed. It is computed from the disk on every call, so writes by another process or by hand
   * count too. It comes from file stats alone, so it does not move for a file edited in place
   * deeper inside a package or skill, nor for a switch kept in a host's own store. */
  async function readAgentPluginsRevision(
    { workspaceRoot }: { readonly workspaceRoot: string },
    { skillRoots = [] }: { readonly skillRoots?: readonly string[] | undefined } = {},
  ): Promise<string> {
    const lines = [...await pluginLines(workspaceRoot), ...await skillLines(skillRoots)];
    return createHash('sha256').update(lines.join('\n')).digest('hex');
  }

  return { listInstalledAgentPluginsWithState, listInstalledAgentPluginNames, isAgentPluginEnabled, readAgentPluginsRevision };
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one instance per injected host context. */
export function createInstalledStateModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}
