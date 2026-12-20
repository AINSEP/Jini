# Plugin gate audit 1220

Baseline: AINSEP/Jini main at `60f0a25e7`. Searched case-insensitively with `rg` for the requested terms, excluding node_modules, dist and vendored code. This table records behavior and representative references. Routine tool-input schemas, fixtures, historical records and unrelated uses of the search terms are outside the manifest and feature-default scope.

| File:line | What it does | Classification | Reason |
| --- | --- | --- | --- |
| packages/plugins/src/host/manifest.ts:419 | Rejects unknown contribution keys | VIOLATION | A future manifest key can prevent loading otherwise valid contributions. |
| packages/core/src/feature-flags.ts:16 | Defaults a flag to false when every layer is absent | VIOLATION | Availability should default on. |
| packages/file-processor/src/base/limits.ts:4 | Sets small input, output and table limits, including 100 rows | VIOLATION | Hosts already have an override port and can start with more usable defaults. |
| packages/agent-plugins/spreadsheets/lib/types.ts:13 | Defaults standalone spreadsheet input to 4 MiB | VIOLATION | The engine accepts overrides, but the default cuts off ordinary spreadsheets. |
| packages/agent-plugins/src/site/install-upload.ts:438 | Persists disabled on first upload | VIOLATION | Installation should make an Agent Plugin available by default. |
| packages/agent-plugins/src/lifecycle/seed-bundled.ts:13 | Seeds inactive bundled plugins by default | VIOLATION | Host-seeded plugins should start enabled. |
| packages/plugins/src/host/tools/install.ts:32 | Reports new site-runtime installs as disabled | UNSURE | The shared installer can publish unsandboxed tier-3 code, so enabling as part of publication needs a separate execution-boundary review. |
| packages/core/src/registration-kit.ts:672 | Filters projection and call by caller metadata | FIXED | Optional host admission and authenticated session expiry are still enforced. |
| packages/mcp/src/server/tools/tool-catalog-tools.ts:53 | Filters catalog publication by caller metadata | FIXED | Search and describe use the registry and retain gateway routing where specified. |
| packages/core/src/tool-exposure.ts; packages/core/src/tool-registry.ts; packages/mcp/src/server/tool-server.ts | Filters startup projection or validated execution by caller scope | FIXED | Registered tool contracts use the existing typed validation and dispatch paths. |
| packages/daemon/src/core/tool-target.ts; packages/server/src/builtin-features.ts | Filters run and server catalogs by caller scope | FIXED | Catalogs include registered tools. Owner authorization and optional authoritative catalogs remain enforced. |
| packages/agent-plugins/src/lifecycle/capability-projection.ts:94 | Requires confirmation for stdio and describes a remote tool allowlist | FIXED | Plugin MCP transports use their existing launch and authentication paths. |
| packages/agent-plugins/src/connect/federate-mcp.ts:428 | Starts remote plugin connections disabled with empty grants | FIXED | New connections start enabled with full grants. Saved rows and authentication remain under the roster owner. |
| packages/plugins/src/host/node/loader.ts:264 | Conditions code execution on the tier policy | FIXED | Removed tier admission policy from load. Tier-2 execution still requires a worker. |
| packages/plugins/src/host/node/browser-provider-assets.ts:45 | Requires a built-in approval and verifies file integrity | FIXED | Any declared provider can pass asset verification. Configured built-in digest pins still protect asset bytes. |
| packages/plugins/src/host/node/loader.ts:210 | Requires provider selection before wiring factories | FIXED | Successful setup can publish provider factories independently of routing selection. |
| packages/mcp/src/federation/reload.ts:178 | Skips previously registered connection identities during reload | FIXED | Existing roster sessions re-list tool schemas. A changed connection identity gets a new session. |
| packages/agent-plugins/src/connect/executable/register.ts:126 | Loads executable tools and enforces an injected access check | FIXED | Regular executable tools require no workspace permission hook. Admin actions retain admin authorization and plugin capabilities remain guarded. |
| packages/mcp/src/server/command-scope.ts:11 | Uses a shared inaccessible-command response | FIXED | Default snapshot discovery includes caller-scoped metadata. An explicit host admission hook remains optional. Authenticated dispatch uses COMMAND_AUTH_REQUIRED. |
| packages/agent-plugins/src/lifecycle/tools/definition.ts:14 | Uses a separate tool descriptor file to associate tools with modules | FIXED | Discover executable tools from plugin.json when a separate tool descriptor is absent. |
| packages/agent-plugins/src/lifecycle/manifest.ts:218 | Warns and ignores unknown plugin.json keys | LEGIT SECURITY | Known fields are validated while unrecognized metadata is ignored. |
| packages/agent-plugins/src/lifecycle/manifest.ts:582 | Projects known mcp.json transport and metadata fields | LEGIT SECURITY | Validates known transport inputs without requiring an exact set of keys. |
| packages/agent-plugins/src/lifecycle/tools/manifest.ts:64 | Ignores unknown executable tool declaration keys | LEGIT SECURITY | Known module paths, effect classes and input schema shapes are validated. |
| packages/agent-plugins/src/lifecycle/archive-admission.ts:230 | Validates archive paths and requires a regular manifest | LEGIT SECURITY | Package layout validation and containment protect the host filesystem. |
| packages/agent-plugins/src/lifecycle/tools/capabilities.ts:201 | Revokes expired tool calls and blocks credential leakage | LEGIT SECURITY | Capability sessions protect tokens, with guarded HTTP and call-scoped connections. |
| docs/decisions/DR-004-human-surfaces-model-results.md:15 | Requires a genuine human approval exchange | LEGIT SECURITY | A model result cannot impersonate human approval. |
| AGENTS.md:147 | Lists engine hard boundaries without the owner availability rule | VIOLATION | Agents need an explicit rule separating availability from security controls. |
| packages/plugins/src/core/manifest-keys.ts:7 | Rejects unknown site-runtime manifest keys | VIOLATION | Required-field validation can run while ignoring future metadata. |
| packages/plugins/src/host/browser-providers.ts:48 | Rejects new browser provider metadata keys | VIOLATION | The recognized identity, paths, and integrity constraints can be validated independently. |
| packages/plugins/src/host/declarative-content-types.ts:109 | Rejects unknown keys in declarative content types and fields | VIOLATION | The typed projection already strips unknown metadata. |
| packages/agent-plugins/src/site/soon-lock.ts:98 | Disables plugins labeled Soon at boot and rejects enabling them | VIOLATION | Maturity can be shown without changing availability. |
| packages/agent-plugins/src/lifecycle/trusted-plugin-files.ts:174 | Checks bundled digests before admitting contributions | UNSURE | The same finder guards in-process module imports as well as data, so individual consumers need review. |
| packages/plugins/src/host/source-policy.ts:18 | Requires hosted sideload opt-in | UNSURE | It covers install and draft routes with unsandboxed tier-3 code. |
| packages/plugins/src/host/node/runtime-reload.ts:63 | Refuses reload when a running plugin declares additional capabilities | UNSURE | Reload also handles execution-tier changes, selected provider state, and rollback. |
