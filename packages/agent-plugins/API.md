# Plugin lifecycle effects

`createAgentPluginLifecycle(required, optional = {})` accepts a native fs/promises operation
subset and native FileHandles. Native callbacks/handles keep the Node ABI. The opt-in
`createNodeAgentPluginEffects({ withFileLock, writeJsonFileAtomicAsync, readBootIdentity }, { filesystem? })` (the host injects `@jini-ai/platform/fs`'s functions) (from `@jini-ai/node-adapters/agent-plugins` since R11a) returns injected filesystem effects directly.

Clock effects extend core `Clock` with `monotonicMs()` and `sleep({ ms })`; ID effects extend
core `IdGenerator` with `random()`. Core getters are zero-argument: `nowMs()` / `newId()`.

Generic locks are separate from lifecycle: import `withFileLock`, `HeldFileLock`, holder/error
contracts and constants from `@jini-ai/platform/fs/file-lock`. Activation passes 15000ms timeout,
10000ms staleness and 10ms polling. Staleness uses age or a dead local pid, with unchanged
inode/device/bytes/mtime before removal; publication checks `assertHeld({})` before rename.
The lifecycle maps shared timeout/lost errors to AgentPluginActivationsBusyError.

Only neutral bundled plugin assets are shipped; product-specific theme assets belong to products.

## Partial lifecycle composition

`createAgentPluginActivations(required, optional)` needs only the native filesystem,
clock, id and process effects. Bind it once and retain the returned object so every
writer shares the same per-workspace queue. Its readers take `{ workspaceRoot }`,
activation verdicts take `{ workspaceRoot, pluginId }`, and filters take
`{ activations, items, pluginIdOf: ({ item }) => item.pluginId }`. `onEvent` belongs
to the second object and receives stale-lock diagnostics. Strict capability verdicts,
raw sibling preservation, lock ownership checks and fsync behavior are unchanged.

The optional manifest `readServerMetadata` reader receives `{ serverId, value, server }`.
`value` is the declared extension object or an empty object; `server` is the raw transport
entry. A host can translate legacy metadata without changing the generic parser. Every
translated field still passes through the bounded metadata validators. A malformed
non-object declared extension excludes that server before the reader runs. With no
reader, transport-entry metadata remains ignored.

## Host tool catalog bindings

| Public entry | Runtime | Exports and host input |
| --- | --- | --- |
| `@jini-ai/agent-plugins/site/tool-catalog` | universal | `createAgentPluginGuidanceCatalog({ permission, description }, optional)` owns the guidance input schema; `agentPluginGuidanceRisk` declares its read-only effect. `createAgentPluginsInstallCatalog({ permission, sourceSchema, installDescription, updateDescription, bundledIdDescription, customizeTool }, optional)` owns the exclusive ZIP/folder/bundled install schema and pinned-digest update schema. |
| `@jini-ai/agent-plugins/lifecycle/host-tools` | node | `pluginUiLookToolCatalog({ permission })` owns the `plugin_ui_set_look` input schema (`pluginId`, `look`); `pluginUiLookRisk` declares its durable-state effect; `pluginUiLookHandler({ setLook })` validates input and calls the host's `SetPluginUiLook` with the principal id and abort signal. |
| `@jini-ai/agent-plugins/connect/host-deps` | universal | `AgentPluginConnectHostDeps<Connection>` describes a host's layout, optional activation/installed reads, MCP context and opaque declared API-connection record. Bind the implementation with the existing `createAgentPluginConnectDeps` factory. |

The catalog entry also exports `AGENT_PLUGINS_INSTALL_TOOL_ID` and
`AGENT_PLUGINS_UPDATE_TOOL_ID`; their existing exports from `site/install-tool` remain available.
Catalog factories take two objects and import no runtime adapters or optional peers. Hosts retain
product descriptions, permission names, callback paths, legacy manifest policy and concrete effects.
The schema's source reader remains the host's injected `PluginInstallSourcePort`.
