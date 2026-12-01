# Jini capabilities — reuse before writing

Checked 2026-10-07 against the working tree. Find the owning entry point here, then read its linked package docs and contracts before adding behavior. This is an index; [package metadata and runtime rules](packages/README.md) and package READMEs/source maps remain the detailed references.

**Coverage:** 36 packages (35 top-level plus nested `packages/cms/forms`), 271 declared export entries; 120 entries have no direct production importer in the consumer scope below. Wildcard exports count as one declared entry.

**Used by:** direct static/dynamic imports and re-exports found with `rg` in other Jini packages and `Tovu/apps`, including type-only contract users. Tests, fixtures, generated output, examples, scripts and same-package imports are excluded. `none yet` describes that entry point in this scope; its implementation may still be used internally or through a broader barrel. Commerce imports include retained, currently unmounted host adapters.

**Runtime:** per-entry `jini.entries` first, otherwise package metadata; driver-free `db/core` is universal by source. `node (desktop)` maps the declared desktop runtime to its native host requirements. CSS/static assets use their declared runtime. `AVAILABLE, unused: keep (owner 10-07)` records the owner’s retention decision, not a deletion candidate.

## Looking for X?

| Need | Entry point to reuse | Start with |
|---|---|---|
| Human-only secret card | `@jini-ai/ui/mcp-ui/secret-card` | `defineSecretCardTool` |
| Approval or confirmation card in chat | `@jini-ai/ui/mcp-ui/surfaces` | `buildConfirmationSurface` |
| Human answer lifecycle / exchange store | `@jini-ai/daemon/surface-exchanges` | `askThenReport`, `createSurfaceExchangeStore` |
| Application confirm dialog | `@jini-ai/ui-kit/react` | `ConfirmDialog` |
| Plan / approve / execute a mutation | `@jini-ai/core/gated-mutations` | `plan`, `confirm`, `execute` |
| Draggable tab strip | `@jini-ai/ui/tab-strip` | `TabBar`, `TabStrip` |
| Simple select control | `@jini-ai/ui-kit/react` | `Select` |
| Searchable / custom rich select | `@jini-ai/ui/admin-widgets` | `Select` |
| Buttons, inputs, checkbox and switch | `@jini-ai/ui-kit/react` | `Button`, `TextField`, `Checkbox`, `Switch` |
| Menus and overlays | `@jini-ai/ui-kit/react` | `Menu`, `Dialog`, `Overlay` |
| Toasts and notices | `@jini-ai/ui-kit/react` | `ToastRegion`, `Notice` |
| Custom host component kit | `@jini-ai/ui-kit/react` | `KitProvider`, `createKit`, `extendKit` |
| Forms and anonymous submissions | `@jini-ai/cms-forms` | `submitForm`, `validateSubmissionPayload` |
| Scoped settings store and revisions | `@jini-ai/cms/settings` | `getEffective`, `SettingsRepoPort` |
| Settings HTTP / resumable feed | CMS admin HTTP settings routes | `settingsRegisterDefinitionsRoute`, `registerSettingsEventsRoute` |
| Async query cache / mutation hooks | `@jini-ai/ui/fetch-query` | `FetchQueryProvider`, `useFetchQuery` |
| Dirty guard / serialized writes | `@jini-ai/ui/panel-kit` | `useDirtyGuard`, `useSerialWrites` |
| Theme and color scheme | `@jini-ai/ui/theme` | `applyAdminTheme`, `resolveColorScheme` |
| Admin modules and required ports | `@jini-ai/admin/core/module` | `defineAdminModule`, `createAdmin` |
| Admin shell and navigation | `@jini-ai/admin/react/shell` | `AdminShell` |
| Outbox contracts / delivery worker | `@jini-ai/cms/core` | OutboxPort; worker exists in infra/src/events but has no public export: resolve publication with Coordinator |
| Inbound SSE decoding | `@jini-ai/agent-runtime/providers/sse-decode` | `decodeSseStream`, `decodeSseFrames` |
| Outbound SSE / HTTP route packs | `@jini-ai/http-kit` | mountPackHttp; shared SSE helpers |
| Streaming tool turns / provider adapters | `@jini-ai/agent-runtime/providers/tool-turn` | `runProviderToolTurn` |
| OAuth + PKCE / device grants / refresh | `@jini-ai/oauth` | `createPkcePair`, `refreshAccessToken` |
| MCP server federation and reload | `@jini-ai/mcp/federation` | `buildFederatedMcpRegistrations`, `createFederationReloadCoordinator` |
| Agent Plugin install / activation / uninstall | `@jini-ai/agent-plugins/lifecycle` | `createAgentPluginLifecycle` |
| Persistent plugin memory and data | `@jini-ai/agent-plugins/persistent-state` | `createPluginMemory`, `pluginStatePaths` |
| Skills validation / installation | `@jini-ai/agentic/skills/install` | `createSkillInstaller` |
| Users, roles, grants and sessions | `@jini-ai/user-management/server` | `login`, `validateSession`, `buildIdentityRegistrations` |
| User/member/login screens | `@jini-ai/user-management/react` | `Users`, `Members`, `Login` |
| Media generation provider gateway | `@jini-ai/integrations/media-providers` | `createCapabilityRegistry`, `renderStub` |
| Media library and renditions | `@jini-ai/cms/media` | `MediaRecord`, `AssetBlobRecord` |
| Credentialed HTTP and SSRF protection | `@jini-ai/integrations/credentialed-http` | makeCredentialedRequest; pair with platform/http/guarded |
| Fixed-target saved requests with public output selection | `@jini-ai/integrations/saved-requests` | parseSavedRequestDefinition; executeSavedRequest |
| Webhooks and delivery retries | `@jini-ai/integrations/webhooks` | `enqueueDelivery`, `processDueDeliveries`, `startWebhookDeliveryWorker` |
| SQL kernels / migrations / store copy | `@jini-ai/db/kernel` | StorageKernel; use db/migrate and db/kernel/store-copy |
| Owner-scoped chat persistence | `@jini-ai/chat/store` | ChatStore; use store/sqlite, store/pglite or store/postgres |
| Run lifecycle / tool authorization gate | `@jini-ai/daemon` | `createRunLifecycle`, `createToolExecutor` |
| Boards / asset grids / tree browsers | `@jini-ai/ui` | ResourceBoard, AssetGrid, AssetTreeBrowser; retained families below |
| Versions / revisions / iframe reuse | `@jini-ai/ui` | VersionManagerModal, RevisionDiffCard, IframeKeepAliveProvider; retained families below |

