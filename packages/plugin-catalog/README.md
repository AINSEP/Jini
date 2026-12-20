# @jini-ai/plugin-catalog

Metadata for independently installed Jini plugins. Read `@jini-ai/plugin-catalog/catalog`
as JSON to display available choices. This package has no dependencies or plugin payloads.
Catalog presence does not authorize installation, activation, or imports. Resolve a selected
package and use the existing Jini installers and loaders.

Each entry records its kind, local id, publisher-qualified identity, npm package name and
version, artifact directory relative to that package, contract id/version, description,
and expected file digests. `version` is the npm version; `pluginVersion` preserves the
inner manifest version. Agent manifest versions advance when their published content changes;
unchanged plugins retain their own version independently of the npm distribution. Agent entries name `@jini-ai/agent-plugins` with `path` = the plugin id,
so a host imports `@jini-ai/agent-plugins/<id>`. Provider artifacts use the npm version; every provider
names `@jini-ai/provider-plugins`. Contracts retain their manifest identifiers
(`ai_trace`, `product_analytics`, `observability`, `payments`, `fixture`); the agent contract
identifies the Agent Plugins schema version.

Entries can carry optional `i18n` display translations keyed by locale and exact source string.
A plugin can use the same dictionary for its display name, description and tool titles. The
generator reads `extensions.jini.i18n` from its manifest. Optional `i18nSources` records source
hashes using the same keys. Agent packages can supply those hashes in `i18n-sources.json`
alongside `plugin.json`, or declare them in `extensions.jini.i18nSources`. A valid sidecar
takes precedence. When a locale or source string is absent, consumers can display the source
string as usual.

The reviewed source catalog uses `expectedDigests: null` until payloads are built.
These entries are discovery metadata, not verified artifacts. For release, build the
provider distribution first, then run `pnpm --filter @jini-ai/plugin-catalog generate`.
`prepack` repeats generation and refuses missing/stale artifacts or provider integrity
mismatches. Before either release script uploads anything, every selected archive is prepared,
and the catalog is checked against those exact archives and immutable npm versions skipped by
the selected release. A missing skipped version, a registry lookup failure, or mismatched
metadata/file digests fails the release. Changed agent content also requires a newer manifest
version than the last published distribution. Generation only reads manifests and hashes files: it never builds or imports
plugin code. Unpublished tooling reuses `computePluginIntegrity`, including for the agent's
file map. Its `sha256-<hex>` values cover files relative to `path`; provider manifests are
excluded by that existing integrity contract. Agent `plugin.json` is included. This is
not an installer archive digest; hosts retain their existing archive verification.

Only `package.json`, `catalog.json`, its TypeScript declaration, this README, LICENSE and NOTICE are published.
Generation scripts, tests, and vendor assets are excluded by the explicit npm file list.
The package follows Jini's fixed Changesets release group.
