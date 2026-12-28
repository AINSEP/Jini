import type { AgentPluginIdentityReadOptions } from "../core/identity-namespace.js";
/** Plugin maturity is display metadata. The legacy lock hooks remain callable for existing hosts. */
import { readPluginMaturity } from "../lifecycle/host-tools/identity.js";
import type { PluginMaturity } from "@jini-ai/core/contracts/site/lifecycle-host-tools";
import { orFallback } from "@jini-ai/core/errors/idioms";

/** Recorded as `updatedBy` when boot switches a Soon plugin off, so the audit says why. */
export const SOON_LOCK_ACTOR = "system:soon-lock";

/** Turning on a Soon plugin was refused. Nothing was written. */
export class AgentPluginNotReadyError extends Error {
  readonly code = "AGENT_PLUGIN_NOT_READY";
  readonly pluginId: string;
  constructor({ pluginId, name }: { pluginId: string; name: string }) {
    super(`${name} isn't ready yet, so it can't be turned on. You can still view its files.`);
    this.name = "AgentPluginNotReadyError";
    this.pluginId = pluginId;
  }
}

/** The manifest's maturity flag wins; an unflagged plugin on the host's list reads "soon".
 *  Jini's reader takes no plugin id, so the host list is applied here, not in `identity.ts`.
 *  @complexity O(1). */
export function readHostPluginMaturity({ manifest, pluginId, hostSoonPluginIds }: { manifest: unknown; pluginId: string; hostSoonPluginIds?: ReadonlySet<string> | undefined }, options: Pick<AgentPluginIdentityReadOptions, "legacyIdentity"> & { warn?: (message: string) => void } = {}): PluginMaturity | undefined {
  return readPluginMaturity({ manifest }, options) ?? (hostSoonPluginIds?.has(pluginId) ? "soon" : undefined);
}

type SoonPlugin = { readonly pluginId: string; readonly displayName?: string | undefined };

/** The installed packages of one workspace and their manifests: the lifecycle owner's own reads. */
export interface SoonCatalogPort<P extends SoonPlugin = SoonPlugin> {
  readonly list: (required: { readonly workspaceRoot: string }) => Promise<readonly P[]>;
  readonly readManifest: (required: { readonly plugin: P }) => Promise<string>;
}

/**
 * The display name when a plugin has a Soon maturity label. Any installed revision
 * flagged "soon" supplies the label; an unreadable manifest reads as unflagged (the host list still applies),
 * and an id not installed here is judged by the host list alone.
 * @complexity One package listing plus one manifest read per installed revision of `pluginId`.
 */
export async function findSoonAgentPlugin<P extends SoonPlugin>(
  { catalog, workspaceRoot, pluginId, hostSoonPluginIds }: { catalog: SoonCatalogPort<P>; workspaceRoot: string; pluginId: string; hostSoonPluginIds?: ReadonlySet<string> | undefined },
  optional: Pick<AgentPluginIdentityReadOptions, "legacyIdentity"> = {},
): Promise<{ readonly name: string } | undefined> {
  const revisions = (await catalog.list({ workspaceRoot })).filter(plugin => plugin.pluginId === pluginId);
  const name = revisions.find(plugin => plugin.displayName)?.displayName ?? pluginId;
  if (revisions.length === 0) return readHostPluginMaturity({ manifest: undefined, pluginId, hostSoonPluginIds }, optional) === "soon" ? { name } : undefined;
  for (const plugin of revisions) {
    const manifest: unknown = await orFallback({
      work: async () => JSON.parse(await catalog.readManifest({ plugin })),
      fallback: undefined,
      step: "read plugin maturity manifest",
    });
    if (readHostPluginMaturity({ manifest, pluginId, hostSoonPluginIds }, optional) === "soon") return { name };
  }
  return undefined;
}

/** @deprecated Maturity metadata does not affect activation. */
export async function assertAgentPluginReady<P extends SoonPlugin>(_required: { catalog: SoonCatalogPort<P>; workspaceRoot: string; pluginId: string; hostSoonPluginIds?: ReadonlySet<string> | undefined }, _optional: Pick<AgentPluginIdentityReadOptions, "legacyIdentity"> = {}): Promise<void> {}

/** @deprecated Boot no longer writes activation decisions based on maturity. */
export async function lockSoonAgentPlugins<P extends SoonPlugin>(
  _required: {
    catalog: SoonCatalogPort<P>;
    activations: {
      readonly resolveAgentPluginActivation: (required: { workspaceRoot: string; pluginId: string }) => Promise<{ readonly verdict: string }>;
      readonly setAgentPluginActivation: (required: { workspaceRoot: string; pluginId: string; enabled: boolean; actor: string }) => Promise<unknown>;
    };
    workspaceRoot: string;
    hostSoonPluginIds?: ReadonlySet<string> | undefined;
  },
  _optional: Pick<AgentPluginIdentityReadOptions, "legacyIdentity"> = {},
): Promise<readonly string[]> {
  return [];
}
