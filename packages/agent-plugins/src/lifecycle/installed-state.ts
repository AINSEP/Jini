/** What a host asks often: which plugins are on, and whether anything changed since it last asked. */
import { createActivationModule, type AgentPluginActivationVerdict } from './activation.js';
import { createInstalledListingModule } from './installed-listing.js';
import { listInstalledPackageRoots } from './installed-package-roots.js';
import { createPluginsRevisionReader } from './plugins-revision.js';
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

function buildModule(ports: AgentPluginLifecyclePorts) {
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

  return { listInstalledAgentPluginsWithState, listInstalledAgentPluginNames, isAgentPluginEnabled, readAgentPluginsRevision: createPluginsRevisionReader(ports) };
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one instance per injected host context. */
export function createInstalledStateModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}
