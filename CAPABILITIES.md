# Jini capabilities — reuse before writing

Checked 2026-10-07 against the working tree. Find the owning entry point here, then read its linked package docs and contracts before adding behavior. This is an index; [package metadata and runtime rules](packages/README.md) and package READMEs/source maps remain the detailed references.

## How Jini works: read this before you build anything

**Everything is passed in.** A Jini package never reaches into another package's internals or into your app. Each package defines small interfaces (ports) for what it needs, and your app passes in the implementation: storage and database, AI provider, server host, transport, theme, copy, the component library, the renderer. Stock third-party engines (Excalidraw, GrapesJS, dagre, Recharts and others) sit behind `adapters/*` subpaths, so even those are your choice.

**Why:** no tangles. Any piece can be swapped (database, host, UI library, AI provider) without touching the package or the rest of the app. Each package is tested alone against fakes. Your app ships only what it wires in.

**What it means for your app:** you wire, you don't rebuild. For example, a canvas board that shows tables, charts and cards:
- `@jini-ai/canvas` stores each item as data and handles position, connectors and layout. It draws items only through the ports you pass in (the board's `scene` and `documents` ports in `BoardCanvasProps`; `CanvasViewPorts.render` and `catalog` for A2UI pages).
- Your app passes in the component library it wants: Jini's A2UI components from `@jini-ai/ui`, or its own, plus the catalog of components the AI may use.
- Wrong: adding a table model to the canvas, copying a Jini component into your app, or importing one package's internals from another.

**Before you write code:**
1. Search this file for the need (start with [Looking for X?](#looking-for-x)) and read the package README it points to.
2. If Jini has it, wire it through its ports. [Optional host bindings](#optional-host-bindings) and `site/*` entries wire the standard choice for you.
3. If it's close but missing something, ask the Jini maintainers to extend the package. Don't build a parallel copy in your app: app-side copies drift, miss fixes, and are the most common mistake Jini consumers make.

### Unreleased changes and host upgrades

The index describes the checkout. A manifest version can already be on npm while the checkout contains later edits. Verify the export or declaration in the registry archive for the exact version a host pins. Before upgrading, check the package changelogs for migration notes and resolve the Jini dependency set together. In particular, an old MCP build can import a core export that a newer core has retired. Keep the tested versions together in the host lockfile.

**Coverage:** 36 packages (35 top-level plus nested `packages/cms/forms`), 271 declared export entries; 120 entries have no direct production importer in the consumer scope below. Wildcard exports count as one declared entry.

**Used by:** direct static/dynamic imports and re-exports found with `rg` in other Jini packages and `Tovu/apps`, including type-only contract users. Tests, fixtures, generated output, examples, scripts and same-package imports are excluded. `none yet` describes that entry point in this scope; its implementation may still be used internally or through a broader barrel. Commerce imports include retained, currently unmounted host adapters.

**Runtime:** per-entry `jini.entries` first, otherwise package metadata; driver-free `db/core` is universal by source. `node (desktop)` maps the declared desktop runtime to its native host requirements. CSS/static assets use their declared runtime. `AVAILABLE, unused: keep (owner 10-07)` records the owner’s retention decision, not a deletion candidate.

## Looking for X?

| Need | Entry point to reuse | Start with |
|---|---|---|
| Public consent lifecycle with injected transport/storage/theme/diagnostics | `@jini-ai/cookie-consent/site/runtime` | `createSiteConsentRuntime` |
| Human-only secret card | `@jini-ai/ui/mcp-ui/secret-card` | `defineSecretCardTool` |
| Approval or confirmation card in chat | `@jini-ai/ui/mcp-ui/surfaces` | `buildConfirmationSurface` |
| Local owner chat sessions | `@jini-ai/daemon/host` | `createAssistantHost`, `startTurn` with a conversation ID |
| Local peer mailbox and stored exchanges | `@jini-ai/daemon/live-chat/node` | `createMailboxInbox`, `createSqlitePeerTurnStore`, `createLiveChatSettingsStore` |
| Human answer lifecycle / exchange store | `@jini-ai/daemon/surface-exchanges` | `askThenReport`, `createSurfaceExchangeStore` |
| Application confirm dialog | `@jini-ai/ui-kit/react` | `ConfirmDialog` |
| Plan / approve / execute a mutation | `@jini-ai/core/gated-mutations` | `plan`, `confirm`, `execute` |
| Collapsible file tree from paths | `@jini-ai/ui`, `@jini-ai/ui/styles/file-tree.css` | `FileTree` with `hooks={{ useFileTree }}`, optional host binding in `AdminKit.fileTree` |
| Tab bar and scrolling | `@jini-ai/ui/tab-strip` | `TabBar`, `useScrollableTabStrip` |
| Simple select control | `@jini-ai/ui-kit/react` | `Select` |
| Searchable / custom rich select | `@jini-ai/ui/admin-widgets` | `Select` |
| Buttons, inputs, checkbox and switch | `@jini-ai/ui-kit/react` | `Button`, `TextField`, `Checkbox`, `Switch` |
| Menus and overlays | `@jini-ai/ui-kit/react` | `Menu`, `Dialog` |
| Notices | `@jini-ai/ui-kit/react` | `Notice` |
| Custom host component kit | `@jini-ai/ui-kit/react` | `KitProvider`, `createKit`, `createStrictKit`, `extendKit` |
| Forms and anonymous submissions | `@jini-ai/cms-forms` | `submitForm`, `validateSubmissionPayload` |
| Scoped settings store and revisions | `@jini-ai/cms/settings` | `getEffective`, `SettingsRepoPort` |
| Settings HTTP / resumable feed | CMS admin HTTP settings routes | `settingsRegisterDefinitionsRoute`, `registerSettingsEventsRoute` |
| Async query cache / mutation hooks | `@jini-ai/ui/fetch-query` | `FetchQueryProvider`, `useFetchQuery` |
| Dirty guard / serialized writes | `@jini-ai/ui/panel-kit` | `useDirtyGuard`, `useSerialWrites` |
| Theme and color scheme | `@jini-ai/ui/theme` | `applyAdminTheme`, `resolveColorScheme` |
| Admin modules and required ports | `@jini-ai/admin/core/module` | `defineAdminModule`, `createAdmin` |
| Posts list screen and controller | `@jini-ai/admin/posts/Posts`, `@jini-ai/admin/posts/hooks/use-posts.hooks` | `bindPosts`, `bindPostsHooks`; browser entries with host-injected ports, hooks, copy, paths, sorting, and component kit |
| Admin shell and navigation | `@jini-ai/admin/react/shell` | `AdminShell` |
| Outbox contracts / delivery worker | `@jini-ai/cms/core` | OutboxPort; worker exists in infra/src/events but has no public export: resolve publication with Coordinator |
| Inbound SSE decoding | `@jini-ai/agent-runtime/providers/sse-decode` | `decodeSseStream`, `decodeSseFrames` |
| HTTP route packs | `@jini-ai/http-kit` | `mountPackHttp`; SSE streams come from `@jini-ai/core/contracts/server` |
| Streaming tool turns / provider adapters | `@jini-ai/agent-runtime/providers/tool-turn` | `runProviderToolTurn` |
| OAuth + PKCE / device grants / refresh | `@jini-ai/oauth` | `createPkcePair`, `refreshAccessToken` |
| MCP server federation and reload | `@jini-ai/mcp/federation` | `buildFederatedMcpRegistrations`, `createFederationReloadCoordinator` |
| Agent Plugin install / activation / uninstall | `@jini-ai/agent-plugins/lifecycle` | `createAgentPluginLifecycle` |
| Persistent plugin memory and data | `@jini-ai/agent-plugins/persistent-state` | `createPluginMemory`, `pluginStatePaths` |
| Plugin memory host binding | `@jini-ai/agent-plugins/site/plugin-memory` | `bindAgentPluginMemoryHost`, `AgentPluginMemoryHostPorts` (node; injected file lock, redactor, workspace path and logger) |
| Plugin UI styling (cascade layers, scoping, runtime looks) | `@jini-ai/agent-plugins/plugin-ui`, `@jini-ai/ui/styles/plugin-layers.css` | `scopePluginCss`, `createPluginUiLookController`, `PLUGIN_UI_LAYER_ORDER`; agent tool `plugin_ui_set_look` in `lifecycle/host-tools` |
| Trusted plugin export catalog | `@jini-ai/agent-plugins/site/exports/source` | `createPluginExportSource` (universal; injected asset reader and optional host identity policy) |
| Skills validation / installation | `@jini-ai/agentic/skills/install` | `createSkillInstaller` |
| Users, roles, grants and sessions | `@jini-ai/user-management/server` | `login`, `validateSession`, `buildIdentityRegistrations` |
| User/member/login screens | `@jini-ai/user-management/react` | `Users`, `Members`, `Login` |
| Media generation provider gateway | `@jini-ai/integrations/media-providers` | `createMediaProviderRegistry`, `createMediaDispatchEngine` |
| Media library and renditions | `@jini-ai/cms/media` | `MediaRecord`, `AssetBlobRecord` |
| Media publish contributor with injected host policy | `@jini-ai/cms/media/site/publish-content` | `createBoundMediaPublishContributor`, `MediaPublishBindings` |
| Credentialed HTTP and SSRF protection | `@jini-ai/integrations/credentialed-http` | makeCredentialedRequest; pair with platform/http/guarded |
| Webhooks and delivery retries | `@jini-ai/integrations/webhooks` | `enqueueDelivery`, `processDueDeliveries`, `startWebhookDeliveryWorker` |
| SQL kernels / migrations / store copy | `@jini-ai/db/kernel` | StorageKernel; use db/migrate and db/kernel/store-copy |
| Owner-scoped chat persistence | `@jini-ai/chat/store` | ChatStore; use store/sqlite, store/pglite or store/postgres |
| Run lifecycle / tool authorization gate | `@jini-ai/daemon` | `createRunLifecycle`, `createToolExecutor` |
| Selected Library files, notes and draft citations in one chat | `@jini-ai/daemon/conversation-references` | `createConversationReferences`, `buildConversationReferenceTools`; injected host selection verification, source reader and revocable grant storage |
| Boards / asset grids / tree browsers | `@jini-ai/ui` | ResourceBoard, AssetGrid, AssetTreeBrowser; retained families below |
| Versions / revisions / iframe reuse | `@jini-ai/ui` | VersionManagerModal, RevisionDiffCard, IframeKeepAliveProvider; retained families below |

## engine · `@jini-ai/core`

kernel · [README](packages/core/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/core/contracts/site/site-serving-gate` | Mount recovery gating through host middleware and response ports. | `mountSiteServingGate`, `dispatchSiteServingGate` | universal | Tovu: website |
| `@jini-ai/core` | Compose typed packs and register tools; shared auth, redaction and tool-registration rules. | `token`, `bindings`, `definePack`, `createDaemon`, `createToolRegistry` | universal | Tovu: desktop, website; Jini: agent-runtime, artifacts, capability-providers, cli, cms, commerce, daemon, db, desktop-host, devops, diagnostics, http-kit, integrations, mcp, server, sidecar, ui, user-management, vibecoding |
| `@jini-ai/core/composition` | Internal authorization gate for daemon/server only; external hosts must use ToolExecutor. | `authorizeToolInvocation`, `RequiredTokenIds`, `MissingTokenIds` | universal | Jini: daemon, server |
| `@jini-ai/core/gated-mutations` | Plan, confirm and execute mutations with bound, expiring, single-use approvals. | `authorizeForHooks`, `plan`, `confirm` | universal | Tovu: website |
| `@jini-ai/core/goals` | Check a saved attempt, claim one follow-up and signal scoped changes. | `createGoalEngine`, `bindGoalSettlement`, `createFeatureChangeSignal` | universal | none yet |
| `@jini-ai/core/approval-batch-chain` | Apply batch items that write the same target in order, each pinned to what the batch itself committed (never a re-read). | `createChainedBatchHandler` | universal | none yet |
| `@jini-ai/core/model-facing-tool-errors` | Turn approved domain failures into safe errors a model can act on. | `forbiddenRule`, `reclassifyToolError`, `withModelFacingErrors` | universal | Tovu: website |
| `@jini-ai/core/tool-call-text` | Plain-words sentences a model reads about how to call a tool (one builder per sentence). | `unknownToolSentence`, `toolFamilySentence`, `toolCallText` | universal | Jini: daemon, mcp |
| `@jini-ai/core/tool-input-repairs` | Declared input repairs: `clamp: true` on a bounded numeric property moves an out-of-range number to the nearest bound with a note; `obtainFrom` on a required property names the tool that lists its valid values, so a call missing it is told where to look; a gate check for mistyped declarations. | `clampDeclaredBounds`, `assertRepairKeywords`, `missingArgumentGuidance` | universal | Jini: core, mcp; Tovu: website |
| `@jini-ai/core/contribution-registry` | Own a contribution collection with replacement by key and detached snapshots. | `createContributionRegistry` | universal | none yet |
| `@jini-ai/core/provider-registry` | One keyed provider registry per contract (core throws, plugin contributions become refusals) plus shared `ProviderResult`/`ProviderContext`/`DomainRequirement` types. Frozen contract: [docs](packages/core/docs/provider-registry.md). | `createProviderRegistry`, `PROVIDER_ID_PATTERN`, `ProviderResult`, `ProviderContext`, `DomainRequirement` | universal | none yet |
| `@jini-ai/core/provider-entry` | Lazy operation and resource ports, read-side aliases, selection and traced invocation. [v1 module contract](packages/core/docs/provider-registry.md#v1-module-contract-additive) | `OperationPort`, `ResourcePort`, `defineProviderEntry`, `providerEntryValidator`, `selectProvider`, `createProviderIdAliases`, `invokeProvider` | universal | new provider seams |
| `@jini-ai/core/provider-entry/testkit` | Provider conformance and rendering without adapter data. | `runProviderEntryConformance`, `assertSharedRender` | universal | adapter tests |
| `@jini-ai/core/contracts/model` | Versioned shared models, adapter-owned JSON and required export loss reports. | `DomainModel`, `Doc`, `ExportResult` | universal | provider models |
| `@jini-ai/core/contracts/table` | Normalize JSON results to rectangular rows with formula escaping and row and cell limits. | `TableData`, `toTableData` | universal | tabular tool results |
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
| `@jini-ai/agent-runtime/providers/model-broker` | Pass through one native streaming request using a host-held key and record the usage estimate through a host ledger. | `createModelBroker`, `providerWire` | node | Host adoption pending |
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
| `@jini-ai/daemon/read-only-tools` | Fail closed on writes, including nested recovery dispatches. | `defaultDaemonMessages`, `constrainPrincipalToReadOnlyTools`, `principalIsReadOnlyConstrained` | node | Tovu: website |
| `@jini-ai/daemon/scheduler` | Inject scheduling without coupling session/run services to native timers. | `SchedulerPort` | universal | none yet |
| `@jini-ai/daemon/tool-audit` | Record tool attempts and tool-catalog audit events through injected sinks. | `describeInput`, `withToolAttemptAudit`, `searchToolsAuditDetail` | universal | none yet |
| `@jini-ai/daemon/surface-exchanges` | Bind human answers to actor/tool/channel; ask once or ask then report. | `createSurfaceExchangeStore`, `askOnce`, `askThenReport` | universal | none yet |
| `@jini-ai/daemon/session-coordination` | Coordinate conversation starts, live runs, stopping runs and session resumption. | `createLiveRunTracker`, `createConversationStartLock`, `waitForStoppingRuns` | universal | none yet |
| `@jini-ai/daemon/run-credentials` | Mint run-scoped credentials and enforce route/run ownership. | `createNodeCredentialCrypto`, `createRunScopedCredentials`, `ensureAgentDaemonToken` | node | Tovu: desktop |
| `@jini-ai/daemon/store/agent-sessions/sqlite` | Borrowed-kernel session store plus separate rich legacy SQLite sessions. | `createSqliteAgentSessionStore`, `getAgentSession`, `LEGACY_AGENT_SESSIONS_DDL` | node | Tovu: website; Jini: server, sqlite |
| `@jini-ai/daemon/store/agent-sessions/pglite` | Persist agent session IDs through a borrowed PGlite kernel. | `createPgliteAgentSessionStore` | node | Tovu: website |
| `@jini-ai/daemon/store/agent-sessions/postgres` | Persist agent session IDs through a borrowed Postgres kernel. | `createPostgresAgentSessionStore` | node | Tovu: website |

## server · `@jini-ai/db`

persistence-adapter · [README](packages/db/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/db/core` | Driver-free DB operations, restore-point contracts, row parsing and SQL constants. | `DbOpsPort`, `restorePointFilename`, `parseInt8`, `row` | universal | Tovu: website; Jini: chat, daemon, server |
| `@jini-ai/db/sqlite` | Inject/open SQLite handles; inspection, integrity and restore operations. | `openSqliteConnection`, `SqliteDbOpsAdapter`, `inspectSqliteDatabase` | node | Tovu: website; Jini: chat, daemon, registry, server |
| `@jini-ai/db/pglite` | Manage an embedded Postgres owner, private socket and owner lock. | `startPgliteOwner`, `runningPgliteOwner`, `acquireOwnerLock` | node | Tovu: website |
| `@jini-ai/db/kernel` | Kysely storage kernel, transactions, turn locks, introspection and storage operations. | `StorageKernel`, `buildKernel`, `TurnLock` | node | Tovu: website; Jini: chat, commerce, daemon |
| `@jini-ai/db/kernel/sqlite` | Build or open SQLite kernels using host-owned drivers. | `sqliteKernel`, `openSqliteFileKernel`, `openMemorySqliteKernel` | node | Tovu: website; Jini: chat |
| `@jini-ai/db/kernel/pglite` | Build embedded PGlite kernels and copy/restore storage. | `openPgliteKernel`, `pgliteOps`, `copyServedPgliteTo` | node | Tovu: website |
| `@jini-ai/db/kernel/postgres` | Build Postgres or PGlite-socket kernels and storage operations. | `openPostgresKernel`, `openPgliteSocketKernel`, `postgresOps` | node | Tovu: website |
| `@jini-ai/db/migrate` | Apply ordered, checksum-checked migrations to the host's ledger. | `assertValidSteps`, `hasLedger`, `runMigrations` | node | Tovu: website |
| `@jini-ai/db/package.json` | Read published package metadata; static JSON, no callable exports. | `name`, `version`, `exports` metadata | node | none yet |
| `@jini-ai/db/transfer` | Plan complete snapshots and transactional Postgres COPY using explicit host layouts. | `planTransfer`, `runCopy`, `createPsqlPostgresTarget` | node | Tovu: website |
| `@jini-ai/db/recovery/tool-registrations` | Bind recovery tools to injected gateway, authorization, lock and confirmation ports. | `bindRecoveryTools`, `buildRecoveryRegistrations`, `contributeRecoveryTools`, `RecoveryToolBindingDeps` | node | Tovu: website |
| `@jini-ai/db/tools` | Read/restore/transfer tool catalogs and handlers with injected authorization and surfaces. | `createDatabaseReadTools`, `createDatabaseTransferTools`, `createRestorePoint` | node | Tovu: website |
| `@jini-ai/db/kernel/store-copy` | Copy selected schemas between borrowed Postgres kernels after comparing ledgers. | `readCatalog`, `nonEmptyTables`, `assertLedgersAgree` | node | Tovu: website |

## server · `@jini-ai/http-kit`

transport · [README](packages/http-kit/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/http-kit` | Mount Express JSON route packs and guards; opens no listener. | `defineJsonRoute`, `mountJsonRoute`, `mountPackHttp` | node | Tovu: website; Jini: daemon, server |
| `@jini-ai/http-kit/local-access` | Open-by-default HTTP, MCP and upgrade admission with approval-gated unlocking. | `decideLocalAccess`, `createLocalAccessMiddleware`, `createLocalAccessUpgradeGuard`, `createLocalAccessModeStore`, `createLocalAccessSecretStore`, `createLocalAccessPack`, [guide](packages/http-kit/docs/guides/local-access.md) | node | Host composition |
| `@jini-ai/http-kit/rate-limit` | Async counters, bounded request windows and explicit proxy/client-IP policy. | `createMemoryCounterStore`, `createRateLimiter`, `resolveClientIp` | node | Tovu: website |
| `@jini-ai/http-kit/middleware` | Refuse oversized parsed JSON with a host-owned error envelope. | `rejectOversizedJsonBody` | node | Tovu: website |
| `@jini-ai/http-kit/observability` | Format request completion logs when the host enables logging. | `logCompletedRequest` | node | Tovu: website |

## server · `@jini-ai/infra`

persistence-adapter · [README](packages/infra/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/infra/events/outbox` | Host-composed event outbox: delivery, retry policy and drain scheduling. | `processOutbox`, `startOutboxDrainer`, `createNodeOutboxScheduler` | node | Tovu: website |
| `@jini-ai/infra/subject-erasure` | Ordered, replay-safe erasure coordination over a host-owned ledger and subject lane. | `createSubjectErasure`, `ErasureRepo`, `ErasureParticipant`, `ErasureReceipt` | universal | none yet |

## server · `@jini-ai/server`

host · [README](packages/server/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/server` | Compose a local daemon/listener with explicit security and memory or injected SQLite storage. | `createLocalNodeDaemon`, `composeJiniKernel` | node | none yet |
| `@jini-ai/server/storage` | Resolve backend configuration; does not select or open a driver. | `resolveSqliteBackendConfig` | node | none yet |
| `@jini-ai/server/store/projects/sqlite` | Legacy project CRUD and run/awaiting-input projections on a borrowed handle. | `listProjects`, `listLatestProjectRunStatuses`, `listLatestConversationRunStatuses` | node | none yet |

## platform · `@jini-ai/desktop-host`

host · [README](packages/desktop-host/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/desktop-host` | Desktop shell ports, host bridge, paths, logging, single instance and sidecar launch. | `DesktopHostPorts`, `getJiniHost`, `createNodeSidecarLauncher` | node (desktop) | none yet |
| `@jini-ai/desktop-host/electron` | Assemble injected Electron window, protocol, shell and render-service ports. | `createElectronDesktopHost`, `createElectronRenderService` | node (desktop) | none yet |
| `@jini-ai/desktop-host/shutdown` | Track pending teardown, drain/quit decisions and shutdown signal routing. | `createShutdownTracker`, `decideBeforeQuit`, `routeQuitSignals` | node | Tovu: desktop |
| `@jini-ai/desktop-host/electron/navigation-policy` | Admit navigation/popups only within the configured shell/guest origin policy. | `isSameOrigin`, `isExternalBrowserUrl`, `installAppWindowNavigationPolicy` | node (desktop) | Tovu: desktop |
| `@jini-ai/desktop-host/electron/updates` | Coordinate updater checks, restart decisions and multi-instance presence. | `createElectronUpdaterAdapter`, `createNodeUpdateTimers` | node (desktop) | Tovu: desktop |
| `@jini-ai/desktop-host/node-toolchain` | Build/write portable Node/npm/npx shims and host-named environments. | `assertCmdQuotable`, `buildNodeToolchainShims`, `writeNodeToolchain` | node | Tovu: desktop |
| `@jini-ai/desktop-host/electron/usability` | Find-in-page, zoom, spelling menus and remembered window bounds. | `registerFindInPageIpc`, `relayFindResults`, `sendFindToggle` | node (desktop) | Tovu: desktop |

## voice · `@jini-ai/voice`

capability · [README](packages/voice/README.md)

| Import | Capability | Key exports | Runtime | Host callers |
| --- | --- | --- | --- | --- |
| `@jini-ai/voice` | Transcription and capture contracts, push-to-talk state, and Space-hold rules. | `SpeechBridge`, `VoiceInputSource`, `nextPushToTalkState` | universal | Voice-enabled hosts |
| `@jini-ai/voice/react` | Host-bound mic and composer controls, with opt-in `/react/styles.css`. | `PushToTalkMicButton`, `useComposerVoiceInput` | browser | Voice-enabled hosts |
| `@jini-ai/voice/browser` | Web Audio PCM capture or bounded MediaRecorder capture for an injected transcriber. | `createPcmVoiceSource`, `createMediaRecorderVoiceSource` | browser | Voice-enabled hosts |
| `@jini-ai/voice/desktop`, `/desktop/preload` | Validated main-process IPC, PCM-to-WAV encoding, and narrow renderer bridge. | `registerNativeSpeechIpc`, `encodeMonoWav`, `createSpeechBridge` | desktop | Voice-enabled desktop hosts |
| `@jini-ai/voice/macos`, `/macos/speech-helper.swift` | On-device recognition and packaged Swift source. | `buildDefaultTranscriptionPort`, `createMacOnDeviceTranscriptionPort` | node | Voice-enabled desktop hosts |
| `@jini-ai/voice/providers/elevenlabs` | Voice catalog client, with injected transport and credentials. | `createElevenLabsVoiceClient` | node | Hosts listing provider voices |

## platform · `@jini-ai/platform`

abstraction · [README](packages/platform/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/platform` | Process supervision, PTYs, readiness and public URL/DNS guards. | `spawnBackgroundProcess`, `createTerminalService`, `assertSafePublicUrl`, `createValidatingLookup` | node | Jini: agent-runtime, capability-providers, daemon, devops, sidecar |
| `@jini-ai/platform/fetch-with-timeout` | Fetch with bounded deadlines and a recognizable timeout error. | `fetchWithTimeout` | node | Jini: agent-runtime, integrations, registry |
| `@jini-ai/platform/secrets` | Seal secrets with AES-GCM and explicit keyrings, storage and key-rotation policy. | `AesGcmSecretSealer`, `EnvOrFileKeyring`, `FixedSiteKeyKeyring` | node | Tovu: website |
| `@jini-ai/platform/secrets/credential-sets` | Secrets vault service, vault records and workspace-bound vault AAD; vendor credential contracts. | `SecretsVaultService`, `buildVaultAad`, `VendorCredentialSetRepoPort` | node | Tovu: website |
| `@jini-ai/platform/secrets/root-key/site-keyring-copy` | Site-key rejection diagnostics and recovery advice with injected host wording. | `createSiteKeyringCopy` | node | Tovu: website |
| `@jini-ai/platform/secrets/testing` | In-memory/fixed keyrings for fixtures. | `InMemoryKeyring`, `FixedRootKeyKeyring` | node | none yet |
| `@jini-ai/platform/http/guarded` | Guard outbound requests, validate peers/redirects and pin vetted DNS addresses. | `createHttpClient`, `classifyAddress`, `createNodeGuardedHttpPorts` | node | Tovu: website; Jini: integrations |
| `@jini-ai/platform/mail` | Mail templates, purpose/lane gates, sender identity, provider resolution, domain verification, delivery policy, feedback ingestion, activity and suppression operations. | `wrapMailerWithPurposeGate`, `createMailSenderIdentityResolver`, `createResolvedMailer`, `createSenderDomainVerification`, `createMailPolicyWrapper`, `createMailFeedbackIngest`, `listMailActivity` | node | Tovu: website |
| `@jini-ai/platform/mail/smtp` | SMTP adapter over an injected native transport/module and clock. | `SmtpMailerAdapter`, `createNodemailerSmtpTransport` | node | Tovu: website |
| `@jini-ai/file-processor` | Model-independent reads of approved paths and conversation attachments, plus opt-in document extraction and export. | `createFileReader`, `buildFileReadTool`, `FileExtractor`, `FileExporter` | node | Optional host binding for CMS raw text |
| `@jini-ai/platform/fs/guarded-reader` | Bounded filesystem reads with roots, deny rules and traversal limits. | `createNodeGuardedReaderFilesystem`, `createGuardedFileReader` | node | Tovu: website |
| `@jini-ai/platform/fs/durable-json` | Atomic JSON replacement, corruption/quarantine handling and coordinated updates. | `createNodeDurableJsonPorts`, `createDurableJsonFile`, `salvageJsonPrefix` | node | Tovu: desktop |
| `@jini-ai/platform/fs` | Atomic file/JSON writes, path containment, env-line helpers and shared file locks. | `writeFileAtomic`, `writeJsonFileAtomicAsync`, `resolvePathWithin`, `upsertEnvLine` | node | Jini: mcp, sidecar |
| `@jini-ai/platform/fs` | Configurable shared directory homes, atomic registries, PID running leases and verified moves; reuses durable JSON/file locks. | `resolveDirectoryHome`, `createNodeDirectoryWorkspace`, `createDirectoryRegistry`, `createDirectoryRunningLock`, `selectWorkspaceDirectory`, `moveDirectoryVerified` | node | Tovu: website, desktop, dev scripts |
| `@jini-ai/platform/net` | Shared private-IP, IPv6, loopback and external-provider hostname policies. | `isPrivateAddress`, `expandIpv6`, `isLoopbackApiHost` | node | Tovu: website; Jini: agent-runtime, cli, http-kit, integrations, mcp |
| `@jini-ai/platform/fs/file-lock` | Sync/async cross-process locks with ownership checks and stale-owner policy. | `isContendedLockError`, `isLockStale`, `withFileLockSync` | node | Tovu: website; Jini: agent-plugins |

## platform · `@jini-ai/sidecar`

process-bridge · [README](packages/sidecar/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/sidecar` | Allocate ports, supervise child processes and discover live daemons. | `allocatePort`, `createDaemonSupervisor`, `readLiveDaemonRegistryRecord`, `publishDoor`, `discoverDoor` | node | Tovu: website; Jini: cli, server |
| `@jini-ai/sidecar/respawn-policy` | Decide bounded backoff, restart or refusal after a helper-process failure. | `createRespawnPolicy` | universal | Tovu: website |
| `@jini-ai/sidecar/supervisor` | Supervise a daemon via explicit process, clock, scheduler and reporting ports. | `createDaemonSupervisor` | universal | Tovu: website |
| `@jini-ai/sidecar/supervisor/node` | Native process, registry and scheduler adapters for the supervisor. | `createSupervisorRegistry`, `createNodeDaemonProcessAdapter`, `createNodeSupervisorScheduler` | node | Tovu: website |

## chat · `@jini-ai/chat`

state · [README](packages/chat/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/chat` | Framework-free chat contracts, transcript projection and streaming parsers; same owner as core. | `ChatTransport`, `buildTranscript`, `parsePartialJson`, `parseQuestionForm` | universal | none yet |
| `@jini-ai/chat/testing` | Synthetic long transcripts for explicit local/staging checks. | `createLongTranscriptFixture` | universal | none yet |
| `@jini-ai/chat/core` | Message/transport contracts, transcripts, partial JSON, question forms and tool/artifact parsing. | `ChatTransport`, `buildTranscript`, `parsePartialJson`, `parseQuestionForm` | universal | Tovu: admin, desktop, site-chat, website |
| `@jini-ai/chat/react` | Chat hooks, composer/pane components and agentic surface cards over injected transport. | `ChatPane`, `useRunStream`, `registerToolRenderer` | browser | Tovu: admin, desktop, site-chat |
| `@jini-ai/chat/react/styles/reference.css` | Optional reference chat stylesheet; no JavaScript exports. | stylesheet | browser | none yet |
| `@jini-ai/chat/store` | Async owner-scoped conversation/message store contracts and paging errors. | `ChatStore`, `ChatOwnerScope`, `ChatStoreError` | universal | Tovu: website |
| `@jini-ai/chat/store/sqlite` | Borrowed-kernel scoped chat store/maintenance; explicit legacy history DDL helper. | `createSqliteChatStore`, `createSqliteChatMaintenance`, `createChatHistoryStore` | node | Tovu: website; Jini: sqlite |
| `@jini-ai/chat/store/pglite` | Borrowed PGlite chat store and bounded maintenance. | `createPgliteChatStore`, `createPgliteChatMaintenance` | node | Tovu: website |
| `@jini-ai/chat/store/postgres` | Borrowed Postgres chat store and bounded maintenance. | `createPostgresChatStore`, `createPostgresChatMaintenance` | node | Tovu: website |
| `@jini-ai/chat/core/run-events` | Translate daemon wire events to chat events and terminal notices. | `asString`, `parseUsageEvent`, `translateRunAgentPayload` | universal | none yet |
| `@jini-ai/chat/core/ag-ui` | Project chat/run events into AG-UI and close interrupted message boundaries. | `createAgUiTranslationState`, `translateAgentEventToAgUi`, `closeAgUiRun` | universal | none yet |
| `@jini-ai/chat/server/ag-ui/run-input` | Parse and bound an inbound AG-UI run request: history, ids, forwarded agent and tab binding. | `resolveAgUiRunInput`, `resolveAgUiMessages` | universal | none yet |
| `@jini-ai/chat/core/ag-ui/reduction` | Reduce AG-UI events back into chat events, accumulating tool-call arguments per run. | `createAgUiToAgentTranslationState`, `translateAgUiEventToAgentEvent` | universal | none yet |
| `@jini-ai/chat/server/turn-dedupe` | Bound process-local admission by scope, user turn and provider attempt; release unspent failures and acknowledge repeated delivery. | `createTurnDedupe`, `TurnDedupePort`, `TurnAdmission` | universal | V2: pending adoption |
| `@jini-ai/chat/react/embed` | Mount an embeddable chat widget with host copy and header. | `EmbedChatWidget`, `mountEmbedChat` | browser | none yet |
| `@jini-ai/chat/browser/session-store` | Persist embed/session state through browser storage ports. | `createBrowserSessionStore` | browser | none yet |
| `@jini-ai/chat/browser/frontend-session-bridge` | Framework-free, scoped page-control transport shared by React and vanilla hosts. | `createFrontendSessionBridge`, `openFetchFrontendStream` | browser | Tovu: site-chat |
| `@jini-ai/chat/store/legacy` | Local-project chat session-mode vocabulary. | `ChatSessionMode` | universal | Jini: sqlite |
| `@jini-ai/chat/store/legacy/sqlite` | Synchronous legacy conversation/message CRUD and unchanged DDL. | `listConversations`, `upsertMessage`, `LEGACY_CHAT_DDL` | node | Jini: server, sqlite |

## admin · `@jini-ai/admin`

state · [README](packages/admin/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/admin/shell/lib/durable-run-subscription` | Bind an injected durable follower and host notices to shared run bindings with page activity tracking. | `bindDurableRunSubscription` | browser | Tovu: admin |
| `@jini-ai/admin/screens/plugins/agent-plugins-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createAgentPluginsBinding`, `AgentPluginsBinding` | browser | Tovu: admin |
| `@jini-ai/admin/screens/plugins/plugins-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createPluginsBinding`, `PluginsBinding` | browser | Tovu: admin |
| `@jini-ai/admin/screens/providers/providers-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createProvidersBinding`, `ProvidersBinding` | browser | Tovu: admin |
| `@jini-ai/admin/screens/settings/external-mcp-settings-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createExternalMcpSettingsHooks`, `createExternalMcpSettingsKit`, `createExternalMcpSettingsDeps` | browser | Tovu: admin |
| `@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding` | Composes the admin dock with package defaults and injected host ports; preserves all hook overrides. | `bindAssistantDockShell`, `AssistantDockBinding`, `AssistantDockBindingOptions` | browser | Tovu: admin |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config-ledger.hooks` | Injected dock execution/discovery behavior. | `EXECUTION_CONFIG_MAX_AGE_MS`, `useExecutionConfigLedger` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config.hooks` | Injected dock execution/discovery behavior. | `UseExecutionConfig`, `DockExecutionConfigPort`, `ExecutionWrite`, `bindExecutionConfig`, `useStoredAdminKey`, `useExecutionConfig` | browser | Tovu: admin |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/byok-runtime.hooks` | Injected dock execution/discovery behavior. | `UseByokRuntime`, `useByokModels`, `useByokRuntime` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/local-cli-selection.hooks` | Injected dock execution/discovery behavior. | `UseLocalCliSelection`, `useLocalCliSelection` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/composer-discovery.hooks` | Injected dock execution/discovery behavior. | `UseComposerCapabilities`, `useComposerCapabilities`, `useComposerDiscoverySelect` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/composer-files.hooks` | Injected dock execution/discovery behavior. | `withSizeRefusalCopy` | browser | none yet |
| `@jini-ai/admin` | Framework-free admin panel/route/transport contracts; same owner as core. | `AdminPanel`, `resolvePanels`, `buildNav` | universal | none yet |
| `@jini-ai/admin/core` | Panel registry, navigation, route matching, permission display rules and HTTP transport. | `AdminPanel`, `resolvePanels`, `buildNav`, `createHttpTransport` | universal | Tovu: admin |
| `@jini-ai/admin/browser` | Browser navigation, internal-link interception and shell History API wiring. | `installInternalLinkInterceptor`, `navigate`, `readRoutePath` | browser | none yet |
| `@jini-ai/admin/pages/page-editor-host` | Assemble page editor chrome and rules with injected UI/CMS, theme and host hooks. | `bindPageEditorHost`, `PageEditorHostBinding` | browser | Tovu: admin |
| `@jini-ai/admin/pages/hooks/page-editor-host.hooks` | Bind page editor shell hooks and rules with injected API, theme, locale, browser and navigation ports. | `bindPageEditorHostHooks`, `PageEditorHostHooksBinding` | browser | Tovu: admin |
| `@jini-ai/admin/react` | Admin React hooks, primitives and screens; shared controls use ui-kit. | `AdminShell`, `Sidebar`, `ConfirmButton` | browser | Tovu: admin; Jini: user-management |
| `@jini-ai/admin/react/shell` | Session-gated admin shell with derived panels, navigation and assistant slot. | `AdminShell`, `useAdminShellSession` | browser | none yet |
| `@jini-ai/admin/react/shell/appearance` | Bind injected settings and theme hooks to a shared appearance draft store and refresh scope. | `bindAdminAppearance`, `createAppearanceDraftStore`, `useAdminAppearance`, `useSettingsAppearance` | browser | Tovu: admin |
| `@jini-ai/admin/shell/lib/paint-admin-accent` | Paint or clear accent tokens using an injected contrast resolver; bind the appearance hook painter contract. | `paintAdminAccent`, `createAdminAccentPainter` | browser | Tovu: admin |
| `@jini-ai/admin/react/entities` | Schema-driven entity list/detail/create/edit panels with injected registries. | `EntityList`, `EntityEdit`, `createEntityPanel` | browser | none yet |
| `@jini-ai/admin/browser/shell-navigation` | Query-preserving browser navigation for the admin shell. | `createAdminShellNavigation` | browser | Tovu: admin |
| `@jini-ai/admin/core/module` | Declare composable modules, required ports, routes and controller ownership. | `adminPort`, `defineAdminModule`, `createAdmin` | universal | Tovu: admin; Jini: user-management |
| `@jini-ai/admin/core/settings-tabs` | Injected ledger codecs for instructions, notifications, consent, appearance, locale and interface preferences; consent event adapter with injected browser access. | `createSettingsTabs`, `createPrivacyConsentBrowserAdapter`, `DEFAULT_INSTRUCTIONS`, `DEFAULT_PRIVACY`, `AppearanceConfig`, `InterfaceConfig` | universal | Tovu: admin |
| `@jini-ai/admin/react/bind-react` | Bind module pages/tab views to a React renderer. | `bindReact` | browser | Tovu: admin |
| `@jini-ai/admin/react/use-controller` | Subscribe React to a module controller without reimplementing its state. | `useController` | browser | none yet |
| `@jini-ai/admin/react/overlays` | Owned overlay controller and portal host. | `createOverlayController`, `OverlayHost` | browser | Tovu: admin |
| `@jini-ai/admin/media` | Media library module, controllers and injected asset/provider ports. | `mediaModule`, `mediaApiToken`, `mediaProvidersToken` | universal | Tovu: admin |
| `@jini-ai/admin/media/react` | React media library page bound to the media module. | `media`, `useMediaPorts` | browser | Tovu: admin |
| `@jini-ai/admin/media/adapters/http` | Adapt host HTTP transport to the media API. | `createHttpMediaApi` | universal | Tovu: admin |
| `@jini-ai/admin/media/adapters/memory` | In-memory media assets/providers for fixtures and previews. | `createMemoryMediaApi`, `createMemoryMediaProviders` | universal | none yet |
| `@jini-ai/admin/media/conformance` | Media API conformance scenarios; explicit validation helper. | `runMediaApiConformance` | universal | none yet |
| `@jini-ai/admin/screens/settings/settings-ui-bindings` | Adapt injected settings kit components and render a version-only About panel with host copy. | `createSettingsUiKitAdapters`, `bindSettingsAboutPanel` | browser | Tovu: admin |
| `@jini-ai/admin/shell/hooks/use-conversation-deep-link` | Build encoded conversation links and admit only owner-visible conversations. | `createConversationLinkBuilder`, `createOwnedConversationLookup`, `useApplyConversationDeepLink` | browser | Tovu: admin |
| `@jini-ai/admin/screens/storage/storage-screen-bindings` | Bind storage screens, safe error reporting and page-title restoration through ports. | `bindStorageScreen`, `createStorageReporter`, `createStorageDocumentTitle` | browser | Tovu: admin |
| `@jini-ai/admin/contracts/*` | Focused framework-free editor/menu/domain contracts; wildcard import family. | `credentialManagementToken`, `mediaPickerToken`, `playgroundRenderTargetToken` | universal | Tovu: admin |
| `@jini-ai/admin/security` | Credential/access-token/root-key module and controllers; host owns secure operations. | `securityModule`, `securityMessagesEn`, `createAccessTokensController` | universal | none yet |
| `@jini-ai/admin/security/react` | React security panels over injected security ports. | `security`, `useSecurityPorts` | browser | none yet |
| `@jini-ai/admin/security/react/live/security-panel-bindings` | Assemble injected credential, site-key and owner-auth panels; hosts supply all components, hooks, ports and product copy. | `createSecurityPanelFactory` | browser | Tovu: admin |
| `@jini-ai/integrations/react/credentials/OtherCredentialsSection` | Credential rows with injected locale, removal dialog and host copy; bind once for stable component identity. | `OtherCredentialEntry`, `bindOtherCredentialEntry` | browser | Tovu: admin |
| `@jini-ai/admin/security/adapters/http` | HTTP adapters for tokens, other credentials and root keys. | `createHttpSecurityApi`, `createHttpOtherCredentials`, `createHttpRootKey` | universal | none yet |
| `@jini-ai/admin/security/adapters/memory` | In-memory security APIs for fixtures and previews. | `createMemorySecurityApi`, `createMemoryOtherCredentials`, `createMemoryRootKey` | universal | none yet |
| `@jini-ai/admin/security/conformance` | Security API conformance scenarios; explicit validation helper. | `runSecurityApiConformance` | universal | none yet |
| `@jini-ai/admin/agent-plugins` | Agent-plugin administration module, state and activation contracts. | `agentPluginsModule`, `createAgentPluginsController`, `AgentPluginsState` | universal | none yet |
| `@jini-ai/admin/agent-plugins/react` | React plugin list/details/activation views. | `agentPlugins`, `useAgentPluginsPorts` | browser | none yet |
| `@jini-ai/admin/agent-plugins/adapters/http` | HTTP adapter for plugin administration. | `createHttpAgentPluginsApi` | universal | none yet |
| `@jini-ai/admin/agent-plugins/adapters/memory` | In-memory plugin administration adapter. | `createMemoryAgentPluginsApi` | universal | none yet |
| `@jini-ai/admin/agent-plugins/conformance` | Agent-plugin API conformance scenarios; explicit validation helper. | `runAgentPluginsApiConformance` | universal | none yet |

## canvas · `@jini-ai/canvas`

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/canvas` | Authorize design commands, revision writes, restore, prototype flow, linked content, tokens and artifact output. | `createDesignCanvas`, `stepFlow`, `createCanvasHtmlPort` | universal | host app |
| `@jini-ai/canvas/board` | Project editable screens, layout, free drawing, selection and offline document cards. | `BoardCanvas`, `ScreenFrame`, `BoardStorePort` | browser | host app |
| `@jini-ai/canvas/sql` | Persist board snapshots and checkpoints on a host-injected database kernel. | `createSqlCanvasStore`, `createSqlBoardStore`, `canvasMigrations` | node | host app |
| `@jini-ai/canvas/adapters/browser-capture` | Capture authorized offline pages with bounded CSS-pixel geometry. | `createBrowserCapture`, `createBrowserCaptureScreenshot` | browser | host app |
| `@jini-ai/canvas/sketch-editor` | Sketch scene rendering and save/export, with an injected engine. | `SketchEditor`, `SketchEditorEnginePort` | browser | host app |
| `@jini-ai/canvas/annotation-canvas` | Mark and annotate host content; inject capture and submission. | `AnnotationCanvas`, `AnnotationCanvasPort` | browser | host app |
| `@jini-ai/canvas/views/core` | Versioned A2UI pages, validation, ordered edits, merge and discovery wiring. | `compileCanvas`, `editCanvas`, `rebaseCanvas`, `createCanvasCatalog` | universal | host supplies a catalog builder |
| `@jini-ai/canvas/views` | Live page, inert preview, palette/settings and revisioned page editing. | `ViewCanvas`, `CanvasEditor`, `CanvasPageStorePort` | browser | host supplies renderer and storage ports |
| `@jini-ai/canvas/html-editor` | Interactive HTML editing with injected engine and source-range parser. | `InteractiveHtmlEditor`, `HtmlEditorDependencies` | browser | Admin tests |
| `@jini-ai/canvas/adapters/excalidraw` | Bind the stock sketch and board engines and their CSS. | `realSketchEditorEngine`, `excalidrawBoardScene`, `SketchEditor` | browser | host app |
| `@jini-ai/canvas/adapters/grapesjs` | Bind the stock HTML editor, source parser and editor CSS. | `InteractiveHtmlEditor`, `findEditorBlockOpening` | browser | Jini: admin tests; host app |

## ui · `@jini-ai/ui`

react-library · [README](packages/ui/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/ui` | Reusable React features: boards, versions, dialogs, menus, dropzones and i18n. | `ResourceBoard`, `TabbedDialog`, `CommandPalette` | browser | Tovu: admin; Jini: admin, chat |
| `@jini-ai/ui/core` | Framework-free feature rules/ports for settings, agents, connectors, media and memory. | `ExecutionPort`, `DetectedAgent`, `resolveInitialActiveTabId` | universal | Tovu: admin |
| `@jini-ai/ui/mcp-ui` | Host official MCP-UI iframes with lifecycle, messaging and tool-call coordination. | `McpUiHost`, `useMcpUiHost` | browser | Jini: chat |
| `@jini-ai/ui/mcp-ui/surfaces` | Build forms and approval cards without React. | `buildFormSurface`, `buildConfirmationSurface`, `buildOutcomeSurface` | universal | Tovu: admin, website |
| `@jini-ai/ui/mcp-ui/secret-card` | One shared prepare/form/save/report lifecycle for human-only secret cards. | `defineSecretCardTool` | universal | none yet |
| `@jini-ai/ui/interactive-ui` | Render registered interactive component families with optional Radix/chart peers. | `DEFAULT_INTERACTIVE_UI_REGISTRY`, `NativeDataTable`, `ShadcnDataTable` | browser | Jini: chat |
| `@jini-ai/ui/interactive-ui/manifests` | Framework-free component manifests and prop schemas for tool builders. | `ALL_MANIFESTS`, `InteractiveComponentManifest` | universal | Tovu: website |
| `@jini-ai/ui/a2ui` | Build a catalog from registered UI components. | `buildA2uiCatalogFromRegistry` | browser | Jini: chat |
| `@jini-ai/ui/renderers` | Artifact renderer registry, Markdown/media/code and sandboxed HTML previews. | `RendererRegistry`, `createDefaultRendererRegistry`, `renderMarkdownToSafeHtml` | browser | Tovu: admin |
| `@jini-ai/ui/interactive-ui.css` | Interactive surface styling; no JavaScript exports. | stylesheet | browser | none yet |
| `@jini-ai/ui/settings-dialog.css` | Settings-dialog shell/tab styling; no JavaScript exports. | stylesheet | browser | Tovu: admin |
| `@jini-ai/ui/tabbed-dialog.css` | Generic tabbed-dialog styling; no JavaScript exports. | stylesheet | browser | none yet |
| `@jini-ai/ui/remixicon.css` | Remix icon styling; no JavaScript exports. | stylesheet | browser | none yet |
| `@jini-ai/ui/admin-widgets` | Rich select, info tips, expandable content, image previews and coming-soon widgets. | `Select`, `InfoTip`, `SeeMore`, `ImagePreviewModal` | browser | Tovu: admin; Jini: admin, user-management |
| `@jini-ai/ui/panel-kit` | Focus/dirty/async/serial-write helpers, timestamp formatting and panel infrastructure. | `useFocusTrap`, `useDirtyGuard`, `useSerialWrites`, `formatTimestamp` | browser | Tovu: admin; Jini: commerce, user-management |
| `@jini-ai/ui/fetch-query` | React provider, cached loaders, mutations and invalidation hooks over core/fetch; deprecated neutral type re-exports. | `FetchQueryProvider`, `useFetchQuery`, `useFetchMutation`, `useCachedLoader` | browser | Tovu: admin |
| `@jini-ai/ui/tab-strip` | Controlled tab bar, keyboard navigation and horizontal scrolling. | `TabBar`, `useTabBarKeyboard`, `useScrollableTabStrip` | browser | Tovu: admin |
| `@jini-ai/ui/sortable` | Versioned navigation order, stable handles and replayable move commands. | `parseSortableOrder`, `applySortableCommand`, `describeSortable` | universal | none yet |
| `@jini-ai/ui/sortable/react` | Host-rendered reorderable groups and rows with keyboard, touch and mouse sensors. | `SortableGroups`, `SortableGroup`, `SortableItem`, `useSortableOrder` | browser | none yet |
| `@jini-ai/ui/sortable/style.css` | Optional base styles for hosts that do not supply their own. | stylesheet | browser | none yet |
| `@jini-ai/ui/admin-widgets.css` | Admin widget styling; no JavaScript exports. | stylesheet | browser | Tovu: admin |
| `@jini-ai/ui/theme` | Validate/apply palettes, fonts and density; resolve user/system color scheme. | `AdminTheme`, `validateAdminTheme`, `applyAdminTheme`, `resolveColorScheme` | browser | Jini: admin |
| `@jini-ai/ui/styles/*` | Shared style assets including variables.css and admin.css; wildcard family. | `variables.css`, `admin.css` | browser | none yet |

Retained families exported from `@jini-ai/ui` (root); these are features, not additional package export subpaths.

| Family / source | What it does | Key exports | Runtime | Used by |
|---|---|---|---|---|

## ui · `@jini-ai/ui-kit`

state · [README](packages/ui-kit/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/ui-kit` | Framework-free component contract, agent attrs, guarded confirmation controller. | `KIT_CONTRACT`, `createConfirmController`, `needs` | universal | Jini: user-management |
| `@jini-ai/ui-kit/react` | Injectable component facades, provider, overlays, guarded confirmation. | `KitProvider`, `Button`, `Select`, `ConfirmDialog`, `Tabs`, `Menu` | browser | Tovu: admin; Jini: admin, user-management |
| `@jini-ai/ui-kit/react/native` | Native default implementations of the 16 implemented kit controls. | `nativeKit` | browser | none yet |
| `@jini-ai/ui-kit/react/native/styles.css` | Optional native kit stylesheet in jini.kit layer; no JavaScript exports. | stylesheet | browser | none yet |

## capability · `@jini-ai/analytics`

analytics · [README](packages/analytics/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/analytics` | Privacy-bounded visitor-hit normalization/ingestion, daily salts and storage ports. | `ingestHit`, `normalizeIngestContext`, `deriveDailySalt`, `LocalBufferSink` | node | Tovu: website |

## capability · `@jini-ai/artifacts`

artifact-store · [README](packages/artifacts/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/artifacts` | Artifact-store port, manifests, publication/regression guards and streaming text suppression. | `ArtifactStore`, `createInMemoryArtifactStore`, `assertArtifactPublicationAllowed`, `createTaggedTextSuppressor` | universal | none yet · **AVAILABLE, unused: keep (owner 10-07)** |

## capability · `@jini-ai/capability-providers`

provider-adapters · [README](packages/capability-providers/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|

## capability · `@jini-ai/cms`

content-model · [README](packages/cms/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/cms/react/widgets/WidgetConfigFields/MediaContentEditor` | Structured media and HTML editor with injected preview, media library, components and hooks. | `bindMediaContentEditor`, `MediaContentEditor`, `MediaContentEditorProps` | browser | Tovu: admin |
| `@jini-ai/cms/admin-http/routes/external-mcp/oauth` | Mount external MCP sign-in, saved selections and device polling through injected admission ports. | `registerExternalMcpOAuthConnectRoutes`, `registerExternalMcpOAuthPollRoute` | universal | Tovu: website |
| `@jini-ai/cms/admin-http/routes/plugins/install` | Authorize folder/ZIP preview and install before consuming upload bytes. | `registerPluginInstallRoutes`, `readZipUpload` | universal | Tovu: website |
| `@jini-ai/cms/admin-http/routes/posts/template-preview-render` | Preview authorized content through injected bare-page and theme renderers. | `createPostPreviewRenderer`, `TemplatePreviewRenderError` | universal | Tovu: website |
| `@jini-ai/cms/admin-http/routes/publish-content/peer-transport` | Resolve per-request peer calls and mount plan, confirm and execute with live-site preflight. | `createPeerCallResolver`, `registerPublishContentPeerPushRoutes`, `respondWithPeerActionError` | universal | Tovu: website |
| `@jini-ai/cms/admin-http/routes/system/publish-site/trigger` | Gate publish config, consent, domain changes and the shared run slot. | `registerPublishTriggerRoute` | universal | Tovu: website |
| `@jini-ai/cms/admin-http/routes/system/publish-site/destinations` | List destinations with request-scoped publishing-trust authorization. | `registerPublishDestinationsRoute` | universal | Tovu: website |
| `@jini-ai/cms/public-http/routes/members/route-binding` | Bind host registration and request preflight without a server framework dependency. | `memberPreflightApp` | universal | Tovu: website |
| `@jini-ai/cms/public-http/routes/site/media-serving-binding` | Bind live media repositories, access evidence and hashing to the shared public media handlers. | `createPublicMediaRouteBinding`, `PublicMediaBindingDeps` | node | Tovu: website |
| `@jini-ai/cms/react/widgets/WidgetConfigFields/WidgetConfigFields` | Injected widget/entry editor view. | `WidgetConfigFieldsProps`, `WidgetConfigFields` | browser | none yet |
| `@jini-ai/cms/react/collections/CollectionEntryEditor` | Injected widget/entry editor view. | `CollectionEntryEditorProps`, `CollectionEntryViewController`, `CollectionEntryEditor` | browser | none yet |
| `@jini-ai/cms` | Content kernel contracts and services; same framework-free owner as core. | `executeCommand`, `EventBusPort`, `OutboxPort` | universal | none yet |
| `@jini-ai/cms/public-http/routes/site/pages/response-markup` | Partial placement and ordered link/form-feedback finalization with injected validation, slot defaults, hostname and copy. | `createPublicPageWidgetRenderer`, `finishPublicPageFormResult` | universal | Tovu: website |
| `@jini-ai/cms/core` | Content events/outbox contracts, audited commands, registries and domain ports. | `executeCommand`, `EventBusPort`, `OutboxPort` | universal | Tovu: website; Jini: cms-forms, commerce |
| `@jini-ai/cms/forms` | Forms definitions, submissions and delivery planning. | `createFormDefinition`, `planFormDeliveries` | universal | Tovu: website |
| `@jini-ai/cms/navigation` | Navigation trees, target validation and audited navigation mutations. | `createNavMenuReadModel`, `menuVersionConflictError`, `createMenu` | universal | Tovu: website |
| `@jini-ai/cms/media` | Media/rendition services, blob storage, transforms and journaled garbage collection. | `MediaRecord`, `AssetBlobRecord`, `computeBlobStorageKey` | node | Tovu: website |
| `@jini-ai/cms/workspace` | Workspace validation, creation and lifecycle through host repositories. | `createWorkspace`, `validateWorkspaceNameAndSlug`, `updateWorkspace` | universal | Tovu: website |
| `@jini-ai/cms/entries` | Validate and author/update content entries with explicit content-type/actor context. | `listEntries`, `validateFieldsAgainstSchema`, `selectVisibleEntryFields` | universal | Tovu: website |
| `@jini-ai/cms/content-types` | Define fields, storage/index policy and content-type schema transitions. | `isContentTypeFieldKind`, `isIndexableFieldKind`, `listContentTypes` | universal | Tovu: website |
| `@jini-ai/cms/taxonomy` | Terms, hierarchies and content associations with cycle/scope checks. | `wouldCreateCycle`, `validateContentJoin`, `validateHierarchyAssignment` | universal | Tovu: website |
| `@jini-ai/cms/presentation` | Presentation/theme selection through host settings repositories. | `getPresentationSettings`, `setActiveTheme` | universal | Tovu: website |
| `@jini-ai/cms/media/import` | Bound and validate outbound image downloads and sniffed content. | `parseImportUrl`, `buildImportFilename`, `validateImageBytes` | universal | Tovu: website |
| `@jini-ai/cms/media/site-generation/tool-registrations` | Media generation tools over injected vendor, credential, HTTP and storage ports. | `bindMediaGenerationTools`, `buildMediaGenerationRegistrations`, `contributeMediaGenerationTools` | node | Tovu: website |
| `@jini-ai/cms/media/site-generation/bindings-contracts` | Shared host dependency contract for media generation; contains no vendor implementation. | `MediaGenerationHostToolDeps` | universal | Tovu: website |
| `@jini-ai/cms/media/site-import/bindings` | Bind guarded remote, local and staged imports with host limits and filesystem policy. | `bindMediaImportTools`, `MediaImportToolDeps` | universal | Tovu: website |
| `@jini-ai/cms/media/site/import-video-conversion` | Keep originals and bind buffered/staged web copies to injected converter ports and host link copy. | `bindVideoImportUploaders`, `VideoImportHostOptions`, `withVideoConversionOnImport` | node | Tovu: website |
| `@jini-ai/cms/media/site/publish-content` | Media publish planning, validation, application and undo with injected hash/blob bindings. | `bindMediaPublishContributor`, `contributeMediaPublish` | node | Tovu: website |
| `@jini-ai/cms/http/settings` | Mount settings routes and resumable change feed with host paths/security. | `resolveTargetWorkspaceId`, `resolveUserLayerReadTarget`, `respondToSettingsError` | node | Tovu: website |
| `@jini-ai/cms/posts/tool-registrations` | Bind post tool contributors to injected host policy, catalogs and runtime ports. | `bindPostTools`, `buildPostRegistrations` | universal | Tovu: website |
| `@jini-ai/cms/posts/post-tool-deps` | Shared host/runtime dependency contracts for post tool bindings. | `PostToolHost`, `PostToolRuntimeDeps` | universal | Tovu: website |
| `@jini-ai/cms/trash` | Soft delete, restore and leased purge/sweep using host entity adapters. | `computePurgeAfter`, `createTrashService`, `bindForgetRemovedEntity`, `bindTrashItemTool`, `TrashItemHostDeps`, `TrashItemHostDelegate` | universal | Tovu: website |
| `@jini-ai/cms/trash/permanent/tool-registrations` | Bind permanent-delete contributors to injected confirmation, catalog and preparation ports. | `bindPermanentDeleteTools`, `PermanentDeleteToolHost`, `PermanentDeleteRuntimeDeps` | universal | Tovu: website |

## capability · `@jini-ai/cms-forms`

content-model · [README](packages/cms/forms/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|

## capability · `@jini-ai/commerce`

commerce · [README](packages/commerce/README.md) · [source map](packages/commerce/source-map.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/commerce` | Catalog/checkout/webhook inbox/status mapping; commerce remains off in production composition. | `checkout`, `ingestProviderEvent`, `toSiteProducts`, `readCommerceStatus` | universal | Tovu: website |
| `@jini-ai/commerce/repo` | Borrowed Kysely catalog repositories; host owns unchanged commerce tables. | `commerceProductRepoFor`, `commercePriceRepoFor`, `commerceOrderRepoFor` | node | Tovu: website |
| `@jini-ai/commerce/http` | Mount explicitly opted-in raw-byte signed payment webhooks before JSON parsing. | `registerPaymentsWebhookRoute` | node | none yet |
| `@jini-ai/commerce/react` | Unregistered read-only Payments overview with host-injected locale. | `Payments` | browser | none yet |
| `@jini-ai/commerce/tools` | Explicit opt-in read-only commerce status tool contributor. | `contributeCommerceGetStatusTools` | universal | none yet |

## capability · `@jini-ai/cookie-consent`

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/cookie-consent/site/runtime` | Shared publication, document assets, public consent routes, receipts and collectors through injected host ports. | `createSiteConsentRuntime` | universal | Tovu: website |

## capability · `@jini-ai/devops`

devops · [README](packages/devops/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/devops/deploy/site/static-publish/admin-publish-read` | Bind target/config reads and credential readiness previews to host registry and inspection ports. | `createAdminPublishRead`, `publishTargetsFor`, `credentialChoice` | universal | Tovu: website |
| `@jini-ai/devops/deploy/site/static-publish/publish-run` | Bind admin publish inputs to an injected run owner; share job snapshots and durable history with tools. | `createAdminPublishStart`, `startPublishRun`, `getPublishRunSnapshot` | node | Tovu: website |
| `@jini-ai/devops/source-control` | Trusted provider catalog, repository validation, export preview and commit orchestration. | `repositoryTargetError`, `validateCommitTarget`, `createSourceControlProviderKit` | node | none yet |
| `@jini-ai/devops/static-export` | Export routes/assets through manifest/app/writer ports with bounded failure reports. | `firstExportFailure`, `createExportFetchAdapter` | node | none yet |
| `@jini-ai/devops/static-export/node` | Native loopback-app, artifact-writer and theme-asset inventory adapters. | `createNodeArtifactWriter`, `createNodeAppFactory`, `createNodeAssetSource` | node | none yet |
| `@jini-ai/devops/packaging/electron` | Stage/verify desktop dependencies, reachable imports, archive bytes and freshness. | `treeQuietProblems`, `isBundleInput`, `shellStalenessFailure` | node | none yet |
| `@jini-ai/devops/packaging/electron/typescript` | Parse imports with a host-supplied TypeScript AST module. | `createTypeScriptImportReader` | node | none yet |
| `@jini-ai/devops/agent-jobs` | Run bounded CLI jobs with resume, stdin prompts, raw logs and streamed completion. | `parseCodexRun`, `buildCodexInvocation`, `runAgentJobs` | node | none yet |
| `@jini-ai/devops` | Domain marker only; import the implemented capability subpaths. | none (domain marker) | node | none yet |
| `@jini-ai/devops/backup/site/service-bindings` | Compose standard backup jobs, uploads, scope and size helpers through host-injected credential/archive policy. | `createSiteBackupServiceBindings`, `SiteBackupServiceBindings` | node | Tovu: website |
| `@jini-ai/devops/backup/site/tool-registrations` | Build the backup/share/import catalog, handlers and injected safe-error allowlist. | `bindSiteBackupTools`, `createSiteBackupModelFacingErrors`, `siteBackupDerivedRisk` | universal | Tovu: website |
| `@jini-ai/devops/deploy` | DeployTarget seam, guarded publish tool and host-owned hosting modules; no vendor. | `DeployTarget`, `DeployTargetToken`, `publishDeploy`, `createDeployPublishToolRegistration` | node | Tovu: website |
| `@jini-ai/devops/deploy/react/StaticSiteTab` | Static-site screen and composition of export, publish and credential controllers; the host injects hooks, ports, timers, UI kit and product policy. | `StaticSiteTab`, `StaticSiteTabProps`, `StaticSiteTabBinding`, `bindStaticSiteTab`, `createStaticSiteTabProps` | browser | Tovu: admin |
| `@jini-ai/devops/checks/published-types` | Check published type surfaces, registry drift, links and captured compiler logs. | `registryDependencies`, `parseDiagnosticBlocks`, `check` | node | none yet |
| `@jini-ai/devops/checks/package-lock` | Gate npm v2/v3 lockfile publication against injected registry origins and path prefixes. | `verifyPackageLock`, `jini-check-package-lock` (Node CLI) | universal | none yet |
| `@jini-ai/devops/checks/coverage` | Parse LCOV and assess floors, diffs, inventory and baseline contamination. | `pct`, `toRepoRelative`, `isIntegrationTestFile` | node | none yet |
| `@jini-ai/devops/checks/node` | Explicit filesystem/process/environment/installer adapters for checks. | `createNodeFilesystem`, `createNodeEnvLoader`, `createNodeProcessRunner` | node | none yet |
| `@jini-ai/devops/local-dev` | Load host env files, inspect listeners, and bind preview ports with bounded collision retries and shutdown leases. | `loadRepoRootEnvFile`, `parseLsofListeners`, `listenersOn`, `createPreviewPortPicker` | node | Tovu: website |
| `@jini-ai/devops/deploy/node` | Native guarded, DNS-pinned reachability adapters for deployment. | `createNodeReachabilityPorts` | node | Tovu: website |

## capability · `@jini-ai/memory`

memory-store · [README](packages/memory/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/memory` | Durable indexed Markdown notes, extraction-attempt logs, verification scorecards and verification logs. | `createNoteStore`, `createExtractionLog`, `enforceVerify`, `createVerifyLog` | node | none yet |

## capability · `@jini-ai/registry`

registry · [README](packages/registry/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/registry/tool-catalog/sqlite` | Atomic tool catalog reseeding and FTS5/BM25 search on a borrowed handle. | `ensureToolCatalogTables`, `reseedToolCatalog`, `getToolCatalogEntry` | node | Jini: server, sqlite |
| `@jini-ai/registry/tool-catalog-builder` | Build/search a catalog using host sources, storage and enrichment policy. | `createRefreshingToolCatalogQuery`, `listToolCatalogEntries` | universal | Tovu: website |
| `@jini-ai/registry/tool-catalog-builder/sqlite` | Borrowed SQLite storage factory for the catalog builder. | `createSqliteCatalogStoreFactory` | node | Tovu: website |

## capability · `@jini-ai/sandbox`

execution-adapter · [README](packages/sandbox/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/sandbox/node-worker` | Bounded per-call worker execution with entry paths, codecs, clocks and resource budgets. | `runInWorkerSandbox`, `renderInWorkerSandbox`, `createNodeWorkerFactory` | node | Tovu: website |

## capability · `@jini-ai/search`

search · [README](packages/search/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/search` | Site-search provider contract, registry, single-writer indexer and fail-closed query service. | `SearchProvider`, `createSearchProviderRegistry`, `createSearchIndexer`, `createSearchService`, `searchIndexName` | universal | Tovu: website |
| `@jini-ai/search/contribution` | Plugin-contributed search providers (vendors public-only). | `defineSearchProviderContribution` | node | Tovu: website |
| `@jini-ai/search/tools` | `search_query`, `search_status`, `search_reindex`, `search_set_provider` agent tools. | `buildSearchToolRegistrations`, `catalog` | universal | Tovu: website |
| `@jini-ai/search/testkit` | Provider conformance kit, in-memory reference provider and fakes. | `runSearchProviderConformance`, `createInMemorySearchProvider` | universal | Tovu: tests |

## capability · `@jini-ai/user-management`

user-management · [README](packages/user-management/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/user-management/admin-http/owner/passkey-routes` | Bind owner passkey enrollment/login/status to host transport, store, MFA and WebAuthn ports. | `bindOwnerPasskeyRoutes`, `registerOwnerPasskeyRoutes` | universal | Tovu: website |
| `@jini-ai/user-management/member-login/oidc-request` | Complete callback/email-proof requests with deferred host session cookies and analytics. | `completeMemberOidcCallbackRequest`, `verifyMemberOidcEmailRequest`, `MemberOidcRequestPorts` | node | Tovu: website |
| `@jini-ai/user-management/member-login/unlink-identity` | Bind live session readers to identity unlink, locked revalidation and session reissue. | `createMemberIdentityUnlinkRequests`, `unlinkMemberIdentity` | node | Tovu: website |
| `@jini-ai/user-management` | Identity records, repositories, grants, permission vocabulary and domain errors. | `PrincipalRecord`, `SessionRecord`, `permissionCatalog` | universal | Tovu: website |
| `@jini-ai/user-management/newsletter/delivery/tool-bindings` | Bind newsletter delivery adapters, product copy and an exchange-store factory to the existing delivery registrations. | `bindNewsletterDeliveryTools`, `BoundNewsletterDeliveryToolDeps`, `NewsletterDeliveryHostBindings`, `NewsletterDeliveryBindingPorts` | universal | Tovu: website |
| `@jini-ai/user-management/server` | Authentication, sessions, authorization, administration, hashing, seeding and tool registrations. | `login`, `validateSession`, `buildIdentityRegistrations`, `Argon2PasswordHasher` | node | Tovu: website |
| `@jini-ai/user-management/mail/status/tool-registrations` | Mail status and approval-gated test-send tools over host mail and confirmation ports. | `buildMailStatusRegistrations`, `contributeMailStatusTools` | universal | Tovu: website |
| `@jini-ai/user-management/mail/status/provider-operations` | Plan and save provider credentials without activation, and recheck explicit provider changes. | `planMailProviderCredential`, `saveMailProviderCredential`, `activateMailProvider` | universal | Tovu: website |
| `@jini-ai/user-management/mail/status/provider-tool-registrations` | Discover provider/plugin metadata and hand credential setup to the host's secure form. | `buildMailProviderRegistrations`, `contributeMailProviderTools` | universal | Tovu: website |
| `@jini-ai/user-management/mail/status/delivery-tool-registrations` | Mail readiness, activity, suppressions and approval-gated capture removal. | `buildMailDeliveryRegistrations`, `contributeMailDeliveryTools` | universal | Tovu: website |
| `@jini-ai/user-management/members/tool-registrations` | Members tools using injected host read vocabulary and mail transport. | `buildMembersRegistrations`, `contributeMembersTools` | universal | Tovu: website |
| `@jini-ai/user-management/newsletter/tool-registrations` | Newsletter tools with host read vocabulary and service dependency builders. | `buildNewsletterRegistrations`, `contributeNewsletterTools` | universal | Tovu: website |
| `@jini-ai/user-management/newsletter/tool-registrations.deps` | Assemble the send pipeline with the bound launch setting, defaulting to disabled. | `toNewsletterSendPipelineDeps` | universal | Tovu: website |
| `@jini-ai/user-management/newsletter/delivery/tool-registrations` | Owner test sends and approval-gated campaign delivery with injected confirmation, copy and diagnostics. | `buildNewsletterDeliveryRegistrations`, `contributeNewsletterDeliveryTools` | universal | Tovu: website |
| `@jini-ai/user-management/identity/sql/kernel-user-trash-adapter` | User trash adapter over an injected kernel, account guard, event serializer and purge port; optional entity namespace. | `createUserTrashAdapter`, `USER_ENTITY_TYPE`, `UserTrashAdapterDeps` | universal | Tovu: website |
| `@jini-ai/user-management/react` | Login/Users/Members screens and hooks with host session/workspace/API ports. | `Login`, `Users`, `Members`, `useUsers` | browser | Tovu: admin |
| `@jini-ai/user-management/react/testing` | Fake login/users/roles/members ports for fixtures. | `createFakeLoginPort`, `createFakeUsersPort`, `createFakeRolesPort` | browser | none yet |
| `@jini-ai/user-management/mail/status/host-bindings` | Bind mail tool contributors and provider credentials to injected host operations, category and stores. | `bindMailStatusTools`, `bindMailDeliveryTools`, `bindMailProviderCredentials` | universal | Tovu: website |

## Optional host bindings

- **Command history** — `@jini-ai/vibecoding/core` supplies bounded checkpoints, preview, undo and redo. Persist the history by scope and reauthorize/compare history and resource revisions in the same host transaction that applies replay. No operation in a checkpoint is replayed if any step is irreversible, unverified or stale.
- **Media folders** — `@jini-ai/cms/media` supplies paged folder reads and tools over a host repository. The repository owns scope and permissions, and folder moves must validate the tree and write in one transaction. The Admin library enables its folder bar only with the optional binding.
- **Saved visualizations** — `@jini-ai/agentic/core` stores chart and table snapshots via an injected `ChartStore` and renders the stored data when reopened. Scope and revision checks stay in the store. Optional `folderId` is an opaque host identifier, not a second folder system.
- **Download saves** — `@jini-ai/cms/media` can save a guarded URL or an existing browser capture/blob after approval. Use the optional sink `contentScan` for additional checks. JSON and archives must be named in the destination MIME allowlist. Folder sinks must anchor paths to the approved directory, refuse symlink traversal, and publish atomically without clobbering an existing file.

## capability · `@jini-ai/vibecoding`

authoring · [README](packages/vibecoding/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/vibecoding` | Validated conversational edits, whole-artifact checks and undo snapshots; same owner as core. | `EditTarget`, `applyEdits`, `createEditHistory` | universal | none yet · **AVAILABLE, unused: keep (owner 10-07)** |
| `@jini-ai/vibecoding/core` | EditTarget port, edit application, bounded edit history and per-turn text receipts with conditional Undo. | `EditTarget`, `applyEdits`, `createEditHistory`, `createTurnChangeReceipt`, `undoTurnChangeReceipt` | universal | none yet · **AVAILABLE, unused: keep (owner 10-07)** |
| `@jini-ai/vibecoding/html` | Address tagged regions of one HTML document with an injected parser/store. | `createHtmlRegionTarget`, `isValidRegionHandle` | universal | none yet · **AVAILABLE, unused: keep (owner 10-07)** |
| `@jini-ai/vibecoding/html/node` | parse5-backed region parser and whole-document validation for Node hosts. | `createParse5RegionParser`, `isValidRegionHandle` | node | none yet · **AVAILABLE, unused: keep (owner 10-07)** |
| `@jini-ai/vibecoding/react` | Subscribable edit sessions, tool registrations and parts/preview/workbench components. | `createVibecodingSession`, `createVibecodingToolRegistrations`, `PartsViewer`, `VibecodingWorkbench` | browser | none yet · **AVAILABLE, unused: keep (owner 10-07)** |

## integration · `@jini-ai/agent-door`

runtime-adapter · [README](packages/agent-door/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/agent-door` | Mount authenticated MCP chat and approvals over existing host or renderer sessions. | `mountAgentDoor`, `mergeApprovalSources`, `createRunObserver`, `fromAssistantHost`, `fromChatTransport` | node | none yet |
| `@jini-ai/agent-door/phone` | Drive iOS simulators and Android devices through the development door. | `PhoneBackend`, `createPhoneBackend`, `createPhoneSession` | node | none yet |
| `@jini-ai/agent-door/browser` | Observe mounted chat panes, send guarded prompts and register pending cards. | `observeChatPanes`, `serveDoorChat`, `createApprovalRegistry` | browser | none yet |
| `@jini-ai/agent-door/contracts` | Describe tool calls and replies across the renderer channel. | Channel message types | universal | none yet |

## integration · `@jini-ai/integrations`

vendor-integration-gateway · [README](packages/integrations/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/integrations/media-providers` | Generate images/video/audio through vendor dispatch and durable task storage. | `createMediaDispatchEngine`, `createMediaProviderRegistry`, `createSqliteMediaTaskStore` | node | Tovu: website |
| `@jini-ai/integrations/media-providers/catalog` | Browser-safe provider/model capability catalog with no vendor dispatch. | `findProvider`, `findMediaModel`, `modelsForSurface` | universal | Tovu: admin, website |
| `@jini-ai/integrations/credentialed-http` | Bind credentials to permitted origins and send audited/redacted guarded requests. | `makeCredentialedRequest`, `buildAuthorizationHeader`, `resolveRequestTarget` | node | Tovu: website |
| `@jini-ai/integrations/webhooks` | Manage subscriptions, signed deliveries, independent retries, claim leases, the cancellable delivery loop and envelope storage ports. | `createSubscription`, `enqueueDelivery`, `processDueDeliveries`, `startWebhookDeliveryWorker`, `signPayload` | node | Tovu: website |

## integration · `@jini-ai/mcp`

protocol-adapter · [README](packages/mcp/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/mcp/react/external-mcp/ExternalMcpAdmissionsBanner` | Injected external MCP admissions/form behavior. | `ExternalMcpAdmissionsBannerProps`, `ExternalMcpAdmissionsBanner` | browser | none yet |
| `@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks` | Injected external MCP admissions/form behavior. | `resolveExternalMcpCardHandles`, `useSavedAllowedToolNamesById`, `useExternalMcpDriftCopy`, `buildAllowWritePatch`, `ExternalMcpAddFormController`, `useExternalMcpAddForm` | browser | none yet |
| `@jini-ai/mcp` | Serve MCP tools/resources; bind run-scoped browser discovery and delegated execution; config/token storage and external-agent install planning. | `createMcpToolServer`, `RUN_TOOLS`, `bindBrowserBridgeTools`, `readMcpConfig`, `planAgentInstall` | node | Tovu: desktop, website |
| `@jini-ai/mcp/tools/ask-choice` | Ask human choices with schema, select/question builders and bound answer tickets. | `createAskChoiceTool`, `createAskChoiceAnswerTicketStore` | universal | Tovu: website |
| `@jini-ai/mcp/federation` | Admit federated servers; sessions, trust, fingerprints, reload and call orchestration. | `connectMcpHttpSession`, `buildFederatedMcpRegistrations` | node | Tovu: website |
| `@jini-ai/mcp/federation/approvals` | Human confirmation, remembered approvals and safe destructive-call rules. | `buildFederatedCallConfirmSpec`, `createFederatedCallConfirmer` | node | Tovu: website |
| `@jini-ai/mcp/federation/stdio` | Launch stdio sessions with child environment, CWD and trusted toolchain resolution. | `resolveStdioChildCwd`, `keepStderrTail`, `createStderrTail` | node | Tovu: website |
| `@jini-ai/mcp/federation/testing` | In-memory approvals/sessions and scripted transports; some production hosts use memory repos. | `InMemoryMcpSession`, `InMemoryExternalMcpToolApprovalRepo`, `createInMemoryConversationToolApprovalStore` | universal | Tovu: website |
| `@jini-ai/mcp/bin` | Serve one run or connect stdio to a running agent door. | `serve`, `jini-mcp door --app <id>` | node | none yet |

## integration · `@jini-ai/oauth`

protocol-client · [README](packages/oauth/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/oauth` | OAuth discovery/registration, code+PKCE/device grants, refresh and token/cache orchestration. | `createPkcePair`, `beginAuthorizationCode`, `refreshAccessToken`, `discoverAuthorizationServer` | node | Tovu: website; Jini: agent-runtime |
| `@jini-ai/oauth/testing` | Single-process memory token, registration, and pending-authorization stores. | `createMemoryTokenStore`, `createMemoryClientRegistrationCache`, `createPendingAuthorizationStore` | node | none yet |
| `@jini-ai/oauth/discovery-policy` | Enforce exact issuer/origin binding on advertised OAuth endpoints. | `createIssuerBoundDiscoveryPolicy` | node | none yet |
| `@jini-ai/oauth/dns-pinned-transport` | Validate resolved/literal IPs and pin guarded OAuth connections through host dispatcher ports. | `createDnsPinnedOAuthTransport` | node | none yet |

## tooling · `@jini-ai/agent-plugins`

plugin-packaging · [README](packages/agent-plugins/README.md)

All agent plugins ship as `@jini-ai/agent-plugins/<id>` and `/<id>/*` subpaths, including
langfuse, stripe and ui-ux-design. Provider runtime artifacts belong to
`@jini-ai/provider-plugins/<provider-id>/*`. Standalone plugin wrappers are retired.

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/agent-plugins` | Validate portable Agent Plugins manifests and expose standard path/schema constants. | `isMcpManifest`, `isPluginManifest`, `validatePluginManifest` | universal | none yet |
| `@jini-ai/agent-plugins/ui-ux-design/*` | Bundled installable plugin JSON/Markdown/static skill assets; no callable exports. | `plugin.json`, `mcp.json`, `skills/*/SKILL.md` | universal | none yet |
| `@jini-ai/agent-plugins/lifecycle` | Install/activate/uninstall plugins with locks, bundles, digests, trust and MCP provisioning ports; plugin-contributed providers for core's provider registry. | `createAgentPluginLifecycle`, `createAgentPluginActivations`, `createAgentPluginLayout`, `defineProviderContribution`, `contributeProviders` | node | Tovu: website; Jini: admin |
| `@jini-ai/node-adapters/agent-plugins` | Native filesystem/process/file-lock/atomic-writer effects for plugin lifecycle (moved from `@jini-ai/agent-plugins/lifecycle/node`, R11a). | `createNodeAgentPluginEffects` | node | Tovu: website |
| `@jini-ai/node-adapters/revisions` | Host-clock revision runtime with native UUIDs and exact UTF-8 SHA-256 digests; ID and hashing effects can be injected. | `createNodeRevisionRuntime`, `RevisionRuntime` | node | Tovu: website |
| `@jini-ai/agent-plugins/lifecycle/yauzl` | ZIP archive reader over a host-supplied optional yauzl module. | `createYauzlAgentPluginArchiveReader` | node | Tovu: website |
| `@jini-ai/agent-plugins/manifest` | Strict plugin/MCP manifest parsing and namespace metadata readers. | `parseAgentPluginManifest`, `parseAgentPluginMcpConfig`, `readAgentPluginExtension` | universal | none yet |
| `@jini-ai/agent-plugins/persistent-state` | Locked plugin-owned memory/data paths and Layout B migration; state survives uninstall by default. | `pluginStatePaths`, `createPluginMemory`, `migratePluginLayout` | node | Tovu: website |

## tooling · `@jini-ai/provider-plugins`

plugin-packaging · [README](packages/provider-plugins/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | Read one failing conversation by incident, run, or trace ID, including resumed segments. | `readTraceTimeline` | node | none yet |

## tooling · `@jini-ai/diagnostics`

diagnostics · [README](packages/diagnostics/README.md) · [On-demand UI performance recipe](packages/diagnostics/docs/ui-performance-check.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/diagnostics` | Redact local text and paths; summarize process memory and detect growth. | `redactText`, `maskLocalPaths`, `aggregateProcessMemory`, `createMemoryGrowthDetector` | node | none yet |
| `@jini-ai/diagnostics/redaction/secrets-only` | Apply secret-only telemetry policy over core's canonical secret shapes. | `redactSecretShapes`, `SECRET_PATTERNS` | universal | Tovu: website; Jini: chat |
| `@jini-ai/diagnostics/observability` | Resolve runtime telemetry configuration and track requests/spans through ports. | `createObservabilityPort`, `resolveObservabilityConfig`, `createNoopObservabilityPort` | universal | Tovu: website |
| `@jini-ai/diagnostics/observability/node` | AsyncLocalStorage span scope for Node request tracing. | `createAsyncLocalSpanScope` | node | none yet |
| `@jini-ai/diagnostics/web-evidence` | Capture bounded page structure, network/storage/cookie evidence with trusted host URLs. | `collectPageStructure`, `collectPageEvidence`, `normalizeSitePath` | universal | Tovu: website |
| `@jini-ai/diagnostics/web-evidence/playwright` | Adapt injected Playwright browser operations to web evidence capture. | `openPlaywrightSiteEvidenceBrowser` | node | Tovu: website |
| `@jini-ai/diagnostics/domain-dns` | Bounded public DNS/TLS/domain diagnostics over explicit resolver/network ports. | `readPublicDomain`, `readPublicDnsName`, `createDomainDnsChecks` | node | Tovu: website |
| `@jini-ai/diagnostics/local-text` | Redact credentials and mask the literal home directory in local child, native and gate output. | `redactLocalText` | node | Tovu: desktop, website |
| `@jini-ai/diagnostics/console-tee` | Redact then capture console output and child-process streams without ever breaking the original output. | `installConsoleTee`, `createRedactedOutputSink` | node | Tovu: desktop, website |

## tooling · `@jini-ai/plugins`

plugin-packaging · [README](packages/plugins/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/plugins/glue` | Validate host attachment vocabulary and gate/dispatch contributed capabilities; host loader is not implemented. | `validateGlueManifest`, `resolveCallSiteDispatch`, `buildGlueCapabilityGate` | universal | none yet |
| `@jini-ai/plugins/host/node/archive-reader` | Bind bounded in-memory ZIP policy and special-entry refusals to an injected streaming reader. | `createPluginArchiveReader`, `PluginArchiveReadPort`, `CreatePluginArchiveReaderRequired` | node | Tovu: website |

The worker-only `@jini-ai/cms/seo/content-analyzer-plugin/plugin` factory accepts the host's literal
before-save hook and minimal SDK through `ContentAnalyzerPluginBinding` / `ContentAnalyzerPluginSdk`;
its `createContentAnalyzerPlugin` return type preserves the host's plugin wrapper (node runtime).

Legacy owner credentials: `@jini-ai/server/owner-store` reads an old owner store, read-only, for a host to
import (`countLegacyOwnerStore`, `readLegacyOwnerStore`: file wiring only). `@jini-ai/platform/secrets/legacy-owner`
decodes the encrypted backup (`readLegacyOwnerBackup`) and holds the legacy keyring and authorization policy.
`@jini-ai/db/owner-store` owns the pinned SQL history and its row queries.

## Admin HTTP host policy

| Entry | Runtime | Capability |
|---|---|---|
| `@jini-ai/http-kit/admin/request-ports` | universal | `bindAdminRequestPorts`: framework-neutral workspace/auth order, request-local grants, phased failures and forwarding; all host services injected. |
| `@jini-ai/http-kit/admin/request-auth` | universal | `bindAdminRequestAuth`: authenticated principal and credential-kind readers over injected request storage. |

## Site operations host bindings

| Need | Entry point | Host supplies |
|---|---|---|
| Publish-content tools and lazy contributors | `@jini-ai/cms/publish/content/tool-bindings` (`bindPublishContentTools`) | Route projection, gateway, trust protocol, content ports, readiness copy and optional HTTP importer projection. |
| Inspection tools and lazy contributors | `@jini-ai/cms/site-inspection/tool-bindings` (`bindSiteInspectionTools`) | Inspection projection and optional guarded live-client/origin projection; origins stay fresh for each call. |
| Source-control credential writes and setup | `@jini-ai/devops/source-control/site/credential-bindings` (`bindSourceControlCredentials`) | Credential validation/scoping, provider builder, secure-card transport, product URI and copy; repository/key/caller dependencies arrive per request. |