## engine · `@jini-ai/core`

kernel · [README](packages/core/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/core` | Compose typed packs and register tools; shared auth, redaction and tool-registration rules. | `token`, `bindings`, `definePack`, `createDaemon`, `createToolRegistry` | universal | Tovu: desktop, website; Jini: agent-runtime, artifacts, capability-providers, cli, cms, commerce, daemon, db, desktop-host, devops, diagnostics, http-kit, integrations, mcp, server, sidecar, ui, user-management, vibecoding |
| `@jini-ai/core/composition` | Internal authorization gate for daemon/server only; external hosts must use ToolExecutor. | `authorizeToolInvocation`, `RequiredTokenIds`, `MissingTokenIds` | universal | Jini: daemon, server |
| `@jini-ai/core/gated-mutations` | Plan, confirm and execute mutations with bound, expiring, single-use approvals. | `authorizeForHooks`, `plan`, `confirm` | universal | Tovu: website |
| `@jini-ai/core/approval-batch-chain` | Apply batch items that write the same target in order, each pinned to what the batch itself committed (never a re-read). | `createChainedBatchHandler` | universal | none yet |
| `@jini-ai/core/model-facing-tool-errors` | Turn approved domain failures into safe errors a model can act on. | `forbiddenRule`, `reclassifyToolError`, `withModelFacingErrors` | universal | Tovu: website |
| `@jini-ai/core/tool-call-text` | Plain-words sentences a model reads about how to call a tool (one builder per sentence). | `unknownToolSentence`, `toolFamilySentence`, `toolCallText` | universal | Jini: daemon, mcp |
| `@jini-ai/core/tool-input-repairs` | Declared input repairs: `clamp: true` on a bounded numeric property moves an out-of-range number to the nearest bound with a note; `obtainFrom` on a required property names the tool that lists its valid values, so a call missing it is told where to look; a gate check for mistyped declarations. | `clampDeclaredBounds`, `assertRepairKeywords`, `missingArgumentGuidance` | universal | Jini: core, mcp; Tovu: website |
| `@jini-ai/core/contribution-registry` | Own a contribution collection with replacement by key and detached snapshots. | `createContributionRegistry` | universal | none yet |
| `@jini-ai/core/provider-registry` | One keyed provider registry per contract (core throws, plugin contributions become refusals) plus shared `ProviderResult`/`ProviderContext`/`DomainRequirement` types. Frozen contract: [docs](packages/core/docs/provider-registry.md). | `createProviderRegistry`, `PROVIDER_ID_PATTERN`, `ProviderResult`, `ProviderContext`, `DomainRequirement` | universal | none yet |
| `@jini-ai/core/object-store` | The one object-storage contract (key → bytes, atomic create-only put, optional public-read access) and its keyed provider registry (default `local`). | `ObjectStore`, `ObjectStoreProvider`, `createObjectStoreRegistry`, `objectStoreProviderFault` | universal | Tovu media + shares |
| `@jini-ai/core/naming` | Find collision-free names using the host's suffix and exhaustion policy. | `deriveAvailableName`, `deriveDuplicateName` | universal | Tovu: website |
| `@jini-ai/core/extension-capability-vocabulary` | The capability strings a host's plugin runtime and site glue share, declared once and frozen. | `SHARED_EXTENSION_CAPABILITIES`, `SharedExtensionCapability` | universal | none yet |
| `@jini-ai/core/primitives` | Canonical clocks, IDs, JSON, HTTP, inbound SSE framing, logging, Result and lexical path containment. | `Clock`, `IdGenerator`, `JsonValue`, `HttpClientPort`, `decodeSseFrames`, `parseSseRecord`, `pathContains` | universal | Tovu: website; Jini: agent-plugins, agent-runtime, agentic, analytics, chat, cms, cms-forms, commerce, daemon, db, desktop-host, devops, diagnostics, http-kit, infra, integrations, mcp, oauth, platform, protocol, registry, ui, user-management |
| `@jini-ai/core/filesystem` | Shared guarded-reader contracts and path-refusal identity; native operations stay in platform. | `GuardedFileReader`, `FsFilePathError` | universal | Jini: platform, vibecoding |
| `@jini-ai/core/fetch` | Framework-neutral query keys, transport callbacks, cache and host clock/scheduler/environment ports. | `FetchQueryCache`, `QueryKey`, `QueryResult`, `FetchQueryEnvironmentPort` | universal | Tovu: admin; Jini: ui |
| `@jini-ai/core/text` | Strip terminal controls, mask secrets and bound untrusted display text. | `sanitizeUntrustedText`, `stripControlSequences` | universal | Jini: cli, mcp |

## engine · `@jini-ai/protocol`

contract · [README](packages/protocol/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/protocol` | Shared run events, lifecycle states, registry schemas and wire errors. | `RunEvent`, `RunStatus`, `EventLog`, `createApiError` | universal | Tovu: desktop; Jini: agent-runtime, agentic, daemon, http-kit, registry |

## agent · `@jini-ai/agent-runtime`

runtime · [README](packages/agent-runtime/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/agent-runtime` | Detect, launch and stream coding CLIs; ACP/pi-rpc protocols and LLM provider adapters. | `RuntimeAgentDef`, `createClaudeStreamHandler`, `probeAcpModels`, `runProviderToolTurn` | node | Tovu: desktop, website; Jini: daemon, server |
| `@jini-ai/agent-runtime/providers/tool-turn` | Run provider-neutral tool turns and normalize vendor schemas. | `providerTurnAdapters`, `runProviderToolTurn`, `googleParametersOf` | node | Tovu: website |
| `@jini-ai/agent-runtime/model-catalog/cache` | Cache discovered models per instance and merge model lists. | `ModelCatalogCache`, `unionModels` | universal | Tovu: website |
| `@jini-ai/agent-runtime/providers/sse-decode` | Decode inbound byte/text SSE frames; used internally by provider runners. | `decodeSseStream`, `decodeSseFrames`, `parseSseRecord` | universal | Jini: chat, cli |

## agent · `@jini-ai/agentic`

capability-surface · [README](packages/agentic/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/agentic` | Describe agent-addressable controls, page capabilities and WebMCP/AG-UI projections. | `PAGE_CAPABILITIES`, `agentHandle`, `executePageCapability`, `toWebMcpTools` | universal | Tovu: admin, website; Jini: admin, chat, commerce, ui, user-management |
| `@jini-ai/agentic/core` | The same framework-free agent-control vocabulary as the root. | `PAGE_CAPABILITIES`, `agentHandle`, `executePageCapability`, `toWebMcpTools` | universal | none yet |
| `@jini-ai/agentic/dom` | Execute allowlisted page actions against real DOM handles. | `createDomPageDriver`, `currentAgentPage`, `getAgentModelContext` | browser | Tovu: admin; Jini: chat |
| `@jini-ai/agentic/a2ui` | Validate and interpret A2UI messages, bindings, catalogs and surface trees. | `createA2uiInterpreter`, `createLabCatalog`, `parseAgentToRendererMessage` | universal | Tovu: website; Jini: chat, ui |
| `@jini-ai/agentic/skills/install` | Validate and install bounded skill bundles; [source injection](packages/agentic/README.md#skill-source-injection). | `decodeSkillBase64`, `validateSkillPath`, `validateSkillMarkdown` | node | none yet |
| `@jini-ai/agentic/skills/install/node` | Native bounded, no-follow filesystem adapter for skill installation. | `createNodeSkillFilesystem` | node | none yet |

## server · `@jini-ai/cli`

cli · [README](packages/cli/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/cli` | Flag parsing, daemon discovery, bounded HTTP calls and command registration. | `CommandRegistry`, `parseFlags`, `resolveDaemonUrl` | node | none yet |
| `@jini-ai/cli/introspection` | Derive CLI manifests and MCP tool schemas from the live command tree. | `introspectProgram`, `toMcpTools` | universal | Tovu: website |

## server · `@jini-ai/daemon`

runtime · [README](packages/daemon/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/daemon` | Own run lifecycle, event replay, tool execution, subprocesses and frontend/terminal bridges. | `createRunLifecycle`, `createInMemoryEventLog`, `createToolExecutor`, `createAgentExecutor` | node | Tovu: desktop, website; Jini: server |
| `@jini-ai/daemon/store/event-log/sqlite` | Durable cursor/dedupe/replay log; borrow a handle or explicitly open an owned one. | `createSqliteEventLog`, `openSqliteEventLog` | node | Jini: server, sqlite |
| `@jini-ai/daemon/store/agent-sessions` | Session-store contract and in-memory implementation. | `AgentSessionStore`, `createInMemoryAgentSessionStore` | universal | Tovu: website |
| `@jini-ai/daemon/store/agent-sessions/kernel` | Persist session IDs through a borrowed SQLite, PGlite or Postgres kernel, validating its dialect and transport. | `createAgentSessionStoreForKernel`, `AgentSessionDatabase` | node | Tovu: website |
| `@jini-ai/daemon/http` | Daemon route packs, attachments, frontend control and workspace-root policy. | `runRoutes`, `agentRoutes`, `frontendSessionRoutes` | node | Tovu: desktop, website; Jini: server |
