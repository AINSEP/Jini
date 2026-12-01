/** Manifest contracts are owned by Core; existing host imports keep the same shapes. */
export type {
  BrowserProviderDeclaration, PluginTier, PluginManifestFieldDecl,
  PluginManifest, PluginContributions, PluginValidationError,
} from '@jini-ai/core/contracts/site/host-node';

/** REQ-04's exactly-three v1 capability vocabulary, as manifest-declared strings (validated
 * against this set by `validateManifest`; `@jini-ai/plugin-sdk`'s `CONTENT_READ`/`CONTENT_EXTEND`/
 * `HOOKS_ATTACH` constants are the same literal values, kept independent here so this module has
 * no dependency on the SDK package per the Module Map). Sourced from `core/`'s
 * `SharedExtensionCapability` — the sibling `site-glue` mechanism's own capability vocabulary
 * declares this same three-member set as its first three members; both import the one shared
 * declaration rather than each retyping the literals (2026-08-20 swarm-consensus synthesis,
 * Result 1). */
export type PluginCapability = string;
