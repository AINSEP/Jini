/** One read of a workspace's installed packages, which a later trust check can reuse instead of
 * reading the disk again. A listing is kept against the array a host was handed, privately: the
 * trust check only ever judges what this module read itself, never packages a caller describes. */
import { createBundledDigestsModule, type BundledAgentPluginDigests } from './bundled-digests.js';
import { createResolveAgentPluginRefsModule, type InstalledPluginListing } from './resolve-agent-plugin-refs.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';

export interface InstalledListing {
  readonly workspaceRoot: string;
  readonly bundled: BundledAgentPluginDigests;
  readonly installed: readonly InstalledAgentPlugin[];
}

function buildModule(ports: AgentPluginLifecyclePorts) {
  const { readBundledAgentPluginDigests } = createBundledDigestsModule(ports);
  const { listInstalledPlugins } = createResolveAgentPluginRefsModule(ports);
  const kept = new WeakMap<object, InstalledListing>();

  /** Every installed plugin, the shipped revision of a bundled one. */
  async function readInstalledListing(workspaceRoot: string, narrow: Omit<InstalledPluginListing, 'bundled'> = {}): Promise<InstalledListing> {
    const bundled = await readBundledAgentPluginDigests(workspaceRoot);
    const installed = await listInstalledPlugins(workspaceRoot, { ...narrow, bundled });
    return { workspaceRoot, bundled, installed };
  }

  /** Keep only a listing of the whole workspace: a narrowed one would hide packages from a reuser. */
  function keepListing(handedOut: object, listing: InstalledListing): void {
    kept.set(handedOut, listing);
  }

  /** `undefined` for anything this module did not hand out for this workspace. */
  function keptListing(handedOut: object | undefined, workspaceRoot: string): InstalledListing | undefined {
    const listing = handedOut && kept.get(handedOut);
    return listing?.workspaceRoot === workspaceRoot ? listing : undefined;
  }

  return { readInstalledListing, keepListing, keptListing };
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one instance per injected host context. */
export function createInstalledListingModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}
