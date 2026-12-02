import type { PluginInstallPreview as HostPluginInstallPreview } from "@jini-ai/core/contracts/site/host-node";

/** Site-plugin install transport; agent plugins have a separate lifecycle and store. Mirrors
 *  the host install service's `PluginInstallPreview` (`@jini-ai/core/contracts/site/host-node`). */
export type PluginInstallPreview = Omit<HostPluginInstallPreview,
  "warnings" | "publisherId" | "provides" | "keywords" | "tier"> & { tier: string };
export interface PluginInstallSource { source: { kind: "folder"; path: string } | { kind: "zip"; file: File }; replace?: boolean }
export interface PluginInstallPort {
  preview(required: PluginInstallSource, optional?: Record<string, never>): Promise<{ plugin: PluginInstallPreview }>;
  install(required: PluginInstallSource & { expectedDigest: string }, optional?: Record<string, never>): Promise<{ plugin: PluginInstallPreview }>;
}
