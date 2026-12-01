import type { PluginManifest } from "./manifest-types.js";

/** A built-in plugin's in-code manifest-equivalent (ADR Decision item 4) — no tarball, no
 * integrity file (compiled-in code is definitionally not tampered), but still validated through
 * the same `validateManifest()` path as a site-installed plugin. */
export interface BuiltInPluginSource {
  readonly manifest: PluginManifest;
}

export type { PluginDiscoveryRecord } from '@jini-ai/core/contracts/site/host-node';
