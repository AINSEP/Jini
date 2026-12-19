# Jini capabilities — reuse before writing

Start with the task table and curated package sections here. Search the [Full export index](CAPABILITIES-INDEX.md) for other entry points. `pnpm guard` checks both files against the checkout. Read the package README, contracts and [runtime rules](packages/README.md) before adding behavior.

## Before you build it — use this

App sessions have rebuilt things Jini already ships. Check this list first; every name below is a real export, checked by `pnpm guard`. **If Jini lacks what you need, ask the Jini steward to add it. Don't build it in your app.**

| I want to… | Entry point | Use |
|---|---|---|
| List the coding CLIs installed on this machine (Claude Code, Codex, Gemini CLI…) | `@jini-ai/agent-runtime` | `createNativeAgentRuntime()`, then `.detectAgents()`; `detectAgentsStream` streams results as each probe finishes |
| List the models each installed CLI offers | `@jini-ai/agent-runtime` | `createNativeAgentRuntime()`, then `.probeAgentModels(…)` |
| Get the command, args and env to launch a CLI for a run | `@jini-ai/agent-runtime` | `resolveAgentLaunch`, `planRun` |
| Check whether a CLI is signed in | `@jini-ai/agent-runtime` | `probeAgentAuthStatus` |
| Plug agent detection and launch into the daemon's ports | `@jini-ai/agent-runtime` | `createAgentRuntimeBindings` |
| Show a model picker with reasoning levels | `@jini-ai/agent-runtime/model-selection` | `concreteModelOptions`, `pickerReasoningLevels`, `defaultReasoningFor`, `validateRuntimeModelSelection` |
| Fetch the live model list from a vendor API | `@jini-ai/agent-runtime/model-catalog/live-discovery` | `createLiveModelDiscovery`, `fetchLiveClaudeModels` |
| Pick the model to launch, with an offline fallback | `@jini-ai/agent-runtime/model-discovery` | `createAgentModelDiscovery`, `resolveModelForLaunch` |
| Cache and queue slow CLI probes | `@jini-ai/agent-runtime/cli-probe-cache` | `createCliProbeCache`, `createCliProbeQueue` |
| Decide which native tools and permissions a CLI run gets | `@jini-ai/agent-runtime/native-tool-policy` | `resolveNativeToolPolicy`, `assessNativeToolPolicy` |
| Run a chat turn with tools through a local daemon (CLI or API key) | `@jini-ai/server` | `createLocalNodeDaemon` |
| Run one tool-calling turn on an API key, no CLI | `@jini-ai/agent-runtime/providers/tool-turn` | `runProviderToolTurn` |
| Proxy a model request with a host-held key and record usage and cost | `@jini-ai/agent-runtime/providers/model-broker` | `createModelBroker` |
| Use an API key the user typed for one request, or a stored key | `@jini-ai/agent-runtime/providers/credentials` | `createRequestSuppliedExecutionCredentialPort`, `createStoredExecutionCredentialPort` |
| Ask for an API key inside the chat and save it | `@jini-ai/ui/mcp-ui/credential-card` | `buildPluginCredentialForm`, `applyPluginCredentialCard` |
| Show a card only a human can type a secret into | `@jini-ai/ui/mcp-ui/secret-card` | `defineSecretCardTool` |
| Encrypt stored secrets | `@jini-ai/platform/secrets` | `AesGcmSecretSealer`, `sealWithPassphrase` |
| Let the agent search tools instead of loading every schema | `@jini-ai/mcp` | `createToolCatalogTools` |
| Build and query the tool catalog index | `@jini-ai/registry/tool-catalog/sqlite` | `searchToolCatalog`, `reseedToolCatalog`, `ensureToolCatalogTables` |
| Serve your tools to agents over MCP | `@jini-ai/mcp` | `startMcpHttpToolServer` |
| Drop in a chat pane with an agent/model picker | `@jini-ai/chat/react/chat-pane` | `ChatPane`, `AgentRuntimePicker`, `useChatPane` |
| Save chat conversations | `@jini-ai/chat/store/sqlite` | `createSqliteChatStore` |
| Track runs and gate tool calls behind approval | `@jini-ai/daemon` | `createRunLifecycle`, `createToolExecutor` |
| Keep owner chat sessions on a local host | `@jini-ai/daemon/host` | `createAssistantHost` |
| Let outside agents drive your app, with approvals | `@jini-ai/agent-door` | `mountAgentDoor`, `createApprovalRegistry`, `createRunObserver` |
| Expose page controls to an agent (WebMCP) | `@jini-ai/agentic` | `toWebMcpTools`, `executePageCapability` |
| Install skills | `@jini-ai/agentic/skills/install` | `createSkillInstaller` |
| Install, activate and remove plugins | `@jini-ai/agent-plugins/lifecycle` | `createAgentPluginLifecycle` |
| Read PDF, Word or Excel files for the agent | `@jini-ai/file-processor` | `createFileReader`, `buildFileReadTool` |
| Export a PDF | `@jini-ai/file-processor/write/pdf` | `pdfExporter`, `mergePdfs` |
| Keep agent notes and memory | `@jini-ai/memory` | `createNoteStore` |
| Full-text search over app content | `@jini-ai/search` | `createSearchService`, `createSearchIndexer` |
| Push-to-talk voice input | `@jini-ai/voice/react` | `PushToTalkMicButton`, `usePushToTalk`, `useComposerVoiceInput` |
| Run untrusted code in a worker | `@jini-ai/sandbox/node-worker` | `runInWorkerSandbox` |
| Sign in with OAuth and PKCE | `@jini-ai/oauth` | `createPkcePair` |
| Read a run's trace timeline (SQLite trace plugin) | `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | `readTraceTimeline` |
| Theme tokens and a light/dark appearance setting | `@jini-ai/theming` | `themeTokens`, `defaultTheme`, `defaultAppearance` |
| Spawn processes and write files atomically on Node | `@jini-ai/node-adapters/process` | `createSpawnPort`, `createProcessControlPort` |
| Launch your server as a desktop sidecar | `@jini-ai/desktop-host` | `createNodeSidecarLauncher` |
| Publish a deploy | `@jini-ai/devops/deploy` | `publishDeploy` |
| Deliver webhooks with retries | `@jini-ai/integrations/webhooks` | `startWebhookDeliveryWorker` |

## How Jini works

Jini packages define small interfaces (ports) for storage, AI providers, transport, rendering and other dependencies. Your app supplies the implementations. This lets each package run against fakes in tests and lets you swap providers independently. Third-party engines such as Excalidraw, GrapesJS, dagre and Recharts live behind optional `adapters/*` entry points.

For example, `@jini-ai/canvas` handles item data, positions, connectors and layout. Supply `scene` and `documents` in `BoardCanvasProps` to draw items. For A2UI pages, pass `CanvasViewPorts.render` and a `catalog` of allowed components from `@jini-ai/ui` or your own library. Keep table models and component choices in the app.

1. Search the task table, [Looking for X?](CAPABILITIES-INDEX.md#looking-for-x) and the package README.
2. Connect the ports. [Optional host bindings](#optional-host-bindings) and `site/*` entries provide standard wiring.
3. Ask the Jini maintainers to extend a package if needed. App-side copies drift and miss fixes.

### Unreleased changes and host upgrades

These tables describe the checkout, which may be ahead of npm. Verify exports in the registry archive for the version your host pins. Check changelogs and upgrade the tested Jini dependency set together in the lockfile. An older MCP build can depend on a retired core export.

**Coverage** spans 46 public packages (45 top-level plus `packages/cms/forms`) and 3,111 declared entries across this guide and the [Full export index](CAPABILITIES-INDEX.md). Wildcards count once. Private test packages are excluded. In the scope below, 650 entries have no direct importer.

**Used by** lists direct imports (static, dynamic and type-only) and re-exports in Tovu, Open-Marketing (OM), DoItForMe (DIFM), Jenzi, Sanaa Studio (Sanaa) and other Jini packages (`Jini: …`), checked with `rg` on 2026-12-17. Exclusions include node_modules, dist, ADS-memory, tests, fixtures, e2e, generated output and same-package imports. `none yet` allows internal or indirect use. Refresh this column manually when editing a row.

**Runtime** uses `jini.entries` before package metadata, including for assets. Driver-free `db/core` is universal by source. `node (desktop)` denotes a native desktop host. Keep entries marked `AVAILABLE, unused: keep (owner 10-07)`.

## engine · `@jini-ai/core`

kernel · [README](packages/core/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/core/contracts/site/site-serving-gate` | Mount recovery gating through host middleware and response ports. | `mountSiteServingGate`, `dispatchSiteServingGate` | universal | Tovu |
| `@jini-ai/core` | Compose typed packs and register tools; shared auth, redaction and tool-registration rules. | `token`, `bindings`, `definePack`, `createDaemon`, `createToolRegistry` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: admin, agent-door, agent-plugins, agent-runtime, agentic, analytics, artifacts, canvas, capability-providers, chat, cli, cms, commerce, cookie-consent, daemon, db, desktop-host, devops, diagnostics, file-processor, http-kit, infra, integrations, mcp, platform, plugins, provider-plugins, registry, search, server, sidecar, theming, ui, user-management, vibecoding |
| `@jini-ai/core/composition` | Internal authorization gate for daemon/server only; external hosts must use ToolExecutor. | `authorizeToolInvocation`, `RequiredTokenIds`, `MissingTokenIds` | universal | Jini: daemon, http-kit, server |
| `@jini-ai/core/gated-mutations` | Plan, confirm and execute mutations with bound, expiring, single-use approvals. | `authorizeForHooks`, `plan`, `confirm` | universal | Tovu, Jenzi; Jini: cms, db, devops, integrations |
| `@jini-ai/core/goals` | Check a saved attempt, claim one follow-up and signal scoped changes. | `createGoalEngine`, `bindGoalSettlement`, `createFeatureChangeSignal` | universal | none yet |
| `@jini-ai/core/approval-batch-chain` | Apply batch items that write the same target in order, each pinned to what the batch itself committed (never a re-read). | `createChainedBatchHandler` | universal | Tovu |
| `@jini-ai/core/model-facing-tool-errors` | Turn approved domain failures into safe errors a model can act on. | `forbiddenRule`, `reclassifyToolError`, `withModelFacingErrors` | universal | Tovu; Jini: agent-runtime, analytics, chat, cms, db, desktop-host, devops, diagnostics, integrations, mcp, platform, plugins, provider-plugins, ui, user-management, voice |
| `@jini-ai/core/tool-call-text` | Plain-words sentences a model reads about how to call a tool (one builder per sentence). | `unknownToolSentence`, `toolFamilySentence`, `toolCallText` | universal | Jini: daemon, mcp, registry |
| `@jini-ai/core/tool-input-repairs` | Declared input repairs: `clamp: true` on a bounded numeric property moves an out-of-range number to the nearest bound with a note; `obtainFrom` on a required property names the tool that lists its valid values, so a call missing it is told where to look; a gate check for mistyped declarations. | `clampDeclaredBounds`, `assertRepairKeywords`, `missingArgumentGuidance` | universal | Jini: daemon, mcp |
| `@jini-ai/core/contribution-registry` | Own a contribution collection with replacement by key and detached snapshots. | `createContributionRegistry` | universal | Tovu, OM; Jini: plugins |
| `@jini-ai/core/provider-registry` | One keyed provider registry per contract (core throws, plugin contributions become refusals) plus shared `ProviderResult`/`ProviderContext`/`DomainRequirement` types. Frozen contract: [docs](packages/core/docs/provider-registry.md). | `createProviderRegistry`, `PROVIDER_ID_PATTERN`, `ProviderResult`, `ProviderContext`, `DomainRequirement` | universal | Tovu; Jini: agent-plugins, analytics, cms, devops, integrations, platform, plugins, search |
| `@jini-ai/core/object-store` | The one object-storage contract (key → bytes, atomic create-only put, optional public-read access) and its keyed provider registry (default `local`). | `ObjectStore`, `ObjectStoreProvider`, `createObjectStoreRegistry`, `objectStoreProviderFault` | universal | Tovu; Jini: agent-plugins, cms, daemon, platform |
| `@jini-ai/core/naming` | Find collision-free names using the host's suffix and exhaustion policy. | `deriveAvailableName`, `deriveDuplicateName` | universal | Jini: cms, cookie-consent |
| `@jini-ai/core/extension-capability-vocabulary` | The capability strings a host's plugin runtime and site glue share, declared once and frozen. | `SHARED_EXTENSION_CAPABILITIES`, `SharedExtensionCapability` | universal | Tovu |
| `@jini-ai/core/primitives` | Canonical clocks, IDs, JSON, HTTP, inbound SSE framing, logging, Result and lexical path containment. | `Clock`, `IdGenerator`, `JsonValue`, `HttpClientPort`, `decodeSseFrames`, `parseSseRecord`, `pathContains` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: admin, agent-door, agent-plugins, agent-runtime, agentic, analytics, canvas, chat, cli, cms, cms-forms, commerce, daemon, db, desktop-host, devops, diagnostics, http-kit, infra, integrations, mcp, node-adapters, oauth, platform, plugins, provider-plugins, registry, rn-app-modules, search, server, sidecar, ui, ui-kit, user-management, vibecoding, voice |
| `@jini-ai/core/filesystem` | Shared guarded-reader contracts and path-refusal identity; native operations stay in platform. | `GuardedFileReader`, `FsFilePathError` | universal | Jini: file-processor, platform, vibecoding |
| `@jini-ai/core/fetch` | Framework-neutral query keys, transport callbacks, cache and host clock/scheduler/environment ports. | `FetchQueryCache`, `QueryKey`, `QueryResult`, `FetchQueryEnvironmentPort` | universal | Tovu; Jini: admin, agent-plugins, agentic, cms, devops, integrations, mcp, ui, user-management |
| `@jini-ai/core/text` | Strip terminal controls, mask secrets and bound untrusted display text. | `sanitizeUntrustedText`, `stripControlSequences` | universal | Tovu, OM, Jenzi, Sanaa; Jini: admin, agent-plugins, agent-runtime, agentic, chat, cli, cms, commerce, cookie-consent, daemon, db, devops, http-kit, integrations, mcp, oauth, platform, plugins, provider-plugins, ui, user-management |

## engine · `@jini-ai/protocol`

contract · [README](packages/protocol/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/protocol` | Shared run events, lifecycle states, registry schemas and wire errors. | `RunEvent`, `RunStatus`, `EventLog`, `createApiError` | universal | Tovu, OM, DIFM; Jini: agent-door, agent-runtime, agentic, canvas, daemon, http-kit, mcp, provider-plugins, registry |
| `@jini-ai/protocol/a2ui` | Validate and interpret A2UI messages, bindings, catalogs and surface trees. | `createLabCatalog`, `parseRendererToAgentMessage`, `parseAgentToRendererMessage` | universal | Tovu, OM, DIFM; Jini: agentic, canvas, chat, daemon, ui |

## agent · `@jini-ai/agent-runtime`

runtime · [README](packages/agent-runtime/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/agent-runtime` | Detect installed coding CLIs and their models, resolve how to launch them, stream their output; ACP/pi-rpc protocols and LLM provider adapters. `createNativeAgentRuntime()` bundles detection, model probes and launch resolution; the `RuntimeAgentDef` type lives in `@jini-ai/core/contracts/agents`. | `createNativeAgentRuntime`, `createAgentRuntimeBindings`, `detectAgents`, `probeAgentModels`, `resolveAgentLaunch`, `runProviderToolTurn` | node | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: chat, server |
| `@jini-ai/agent-runtime/model-selection` | Normalize discovered models into picker options and reasoning levels; validate a runtime/model/reasoning choice. | `concreteModelOptions`, `pickerReasoningLevels`, `defaultReasoningFor`, `validateRuntimeModelSelection` | universal | OM, DIFM; Jini: chat |
| `@jini-ai/agent-runtime/model-catalog/live-discovery` | Fetch live model lists from vendor APIs with a host-supplied key and merge them with probed lists. | `createLiveModelDiscovery`, `fetchLiveClaudeModels`, `unionModels` | node | Tovu |
| `@jini-ai/agent-runtime/model-discovery` | Per-agent model discovery with TTL caching and an offline snapshot fallback; pick the model a launch uses. | `createAgentModelDiscovery`, `modelDiscoveryForDef`, `resolveModelForLaunch`, `offlineSnapshot` | node | Tovu |
| `@jini-ai/agent-runtime/cli-probe-cache` | Queue and cache slow CLI detection/model probes; collect settled agents. | `createCliProbeQueue`, `createCliProbeCache`, `collectSettledAgents` | node | Tovu |
| `@jini-ai/agent-runtime/inventory` | Build a summarized inventory of detected agents. | `createAgentInventory`, `summarizeAgent` | universal | Tovu, DIFM |
| `@jini-ai/agent-runtime/native-tool-policy` | Resolve which native CLI tools and capabilities a run may use; plan the run. | `resolveNativeToolPolicy`, `assessNativeToolPolicy`, `planRun` | universal | Tovu, OM, Sanaa; Jini: chat |
| `@jini-ai/agent-runtime/native-permissions` | Fill, validate, project and patch layered native permission snapshots. | `fillNativePermissions`, `validateNativePermissionSnapshot`, `projectNativePermissions`, `patchNativePermissionLayer` | universal | Tovu |
| `@jini-ai/agent-runtime/custom-instructions` | Resolve and cache user custom instructions and format them as a prompt overlay. | `resolveCustomInstructions`, `formatCustomInstructionsOverlay`, `createCustomInstructionsCache` | universal | Tovu |
| `@jini-ai/agent-runtime/providers/credentials` | Execution-credential ports for a request-supplied key or a stored credential. | `createRequestSuppliedExecutionCredentialPort`, `createStoredExecutionCredentialPort` | universal | Tovu, Jenzi |
| `@jini-ai/agent-runtime/stream-line-limit` | Split a byte stream into lines with a hard per-line cap. | `createBoundedLineStream`, `MAX_STREAM_LINE_CHARS` | universal | none yet |
| `@jini-ai/agent-runtime/providers/tool-turn` | Run provider-neutral tool turns and normalize vendor schemas. | `providerTurnAdapters`, `runProviderToolTurn`, `googleParametersOf` | node | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/agent-runtime/providers/model-broker` | Pass through one native streaming request using a host-held key and record the usage estimate through a host ledger. | `createModelBroker`, `providerWire` | node | Host adoption pending |
| `@jini-ai/agent-runtime/model-catalog/cache` | Cache discovered models per instance and merge model lists. | `ModelCatalogCache`, `unionModels` | universal | none yet |
| `@jini-ai/agent-runtime/providers/sse-decode` | Decode inbound byte/text SSE frames; used internally by provider runners. | `decodeSseStream`, `decodeSseFrames`, `parseSseRecord` | universal | Jenzi |

## agent · `@jini-ai/agentic`

capability-surface · [README](packages/agentic/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/agentic` | Describe agent-addressable controls, page capabilities and WebMCP/AG-UI projections. | `PAGE_CAPABILITIES`, `createNavigationTools`, `executePageCapability`, `toWebMcpTools` | universal | Tovu, OM |
| `@jini-ai/agentic/core` | The same framework-free agent-control vocabulary as the root. | `PAGE_CAPABILITIES`, `createNavigationTools`, `executePageCapability`, `toWebMcpTools` | universal | Tovu, OM, DIFM; Jini: admin |
| `@jini-ai/agentic/dom` | Execute allowlisted page actions against real DOM handles. | `createDomPageDriver`, `currentAgentPage`, `getAgentModelContext` | browser | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: admin |
| `@jini-ai/agentic/skills/install` | Validate and install bounded skill bundles; [source injection](packages/agentic/README.md#skill-source-injection). | `decodeSkillBase64`, `validateSkillPath`, `validateSkillMarkdown` | node | Tovu, OM, Jenzi |
| `@jini-ai/agentic/skills/install/node` | Native bounded, no-follow filesystem adapter for skill installation. | `createNodeSkillFilesystem` | node | none yet |

## server · `@jini-ai/cli`

cli · [README](packages/cli/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/cli` | Flag parsing, daemon discovery, bounded HTTP calls and command registration. | `CommandRegistry`, `parseFlags`, `resolveDaemonUrl` | node | Tovu |
| `@jini-ai/cli/introspection` | Derive CLI manifests and MCP tool schemas from the live command tree. | `introspectProgram`, `toMcpTools` | universal | Tovu |

## server · `@jini-ai/daemon`

runtime · [README](packages/daemon/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/daemon` | Own run lifecycle, event replay, tool execution, subprocesses and frontend/terminal bridges. | `createRunLifecycle`, `createInMemoryEventLog`, `createToolExecutor`, `createAgentExecutor` | node | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: server |
| `@jini-ai/daemon/store/event-log/sqlite` | Durable cursor/dedupe/replay log; borrow a handle or explicitly open an owned one. | `createSqliteEventLog`, `openSqliteEventLog` | node | DIFM; Jini: server |
| `@jini-ai/daemon/store/agent-sessions` | Session-store contract and in-memory implementation. | `AgentSessionStore`, `createInMemoryAgentSessionStore` | universal | Tovu, DIFM |
| `@jini-ai/daemon/store/agent-sessions/kernel` | Persist session IDs through a borrowed SQLite, PGlite or Postgres kernel, validating its dialect and transport. | `createAgentSessionStoreForKernel`, `AgentSessionDatabase` | node | Tovu |
| `@jini-ai/daemon/http` | Daemon route packs, attachments, frontend control and workspace-root policy. | `runRoutes`, `agentRoutes`, `frontendSessionRoutes` | node | Tovu, Jenzi; Jini: server |
| `@jini-ai/daemon/read-only-tools` | Fail closed on writes, including nested recovery dispatches. | `defaultDaemonMessages`, `constrainPrincipalToReadOnlyTools`, `principalIsReadOnlyConstrained` | node | Tovu |
| `@jini-ai/daemon/scheduler` | Inject scheduling without coupling session/run services to native timers. | `SchedulerPort` | universal | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/daemon/tool-audit` | Record tool attempts and tool-catalog audit events through injected sinks. | `describeInput`, `withToolAttemptAudit`, `searchToolsAuditDetail` | universal | Tovu |
| `@jini-ai/daemon/surface-exchanges` | Bind human answers to actor/tool/channel; ask once or ask then report. | `createSurfaceExchangeStore`, `askOnce`, `askThenReport` | universal | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/daemon/session-coordination` | Coordinate conversation starts, live runs, stopping runs and session resumption. | `createLiveRunTracker`, `createConversationStartLock`, `waitForStoppingRuns` | universal | Tovu, Jenzi, Sanaa |
| `@jini-ai/daemon/run-credentials` | Mint run-scoped credentials and enforce route/run ownership. | `createNodeCredentialCrypto`, `createRunScopedCredentials`, `ensureAgentDaemonToken` | node | Tovu, DIFM, Jenzi |
| `@jini-ai/daemon/store/agent-sessions/sqlite` | Borrowed-kernel session store plus separate rich legacy SQLite sessions. | `createSqliteAgentSessionStore`, `getAgentSession`, `LEGACY_AGENT_SESSIONS_DDL` | node | DIFM; Jini: server |
| `@jini-ai/daemon/store/agent-sessions/pglite` | Persist agent session IDs through a borrowed PGlite kernel. | `createPgliteAgentSessionStore` | node | none yet |
| `@jini-ai/daemon/store/agent-sessions/postgres` | Persist agent session IDs through a borrowed Postgres kernel. | `createPostgresAgentSessionStore` | node | none yet |

## server · `@jini-ai/db`

persistence-adapter · [README](packages/db/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/db/core` | Driver-free DB operations, restore-point contracts, row parsing and SQL constants. | `DbOpsPort`, `restorePointFilename`, `parseInt8`, `pgTypesFor` | universal | Tovu |
| `@jini-ai/db/sqlite` | Inject/open SQLite handles; inspection, integrity and restore operations. | `openSqliteConnection`, `SqliteDbOpsAdapter`, `inspectSqliteDatabase` | node | Tovu, OM; Jini: server |
| `@jini-ai/db/pglite` | Manage an embedded Postgres owner, private socket and owner lock. | `startPgliteOwner`, `runningPgliteOwner`, `acquireOwnerLock` | node | Tovu |
| `@jini-ai/db/kernel` | Kysely storage kernel (the `StorageKernel` contract is in `@jini-ai/core/contracts/storage`), transactions, turn locks, introspection and storage operations. | `buildKernel`, `KyselyKernel`, `TurnLock`, `withIdleTurn` | node | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/db/kernel/sqlite` | Build or open SQLite kernels using host-owned drivers. | `sqliteKernel`, `openSqliteFileKernel`, `openMemorySqliteKernel` | node | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: chat |
| `@jini-ai/db/kernel/pglite` | Build embedded PGlite kernels and copy/restore storage. | `openPgliteKernel`, `pgliteOps`, `copyServedPgliteTo` | node | Tovu |
| `@jini-ai/db/kernel/postgres` | Build Postgres or PGlite-socket kernels and storage operations. | `openPostgresKernel`, `openPgliteSocketKernel`, `postgresOps` | node | Tovu |
| `@jini-ai/db/migrate` | Apply ordered, checksum-checked migrations to the host's ledger. | `assertValidSteps`, `hasLedger`, `runMigrations` | node | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/db/transfer` | Plan complete snapshots and transactional Postgres COPY using explicit host layouts. | `planTransfer`, `runCopy`, `createPsqlPostgresTarget` | node | Tovu |
| `@jini-ai/db/recovery/tool-registrations` | Bind recovery tools to injected gateway, authorization, lock and confirmation ports. | `bindRecoveryTools`, `buildRecoveryRegistrations`, `contributeRecoveryTools`, `RecoveryToolBindingDeps` | node | Tovu |
| `@jini-ai/db/tools` | Read/restore/transfer tool catalogs and handlers with injected authorization and surfaces. | `createDatabaseReadTools`, `createDatabaseTransferTools`, `createRestorePoint` | node | Tovu |
| `@jini-ai/db/kernel/store-copy` | Copy selected schemas between borrowed Postgres kernels after comparing ledgers. | `readCatalog`, `nonEmptyTables`, `assertLedgersAgree` | node | Tovu |

## server · `@jini-ai/http-kit`

transport · [README](packages/http-kit/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/http-kit` | Mount Express JSON route packs and guards; opens no listener. | `defineJsonRoute`, `mountJsonRoute`, `mountPackHttp` | node | Tovu, OM, Jenzi; Jini: server |
| `@jini-ai/http-kit/local-access` | Open-by-default HTTP, MCP and upgrade admission with approval-gated unlocking. | `decideLocalAccess`, `createLocalAccessMiddleware`, `createLocalAccessUpgradeGuard`, `createLocalAccessModeStore`, `createLocalAccessSecretStore`, `createLocalAccessPack`, [guide](packages/http-kit/docs/guides/local-access.md) | node | none yet |
| `@jini-ai/http-kit/rate-limit` | Async counters, bounded request windows and explicit proxy/client-IP policy. | `createMemoryCounterStore`, `createRateLimiter`, `resolveClientIp` | node | Tovu, OM, Jenzi |
| `@jini-ai/http-kit/middleware` | Refuse oversized parsed JSON with a host-owned error envelope. | `rejectOversizedJsonBody` | node | Tovu |
| `@jini-ai/http-kit/observability` | Format request completion logs when the host enables logging. | `logCompletedRequest` | node | Tovu |

## server · `@jini-ai/infra`

persistence-adapter · [README](packages/infra/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/infra/events/outbox` | Host-composed event outbox: delivery, retry policy and drain scheduling. | `processOutbox`, `startOutboxDrainer`, `createNodeOutboxScheduler` | node | Tovu, OM, DIFM |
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
| `@jini-ai/desktop-host` | Desktop shell ports, host bridge, paths, logging, single instance and sidecar launch. | `DesktopHostPorts`, `getJiniHost`, `createNodeSidecarLauncher` | node (desktop) | Tovu, OM, DIFM, Sanaa |
| `@jini-ai/desktop-host/electron` | Assemble injected Electron window, protocol, shell and render-service ports. | `createElectronDesktopHost`, `createElectronRenderService` | node (desktop) | Tovu, OM, DIFM |
| `@jini-ai/desktop-host/shutdown` | Track pending teardown, drain/quit decisions and shutdown signal routing. | `createShutdownTracker`, `decideBeforeQuit`, `routeQuitSignals` | node | Tovu, OM, Jenzi |
| `@jini-ai/desktop-host/electron/navigation-policy` | Admit navigation/popups only within the configured shell/guest origin policy. | `isSameOrigin`, `isExternalBrowserUrl`, `installAppWindowNavigationPolicy` | node (desktop) | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/desktop-host/electron/updates` | Coordinate updater checks, restart decisions and multi-instance presence. | `createElectronUpdaterAdapter`, `createNodeUpdateTimers` | node (desktop) | Tovu |
| `@jini-ai/desktop-host/node-toolchain` | Build/write portable Node/npm/npx shims and host-named environments. | `assertCmdQuotable`, `buildNodeToolchainShims`, `writeNodeToolchain` | node | Tovu |
| `@jini-ai/desktop-host/electron/usability` | Find-in-page, zoom, spelling menus and remembered window bounds. | `registerFindInPageIpc`, `relayFindResults`, `sendFindToggle` | node (desktop) | Tovu, OM |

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
| `@jini-ai/platform` | Process supervision, PTYs, readiness and public URL/DNS guards. | `spawnBackgroundProcess`, `createTerminalService`, `assertSafePublicUrl`, `createValidatingLookup` | node | Tovu, OM, Jenzi; Jini: server |
| `@jini-ai/platform/fetch-with-timeout` | Fetch with bounded deadlines and a recognizable timeout error. | `fetchWithTimeout` | node | Tovu, OM |
| `@jini-ai/platform/secrets` | Seal secrets with AES-GCM and explicit keyrings, storage and key-rotation policy. | `AesGcmSecretSealer`, `EnvOrFileKeyring`, `FixedSiteKeyKeyring` | node | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/platform/secrets/credential-sets` | Secrets vault service, vault records and workspace-bound vault AAD; vendor credential contracts are in `@jini-ai/core/contracts/vault`. | `SecretsVaultService`, `buildVaultAad`, `selectCredentialForProvider` | node | Tovu, DIFM, Jenzi |
| `@jini-ai/platform/secrets/root-key/site-keyring-copy` | Site-key rejection diagnostics and recovery advice with injected host wording. | `createSiteKeyringCopy` | node | Tovu |
| `@jini-ai/platform/secrets/testing` | In-memory/fixed keyrings for fixtures. | `InMemoryKeyring`, `FixedRootKeyKeyring` | node | Tovu |
| `@jini-ai/platform/http/guarded` | Guard outbound requests, validate peers/redirects and pin vetted DNS addresses. | `createHttpClient`, `classifyAddress`, `createNodeGuardedHttpPorts` | node | Tovu, OM, Jenzi; Jini: integrations |
| `@jini-ai/platform/mail` | Mail templates, purpose/lane gates, sender identity, provider resolution, domain verification, delivery policy, feedback ingestion, activity and suppression operations. | `wrapMailerWithPurposeGate`, `createMailSenderIdentityResolver`, `createResolvedMailer`, `createSenderDomainVerification`, `createMailPolicyWrapper`, `createMailFeedbackIngest`, `listMailActivity` | node | Tovu, OM |
| `@jini-ai/platform/mail/smtp` | SMTP adapter over an injected native transport/module and clock. | `SmtpMailerAdapter`, `createNodemailerSmtpTransport` | node | Tovu |
| `@jini-ai/file-processor` | Model-independent reads of approved paths and conversation attachments, plus opt-in document extraction and export. | `createFileReader`, `buildFileReadTool`, `FileExtractor`, `FileExporter` | node | OM, DIFM |
| `@jini-ai/file-processor/read/pdf` | Opt-in PDF text extractor for the file reader. | `pdfExtractor` | node | OM, DIFM |
| `@jini-ai/file-processor/read/docx` | Opt-in Word (.docx) text extractor. | `docxExtractor` | node | DIFM |
| `@jini-ai/file-processor/read/xlsx` | Opt-in Excel (.xlsx) extractor. | `xlsxExtractor` | node | OM, DIFM |
| `@jini-ai/file-processor/write/pdf` | Export content to PDF and merge PDFs. | `pdfExporter`, `mergePdfs` | node | none yet |
| `@jini-ai/file-processor/write/pptx` | Export content to PowerPoint (.pptx). | `pptxExporter` | node | none yet |
| `@jini-ai/file-processor/write/docx` | Export content to Word (.docx). | `docxExporter` | node | none yet |
| `@jini-ai/platform/fs/guarded-reader` | Bounded filesystem reads with roots, deny rules and traversal limits. | `createNodeGuardedReaderFilesystem`, `createGuardedFileReader` | node | Tovu; Jini: agent-runtime |
| `@jini-ai/platform/fs/durable-json` | Atomic JSON replacement, corruption/quarantine handling and coordinated updates. | `createNodeDurableJsonPorts`, `createDurableJsonFile`, `salvageJsonPrefix` | node | Tovu, Jenzi |
| `@jini-ai/platform/fs` | Atomic file/JSON writes, path containment, env-line helpers and shared file locks. | `writeFileAtomic`, `writeJsonFileAtomicAsync`, `resolvePathWithin`, `upsertEnvLine` | node | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: daemon |
| `@jini-ai/platform/fs` | Configurable shared directory homes, atomic registries, PID running leases and verified moves; reuses durable JSON/file locks. | `resolveDirectoryHome`, `createNodeDirectoryWorkspace`, `createDirectoryRegistry`, `createDirectoryRunningLock`, `selectWorkspaceDirectory`, `moveDirectoryVerified` | node | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: daemon |
| `@jini-ai/platform/net` | Private-address checks and loopback HTTP probes; the pure IPv6/loopback hostname rules are in `@jini-ai/core/net`. | `isPrivateAddress`, `probeLoopbackHttp`, `requestLoopbackHttp` | node | Tovu |
| `@jini-ai/platform/fs/file-lock` | Sync/async cross-process locks with ownership checks and stale-owner policy. | `isContendedLockError`, `isLockStale`, `withFileLockSync` | node | Tovu, OM, DIFM, Jenzi |

## platform · `@jini-ai/sidecar`

process-bridge · [README](packages/sidecar/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/sidecar` | Allocate ports, supervise child processes and discover live daemons. | `allocatePort`, `createDaemonSupervisor`, `readLiveDaemonRegistryRecord`, `publishDoor`, `discoverDoor` | node | Tovu; Jini: agent-door, cli, server |
| `@jini-ai/sidecar/respawn-policy` | Decide bounded backoff, restart or refusal after a helper-process failure. | `createRespawnPolicy` | universal | Tovu, Jenzi |
| `@jini-ai/sidecar/supervisor` | Supervise a daemon via explicit process, clock, scheduler and reporting ports. | `createDaemonSupervisor` | universal | Tovu |
| `@jini-ai/sidecar/supervisor/node` | Native process, registry and scheduler adapters for the supervisor. | `createSupervisorRegistry`, `createNodeDaemonProcessAdapter`, `createNodeSupervisorScheduler` | node | Tovu |

## chat · `@jini-ai/chat`

state · [README](packages/chat/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/chat` | Framework-free chat contracts, transcript projection and streaming parsers; same owner as core. | `ChatTransport`, `buildTranscript`, `parsePartialJson`, `splitOnQuestionForms` | universal | OM, DIFM, Sanaa |
| `@jini-ai/chat/testing` | Synthetic long transcripts for explicit local/staging checks. | `createLongTranscriptFixture` | universal | none yet |
| `@jini-ai/chat/core` | Message/transport contracts, transcripts, partial JSON, question forms and tool/artifact parsing. | `ChatTransport`, `buildTranscript`, `parsePartialJson`, `splitOnQuestionForms` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: agent-door |
| `@jini-ai/chat/react` | Chat hooks, composer/pane components and agentic surface cards over injected transport. | `ChatPane`, `useRunStream`, `registerToolRenderer` | browser | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/chat/react/styles/reference.css` | Optional reference chat stylesheet; no JavaScript exports. | stylesheet | browser | Sanaa |
| `@jini-ai/chat/store` | Async owner-scoped conversation/message store contracts and paging errors. | `ChatStore`, `ChatOwnerScope`, `ChatStoreError` | universal | Tovu, OM, Jenzi, Sanaa |
| `@jini-ai/chat/store/sqlite` | Borrowed-kernel scoped chat store/maintenance; explicit legacy history DDL helper. | `createSqliteChatStore`, `createSqliteChatMaintenance`, `createChatHistoryStore` | node | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/chat/store/pglite` | Borrowed PGlite chat store and bounded maintenance. | `createPgliteChatStore`, `createPgliteChatMaintenance` | node | none yet |
| `@jini-ai/chat/store/postgres` | Borrowed Postgres chat store and bounded maintenance. | `createPostgresChatStore`, `createPostgresChatMaintenance` | node | none yet |
| `@jini-ai/chat/core/run-events` | Translate daemon wire events to chat events and terminal notices. | `asString`, `parseUsageEvent`, `translateRunAgentPayload` | universal | Tovu, DIFM, Jenzi |
| `@jini-ai/chat/core/ag-ui` | Project chat/run events into AG-UI and close interrupted message boundaries. | `createAgUiTranslationState`, `translateAgentEventToAgUi`, `closeAgUiRun` | universal | Tovu, DIFM |
| `@jini-ai/chat/server/ag-ui/run-input` | Parse and bound an inbound AG-UI run request: history, ids, forwarded agent and tab binding. | `resolveAgUiRunInput`, `resolveAgUiMessages` | universal | Tovu, DIFM |
| `@jini-ai/chat/core/ag-ui/reduction` | Reduce AG-UI events back into chat events, accumulating tool-call arguments per run. | `createAgUiToAgentTranslationState`, `translateAgUiEventToAgentEvent` | universal | Tovu |
| `@jini-ai/chat/server/turn-dedupe` | Bound process-local admission by scope, user turn and provider attempt; release unspent failures and acknowledge repeated delivery. | `createTurnDedupe`, `TurnDedupePort`, `TurnAdmission` | universal | V2: pending adoption |
| `@jini-ai/chat/react/embed` | Mount an embeddable chat widget with host copy and header. | `EmbedChatWidget`, `mountEmbedChat` | browser | Tovu |
| `@jini-ai/chat/browser/session-store` | Persist embed/session state through browser storage ports. | `createBrowserSessionStore` | browser | Tovu, Jenzi |
| `@jini-ai/chat/browser/frontend-session-bridge` | Framework-free, scoped page-control transport shared by React and vanilla hosts. | `createFrontendSessionBridge`, `openFetchFrontendStream` | browser | Tovu |
| `@jini-ai/chat/store/legacy` | Local-project chat session-mode vocabulary. | `ChatSessionMode` | universal | none yet |
| `@jini-ai/chat/store/legacy/sqlite` | Synchronous legacy conversation/message CRUD and unchanged DDL. | `listConversations`, `upsertMessage`, `LEGACY_CHAT_DDL` | node | Jini: server |

## admin · `@jini-ai/admin`

state · [README](packages/admin/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/admin/shell/lib/durable-run-subscription` | Bind an injected durable follower and host notices to shared run bindings with page activity tracking. | `bindDurableRunSubscription` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/agent-plugins-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createAgentPluginsBinding`, `AgentPluginsBinding` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/plugins-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createPluginsBinding`, `PluginsBinding` | browser | Tovu |
| `@jini-ai/admin/screens/providers/providers-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createProvidersBinding`, `ProvidersBinding` | browser | Tovu |
| `@jini-ai/admin/screens/settings/external-mcp-settings-binding` | Assemble existing admin screen pieces with host-injected ports, UI and copy. | `createExternalMcpSettingsHooks`, `createExternalMcpSettingsKit`, `createExternalMcpSettingsDeps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding` | Composes the admin dock with package defaults and injected host ports; preserves all hook overrides. | `bindAssistantDockShell`, `AssistantDockBinding`, `AssistantDockBindingOptions` | browser | Tovu, OM, Jenzi |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config-ledger.hooks` | Injected dock execution/discovery behavior. | `EXECUTION_CONFIG_MAX_AGE_MS`, `useExecutionConfigLedger` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config.hooks` | Injected dock execution/discovery behavior. | `UseExecutionConfig`, `DockExecutionConfigPort`, `ExecutionWrite`, `bindExecutionConfig`, `useStoredAdminKey`, `useExecutionConfig` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/byok-runtime.hooks` | Injected dock execution/discovery behavior. | `UseByokRuntime`, `useByokModels`, `useByokRuntime` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/local-cli-selection.hooks` | Injected dock execution/discovery behavior. | `UseLocalCliSelection`, `useLocalCliSelection` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/composer-discovery.hooks` | Injected dock execution/discovery behavior. | `UseComposerCapabilities`, `useComposerCapabilities`, `useComposerDiscoverySelect` | browser | Tovu, OM |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/composer-files.hooks` | Injected dock execution/discovery behavior. | `withSizeRefusalCopy` | browser | Tovu, OM, Jenzi |
| `@jini-ai/admin` | Framework-free admin panel/route/transport contracts; same owner as core. | `AdminPanel`, `resolvePanels`, `buildNav` | universal | none yet |
| `@jini-ai/admin/core` | Panel registry, navigation, route matching, permission display rules and HTTP transport. | `AdminPanel`, `resolvePanels`, `buildNav`, `createHttpTransport` | universal | Tovu, DIFM, Jenzi |
| `@jini-ai/admin/browser` | Browser navigation, internal-link interception and shell History API wiring. | `installInternalLinkInterceptor`, `navigate`, `readRoutePath` | browser | Tovu, Jenzi |
| `@jini-ai/admin/pages/page-editor-host` | Assemble page editor chrome and rules with injected UI/CMS, theme and host hooks. | `bindPageEditorHost`, `PageEditorHostBinding` | browser | Tovu |
| `@jini-ai/admin/pages/hooks/page-editor-host.hooks` | Bind page editor shell hooks and rules with injected API, theme, locale, browser and navigation ports. | `bindPageEditorHostHooks`, `PageEditorHostHooksBinding` | browser | Tovu |
| `@jini-ai/admin/react` | Admin React hooks, primitives and screens; shared controls use ui-kit. | `AdminShell`, `Sidebar`, `ConfirmButton` | browser | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/admin/react/shell` | Session-gated admin shell with derived panels, navigation and assistant slot. | `AdminShell`, `useAdminShellSession` | browser | Jenzi |
| `@jini-ai/admin/react/shell/appearance` | Bind injected settings and theme hooks to a shared appearance draft store and refresh scope. | `bindAdminAppearance`, `createAppearanceDraftStore`, `useAdminAppearance`, `useSettingsAppearance` | browser | Tovu |
| `@jini-ai/admin/shell/lib/paint-admin-accent` | Paint or clear accent tokens using an injected contrast resolver; bind the appearance hook painter contract. | `paintAdminAccent`, `createAdminAccentPainter` | browser | Tovu |
| `@jini-ai/admin/react/entities` | Schema-driven entity list/detail/create/edit panels with injected registries. | `EntityList`, `EntityEdit`, `createEntityPanel` | browser | none yet |
| `@jini-ai/admin/browser/shell-navigation` | Query-preserving browser navigation for the admin shell. | `createAdminShellNavigation` | browser | Tovu, Jenzi |
| `@jini-ai/admin/core/module` | Assemble declared modules into an admin from host ports; declare modules with `defineAdminModule`/`adminPort` from `@jini-ai/core/contracts/admin-module`. | `createAdmin`, `AdminHostPorts`, `AdminOptions` | universal | Tovu, OM, DIFM |
| `@jini-ai/admin/core/settings-tabs` | Injected ledger codecs for instructions, notifications, consent, appearance, locale and interface preferences; consent event adapter with injected browser access. | `createSettingsTabs`, `createPrivacyConsentBrowserAdapter`, `DEFAULT_INSTRUCTIONS`, `DEFAULT_PRIVACY`, `AppearanceConfig`, `InterfaceConfig` | universal | Tovu |
| `@jini-ai/admin/core/react` | Bind module pages/tab views to a React renderer and subscribe to a module controller without reimplementing its state. | `bindReact`, `useController`, `AdminRecoveryProvider` | browser | Tovu, OM |
| `@jini-ai/admin/react/overlays` | Owned overlay controller and portal host. | `createOverlayController`, `OverlayHost` | browser | Tovu |
| `@jini-ai/admin/media` | Media library module, controllers and injected asset/provider ports. | `mediaModule`, `mediaApiToken`, `mediaProvidersToken` | universal | Tovu, OM |
| `@jini-ai/admin/media/react` | React media library page bound to the media module. | `media`, `useMediaPorts` | browser | Tovu, OM |
| `@jini-ai/admin/media/adapters/http` | Adapt host HTTP transport to the media API. | `createHttpMediaApi` | universal | Tovu |
| `@jini-ai/admin/media/adapters/memory` | In-memory media assets/providers for fixtures and previews. | `createMemoryMediaApi`, `createMemoryMediaProviders` | universal | none yet |
| `@jini-ai/admin/media/conformance` | Media API conformance scenarios; explicit validation helper. | `runMediaApiConformance` | universal | none yet |
| `@jini-ai/admin/screens/settings/settings-ui-bindings` | Adapt injected settings kit components and render a version-only About panel with host copy. | `createSettingsUiKitAdapters`, `bindSettingsAboutPanel` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-conversation-deep-link` | Build encoded conversation links and admit only owner-visible conversations. | `createConversationLinkBuilder`, `createOwnedConversationLookup`, `useApplyConversationDeepLink` | browser | Tovu |
| `@jini-ai/admin/screens/storage/storage-screen-bindings` | Bind storage screens, safe error reporting and page-title restoration through ports. | `bindStorageScreen`, `createStorageReporter`, `createStorageDocumentTitle` | browser | Tovu |
| `@jini-ai/admin/contracts/*` | Focused framework-free editor/menu/domain contracts; wildcard import family. | `credentialManagementToken`, `mediaPickerToken`, `playgroundRenderTargetToken` | universal | Tovu |
| `@jini-ai/admin/security` | Credential/access-token/root-key module and controllers; host owns secure operations. | `securityModule`, `securityMessagesEn`, `createAccessTokensController` | universal | Tovu |
| `@jini-ai/admin/security/react` | React security panels over injected security ports. | `security`, `useSecurityPorts` | browser | Tovu |
| `@jini-ai/admin/security/react/live/security-panel-bindings` | Assemble injected credential, site-key and owner-auth panels; hosts supply all components, hooks, ports and product copy. | `createSecurityPanelFactory` | browser | Tovu |
| `@jini-ai/integrations/react/credentials/OtherCredentialsSection` | Credential rows with injected locale, removal dialog and host copy; bind once for stable component identity. | `OtherCredentialEntry`, `bindOtherCredentialEntry` | browser | Tovu |
| `@jini-ai/admin/security/adapters/http` | HTTP adapters for tokens, other credentials and root keys. | `createHttpSecurityApi`, `createHttpOtherCredentials`, `createHttpRootKey` | universal | Tovu |
| `@jini-ai/admin/security/adapters/memory` | In-memory security APIs for fixtures and previews. | `createMemorySecurityApi`, `createMemoryOtherCredentials`, `createMemoryRootKey` | universal | none yet |
| `@jini-ai/admin/security/conformance` | Security API conformance scenarios; explicit validation helper. | `runSecurityApiConformance` | universal | none yet |
| `@jini-ai/admin/agent-plugins` | Agent-plugin administration module, state and activation contracts. | `agentPluginsModule`, `createAgentPluginsController`, `AgentPluginsState` | universal | none yet |
| `@jini-ai/admin/agent-plugins/react` | React plugin list/details/activation views. | `agentPlugins`, `useAgentPluginsPorts` | browser | Tovu, OM, DIFM |
| `@jini-ai/admin/agent-plugins/adapters/http` | HTTP adapter for plugin administration. | `createHttpAgentPluginsApi` | universal | none yet |
| `@jini-ai/admin/agent-plugins/adapters/memory` | In-memory plugin administration adapter. | `createMemoryAgentPluginsApi` | universal | none yet |
| `@jini-ai/admin/agent-plugins/conformance` | Agent-plugin API conformance scenarios; explicit validation helper. | `runAgentPluginsApiConformance` | universal | none yet |

## canvas · `@jini-ai/canvas`

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/canvas` | Authorize design commands, revision writes, restore, prototype flow, linked content, tokens and artifact output. | `createDesignCanvas`, `stepFlow`, `createCanvasHtmlPort` | universal | Jenzi |
| `@jini-ai/canvas/board` | Project editable screens, layout, free drawing, selection and offline document cards. | `BoardCanvas`, `ScreenFrame`, `BoardStorePort` | browser | Jenzi |
| `@jini-ai/canvas/sql` | Persist board snapshots and checkpoints on a host-injected database kernel. | `createSqlCanvasStore`, `createSqlBoardStore`, `canvasMigrations` | node | none yet |
| `@jini-ai/canvas/adapters/browser-capture` | Capture authorized offline pages with bounded CSS-pixel geometry. | `createBrowserCapture`, `createBrowserCaptureScreenshot` | browser | none yet |
| `@jini-ai/canvas/sketch-editor` | Sketch scene rendering and save/export, with an injected engine. | `SketchEditor`, `SketchEditorEnginePort` | browser | none yet |
| `@jini-ai/canvas/annotation-canvas` | Mark and annotate host content; inject capture and submission. | `AnnotationCanvas`, `AnnotationCanvasPort` | browser | DIFM |
| `@jini-ai/canvas/views/core` | Versioned A2UI pages, validation, ordered edits, merge and discovery wiring. | `compileCanvas`, `editCanvas`, `rebaseCanvas`, `createCanvasCatalog` | universal | none yet |
| `@jini-ai/canvas/views` | Live page, inert preview, palette/settings and revisioned page editing. | `ViewCanvas`, `CanvasEditor`, `CanvasPageStorePort` | browser | none yet |
| `@jini-ai/canvas/html-editor` | Interactive HTML editing with injected engine and source-range parser. | `InteractiveHtmlEditor`, `HtmlEditorDependencies` | browser | Tovu |
| `@jini-ai/canvas/adapters/excalidraw` | Bind the stock sketch and board engines and their CSS. | `realSketchEditorEngine`, `excalidrawBoardScene`, `SketchEditor` | browser | Jenzi, Sanaa |
| `@jini-ai/canvas/adapters/grapesjs` | Bind the stock HTML editor, source parser and editor CSS. | `InteractiveHtmlEditor`, `findEditorBlockOpening` | browser | Tovu |

## ui · `@jini-ai/ui`

react-library · [README](packages/ui/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/ui` | Reusable React features: boards, versions, dialogs, menus, dropzones and i18n. | `ResourceBoard`, `TabbedDialog`, `CommandPalette` | browser | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: chat |
| `@jini-ai/ui/core` | Framework-free feature rules/ports for settings, agents, connectors, media and memory. | `resolveInitialActiveTabId`, `isAllowedEndpointUrl`, `credentialsForPreset` | universal | Tovu, Jenzi |
| `@jini-ai/ui/mcp-ui` | Host official MCP-UI iframes with lifecycle, messaging and tool-call coordination. | `McpUiHost`, `useMcpUiHost` | browser | Tovu, OM, DIFM, Sanaa |
| `@jini-ai/ui/mcp-ui/surfaces` | Build forms and approval cards without React. | `buildFormSurface`, `buildConfirmationSurface`, `buildOutcomeSurface` | universal | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/ui/mcp-ui/secret-card` | One shared prepare/form/save/report lifecycle for human-only secret cards. | `defineSecretCardTool` | universal | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/ui/interactive-ui` | Render registered interactive component families with optional Radix/chart peers. | `DEFAULT_INTERACTIVE_UI_REGISTRY`, `NativeDataTable`, `ShadcnDataTable` | browser | Tovu, OM, Sanaa |
| `@jini-ai/ui/interactive-ui/manifests` | Framework-free component manifests and prop schemas for tool builders. | `ALL_MANIFESTS`, `InteractiveComponentManifest` | universal | Tovu, OM |
| `@jini-ai/ui/a2ui` | Build a catalog from registered UI components. | `buildA2uiCatalogFromRegistry` | browser | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/ui/renderers` | Artifact renderer registry, Markdown/media/code and sandboxed HTML previews. | `RendererRegistry`, `createDefaultRendererRegistry`, `renderMarkdownToSafeHtml` | browser | Tovu, DIFM, Jenzi |
| `@jini-ai/ui/interactive-ui.css` | Interactive surface styling; no JavaScript exports. | stylesheet | browser | Tovu, OM |
| `@jini-ai/ui/settings-dialog.css` | Settings-dialog shell/tab styling; no JavaScript exports. | stylesheet | browser | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/ui/tabbed-dialog.css` | Generic tabbed-dialog styling; no JavaScript exports. | stylesheet | browser | Tovu, Jenzi |
| `@jini-ai/ui/remixicon.css` | Remix icon styling; no JavaScript exports. | stylesheet | browser | Sanaa |
| `@jini-ai/ui/admin-widgets` | Rich select, info tips, expandable content, image previews and coming-soon widgets. | `Select`, `InfoTip`, `SeeMore`, `ImagePreviewModal` | browser | Tovu, OM, Jenzi; Jini: chat |
| `@jini-ai/ui/panel-kit` | Focus/dirty/async/serial-write helpers and panel infrastructure (timestamp formatting is `formatTimestamp` in `@jini-ai/core/text`). | `useFocusTrap`, `useDirtyGuard`, `useSerialWrites`, `useAsyncAction` | browser | Tovu, OM, Jenzi; Jini: chat |
| `@jini-ai/ui/fetch-query` | React provider, cached loaders, mutations and invalidation hooks over core/fetch; deprecated neutral type re-exports. | `FetchQueryProvider`, `useFetchQuery`, `useFetchMutation`, `useCachedLoader` | browser | Tovu, OM, Jenzi |
| `@jini-ai/ui/tab-strip` | Controlled tab bar, keyboard navigation and horizontal scrolling. | `TabBar`, `useTabBarKeyboard`, `useScrollableTabStrip` | browser | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: chat |
| `@jini-ai/ui/sortable` | Versioned navigation order, stable handles and replayable move commands. | `parseSortableOrder`, `applySortableCommand`, `describeSortable` | universal | Jenzi |
| `@jini-ai/ui/sortable/react` | Host-rendered reorderable groups and rows with keyboard, touch and mouse sensors. | `SortableGroups`, `SortableGroup`, `SortableItem`, `useSortableOrder` | browser | Jenzi |
| `@jini-ai/ui/sortable/style.css` | Optional base styles for hosts that do not supply their own. | stylesheet | browser | Jenzi |
| `@jini-ai/ui/admin-widgets.css` | Admin widget styling; no JavaScript exports. | stylesheet | browser | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/ui/theme` | Default and apply palettes, fonts and density; resolve user/system color scheme. | `AdminTheme`, `defaultAdminTheme`, `applyAdminTheme`, `resolveColorScheme` | browser | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/ui/styles/*` | Shared style assets including variables.css and admin.css; wildcard family. | `variables.css`, `admin.css` | browser | OM, DIFM, Jenzi, Sanaa |

Retained families exported from `@jini-ai/ui` (root); these are features, not additional package export subpaths.

| Family / source | What it does | Key exports | Runtime | Used by |
|---|---|---|---|---|

## ui · `@jini-ai/ui-kit`

state · [README](packages/ui-kit/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/ui-kit` | Framework-free component contract, agent attrs, guarded confirmation controller. | `KIT_CONTRACT`, `createConfirmController`, `needs` | universal | Tovu; Jini: user-management |
| `@jini-ai/ui-kit/react` | Injectable component facades, provider, overlays, guarded confirmation. | `KitProvider`, `Button`, `Select`, `ConfirmDialog`, `Tabs`, `Menu` | browser | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: user-management |
| `@jini-ai/ui-kit/react/native` | Native default implementations of the 16 implemented kit controls. | `nativeKit` | browser | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/ui-kit/react/native/styles.css` | Optional native kit stylesheet in jini.kit layer; no JavaScript exports. | stylesheet | browser | OM, DIFM, Jenzi, Sanaa |

## capability · `@jini-ai/analytics`

analytics · [README](packages/analytics/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/analytics` | Privacy-bounded visitor-hit normalization/ingestion, daily salts and storage ports. | `ingestHit`, `normalizeIngestContext`, `deriveDailySalt`, `LocalBufferSink` | node | Tovu |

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
| `@jini-ai/cms/react/widgets/WidgetConfigFields/MediaContentEditor` | Structured media and HTML editor with injected preview, media library, components and hooks. | `bindMediaContentEditor`, `MediaContentEditor`, `MediaContentEditorProps` | browser | Tovu |
| `@jini-ai/cms/admin-http/routes/external-mcp/oauth` | Mount external MCP sign-in, saved selections and device polling through injected admission ports. | `registerExternalMcpOAuthConnectRoutes`, `registerExternalMcpOAuthPollRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/install` | Authorize folder/ZIP preview and install before consuming upload bytes. | `registerPluginInstallRoutes`, `readZipUpload` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/template-preview-render` | Preview authorized content through injected bare-page and theme renderers. | `createPostPreviewRenderer`, `TemplatePreviewRenderError` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/peer-transport` | Resolve per-request peer calls and mount plan, confirm and execute with live-site preflight. | `createPeerCallResolver`, `registerPublishContentPeerPushRoutes`, `respondWithPeerActionError` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-site/trigger` | Gate publish config, consent, domain changes and the shared run slot. | `registerPublishTriggerRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-site/destinations` | List destinations with request-scoped publishing-trust authorization. | `registerPublishDestinationsRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/route-binding` | Bind host registration and request preflight without a server framework dependency. | `memberPreflightApp` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/media-serving-binding` | Bind live media repositories, access evidence and hashing to the shared public media handlers. | `createPublicMediaRouteBinding`, `PublicMediaBindingDeps` | node | Tovu |
| `@jini-ai/cms/react/widgets/WidgetConfigFields/WidgetConfigFields` | Injected widget/entry editor view. | `WidgetConfigFieldsProps`, `WidgetConfigFields` | browser | Tovu |
| `@jini-ai/cms/react/collections/CollectionEntryEditor` | Injected widget/entry editor view. | `CollectionEntryEditorProps`, `CollectionEntryViewController`, `CollectionEntryEditor` | browser | Tovu, Jenzi |
| `@jini-ai/cms` | Content kernel contracts and services; same framework-free owner as core. | `executeCommand`, `assertEntityLive`, `requireToolPermission` | universal | none yet |
| `@jini-ai/cms/public-http/routes/site/pages/response-markup` | Partial placement and ordered link/form-feedback finalization with injected validation, slot defaults, hostname and copy. | `createPublicPageWidgetRenderer`, `finishPublicPageFormResult` | universal | Tovu |
| `@jini-ai/cms/core` | Content events/outbox contracts, audited commands, registries and domain ports. | `executeCommand`, `assertEntityLive`, `requireToolPermission` | universal | Tovu, Jenzi |
| `@jini-ai/cms/forms` | Forms definitions, submissions and delivery planning. | `createFormDefinition`, `planFormDeliveries` | universal | Tovu, OM; Jini: agent-plugins |
| `@jini-ai/cms/navigation` | Navigation trees, target validation and audited navigation mutations. | `createNavMenuReadModel`, `menuVersionConflictError`, `createMenu` | universal | Tovu |
| `@jini-ai/cms/media` | Media/rendition services, blob storage, transforms and journaled garbage collection. | `MediaRecord`, `AssetBlobRecord`, `computeBlobStorageKey` | node | Tovu, OM |
| `@jini-ai/cms/workspace` | Workspace validation, creation and lifecycle through host repositories. | `createWorkspace`, `updateWorkspace`, `deleteWorkspace` | universal | Tovu |
| `@jini-ai/cms/entries` | Validate and author/update content entries with explicit content-type/actor context. | `listEntries`, `validateFieldsAgainstSchema`, `selectVisibleEntryFields` | universal | Tovu, Jenzi |
| `@jini-ai/cms/content-types` | Define fields, storage/index policy and content-type schema transitions. | `isContentTypeFieldKind`, `isIndexableFieldKind`, `listContentTypes` | universal | Tovu |
| `@jini-ai/cms/taxonomy` | Terms, hierarchies and content associations with cycle/scope checks. | `wouldCreateCycle`, `validateContentJoin`, `validateHierarchyAssignment` | universal | Tovu |
| `@jini-ai/cms/presentation` | Presentation/theme selection through host settings repositories. | `getPresentationSettings`, `setActiveTheme` | universal | Tovu |
| `@jini-ai/cms/media/import` | Bound and validate outbound image downloads and sniffed content. | `parseImportUrl`, `buildImportFilename`, `validateImageBytes` | universal | Tovu, OM |
| `@jini-ai/cms/media/site-generation/tool-registrations` | Media generation tools over injected vendor, credential, HTTP and storage ports. | `bindMediaGenerationTools`, `buildMediaGenerationRegistrations`, `contributeMediaGenerationTools` | node | Tovu |
| `@jini-ai/cms/media/site-generation/bindings-contracts` | Shared host dependency contract for media generation; contains no vendor implementation. | `MediaGenerationHostToolDeps` | universal | Tovu |
| `@jini-ai/cms/media/site-import/bindings` | Bind guarded remote, local and staged imports with host limits and filesystem policy. | `bindMediaImportTools`, `MediaImportToolDeps` | universal | Tovu |
| `@jini-ai/cms/media/site/import-video-conversion` | Keep originals and bind buffered/staged web copies to injected converter ports and host link copy. | `bindVideoImportUploaders`, `VideoImportHostOptions`, `withVideoConversionOnImport` | node | Tovu |
| `@jini-ai/cms/media/site/publish-content` | Media publish planning, validation, application and undo with injected hash/blob bindings. | `bindMediaPublishContributor`, `contributeMediaPublish` | node | Tovu |
| `@jini-ai/http-kit/settings` | Mount settings routes with host paths/security (target-workspace resolution is in `@jini-ai/core/settings`). | `registerSettingsRoutes`, `respondToSettingsError` | node | none yet |
| `@jini-ai/cms/posts/tool-registrations` | Bind post tool contributors to injected host policy, catalogs and runtime ports. | `bindPostTools`, `buildPostRegistrations` | universal | Tovu |
| `@jini-ai/cms/posts/post-tool-deps` | Shared host/runtime dependency contracts for post tool bindings. | `PostToolHost`, `PostToolRuntimeDeps` | universal | Tovu |
| `@jini-ai/cms/trash` | Soft delete, restore and leased purge/sweep using host entity adapters. | `computePurgeAfter`, `createTrashService`, `bindForgetRemovedEntity`, `bindTrashItemTool`, `TrashItemHostDeps`, `TrashItemHostDelegate` | universal | Tovu |
| `@jini-ai/cms/trash/permanent/tool-registrations` | Bind permanent-delete contributors to injected confirmation, catalog and preparation ports. | `bindPermanentDeleteTools`, `PermanentDeleteToolHost`, `PermanentDeleteRuntimeDeps` | universal | Tovu, Jenzi |

## capability · `@jini-ai/cms-forms`

content-model · [README](packages/cms/forms/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|

## capability · `@jini-ai/commerce`

commerce · [README](packages/commerce/README.md) · [source map](packages/commerce/source-map.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/commerce` | Catalog/checkout/webhook inbox/status mapping; commerce remains off in production composition. | `checkout`, `payOrder`, `toSiteProducts`, `readCommerceStatus` | universal | Tovu |
| `@jini-ai/commerce/repo` | Borrowed Kysely catalog repositories; host owns unchanged commerce tables. | `commerceProductRepoFor`, `commercePriceRepoFor`, `commerceOrderRepoFor` | node | Tovu |
| `@jini-ai/commerce/http` | Mount explicitly opted-in raw-byte signed payment webhooks before JSON parsing. | `registerPaymentsWebhookRoute` | node | Tovu |
| `@jini-ai/commerce/react` | Unregistered read-only Payments overview with host-injected locale. | `Payments` | browser | none yet |
| `@jini-ai/commerce/tools` | Explicit opt-in read-only commerce status tool contributor. | `contributeCommerceGetStatusTools` | universal | Tovu |

## capability · `@jini-ai/cookie-consent`

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/cookie-consent/site/runtime` | Shared publication, document assets, public consent routes, receipts and collectors through injected host ports. | `createSiteConsentRuntime` | universal | Tovu |

## capability · `@jini-ai/devops`

devops · [README](packages/devops/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/devops/deploy/site/static-publish/admin-publish-read` | Bind target/config reads and credential readiness previews to host registry and inspection ports. | `createAdminPublishRead`, `publishTargetsFor`, `credentialChoice` | universal | Tovu |
| `@jini-ai/devops/deploy/site/static-publish/publish-run` | Bind admin publish inputs to an injected run owner; share job snapshots and durable history with tools. | `createAdminPublishStart`, `startPublishRun`, `getPublishRunSnapshot` | node | Tovu |
| `@jini-ai/devops/source-control` | Trusted provider catalog, repository validation, export preview and commit orchestration. | `repositoryTargetError`, `validateCommitTarget`, `createSourceControlProviderKit` | node | Tovu, Jenzi |
| `@jini-ai/devops/static-export` | Export routes/assets through manifest/app/writer ports with bounded failure reports. | `firstExportFailure`, `createExportFetchAdapter` | node | Tovu |
| `@jini-ai/devops/static-export/node` | Native loopback-app, artifact-writer and theme-asset inventory adapters. | `createNodeArtifactWriter`, `createNodeAppFactory`, `createNodeAssetSource` | node | none yet |
| `@jini-ai/devops/packaging/electron` | Stage/verify desktop dependencies, reachable imports, archive bytes and freshness. | `treeQuietProblems`, `isBundleInput`, `shellStalenessFailure` | node | Tovu |
| `@jini-ai/devops/packaging/electron/typescript` | Parse imports with a host-supplied TypeScript AST module. | `createTypeScriptImportReader` | node | Tovu |
| `@jini-ai/devops/agent-jobs` | Run bounded CLI jobs with resume, stdin prompts, raw logs and streamed completion. | `parseCodexRun`, `buildCodexInvocation`, `runAgentJobs` | node | none yet |
| `@jini-ai/devops` | Domain marker only; import the implemented capability subpaths. | none (domain marker) | node | none yet |
| `@jini-ai/devops/backup/site/service-bindings` | Compose standard backup jobs, uploads, scope and size helpers through host-injected credential/archive policy. | `createSiteBackupServiceBindings`, `SiteBackupServiceBindings` | node | Tovu |
| `@jini-ai/devops/backup/site/tool-registrations` | Build the backup/share/import catalog, handlers and injected safe-error allowlist. | `bindSiteBackupTools`, `createSiteBackupModelFacingErrors`, `siteBackupDerivedRisk` | universal | Tovu |
| `@jini-ai/devops/deploy` | DeployTarget seam, guarded publish tool and host-owned hosting modules; no vendor. | `DeployTarget`, `DeployTargetToken`, `publishDeploy`, `createDeployPublishToolRegistration` | node | Tovu, Jenzi |
| `@jini-ai/devops/deploy/react/StaticSiteTab` | Static-site screen and composition of export, publish and credential controllers; the host injects hooks, ports, timers, UI kit and product policy. | `StaticSiteTab`, `StaticSiteTabProps`, `StaticSiteTabBinding`, `bindStaticSiteTab`, `createStaticSiteTabProps` | browser | Tovu |
| `@jini-ai/devops/checks/published-types` | Check published type surfaces, registry drift, links and captured compiler logs. | `registryDependencies`, `parseDiagnosticBlocks`, `check` | node | Tovu |
| `@jini-ai/devops/checks/package-lock` | Gate npm v2/v3 lockfile publication against injected registry origins and path prefixes. | `verifyPackageLock`, `jini-check-package-lock` (Node CLI) | universal | none yet |
| `@jini-ai/devops/checks/coverage` | Parse LCOV and assess floors, diffs, inventory and baseline contamination. | `pct`, `toRepoRelative`, `isIntegrationTestFile` | node | Tovu |
| `@jini-ai/devops/checks/node` | Explicit filesystem/process/environment/installer adapters for checks. | `createNodeFilesystem`, `createNodeEnvLoader`, `createNodeProcessRunner` | node | Tovu |
| `@jini-ai/devops/local-dev` | Load host env files, inspect listeners, and bind preview ports with bounded collision retries and shutdown leases. | `loadRepoRootEnvFile`, `parseLsofListeners`, `listenersOn`, `createPreviewPortPicker` | node | Tovu |
| `@jini-ai/devops/deploy/node` | Native guarded, DNS-pinned reachability adapters for deployment. | `createNodeReachabilityPorts` | node | Tovu |

## capability · `@jini-ai/memory`

memory-store · [README](packages/memory/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/memory` | Durable indexed Markdown notes, extraction-attempt logs, verification scorecards and verification logs. | `createNoteStore`, `createExtractionLog`, `enforceVerify`, `createVerifyLog` | node | DIFM |

## capability · `@jini-ai/registry`

registry · [README](packages/registry/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/registry/tool-catalog/sqlite` | Atomic tool catalog reseeding and FTS5/BM25 search on a borrowed handle. | `ensureToolCatalogTables`, `reseedToolCatalog`, `getToolCatalogEntry` | node | Tovu; Jini: server |
| `@jini-ai/registry/tool-catalog-builder` | Build/search a catalog using host sources, storage and enrichment policy. | `createRefreshingToolCatalogQuery`, `listToolCatalogEntries` | universal | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/registry/tool-catalog-builder/sqlite` | Borrowed SQLite storage factory for the catalog builder. | `createSqliteCatalogStoreFactory` | node | Tovu, DIFM |

## capability · `@jini-ai/sandbox`

execution-adapter · [README](packages/sandbox/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/sandbox/node-worker` | Bounded per-call worker execution with entry paths, codecs, clocks and resource budgets. | `runInWorkerSandbox`, `renderInWorkerSandbox`, `createNodeWorkerFactory` | node | Tovu |

## capability · `@jini-ai/search`

search · [README](packages/search/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/search` | Site-search provider contract, registry, single-writer indexer and fail-closed query service. | `SearchProvider`, `createSearchProviderRegistry`, `createSearchIndexer`, `createSearchService`, `searchIndexName` | universal | Tovu |
| `@jini-ai/search/contribution` | Plugin-contributed search providers (vendors public-only). | `defineSearchProviderContribution` | node | Tovu |
| `@jini-ai/search/tools` | `search_query`, `search_status`, `search_reindex`, `search_set_provider` agent tools. | `buildSearchToolRegistrations`, `catalog` | universal | Tovu |
| `@jini-ai/search/testkit` | Provider conformance kit, in-memory reference provider and fakes. | `runSearchProviderConformance`, `createInMemorySearchProvider` | universal | none yet |

## capability · `@jini-ai/user-management`

user-management · [README](packages/user-management/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/user-management/admin-http/owner/passkey-routes` | Bind owner passkey enrollment/login/status to host transport, store, MFA and WebAuthn ports. | `bindOwnerPasskeyRoutes`, `registerOwnerPasskeyRoutes` | universal | Tovu |
| `@jini-ai/user-management/member-login/oidc-request` | Complete callback/email-proof requests with deferred host session cookies and analytics. | `completeMemberOidcCallbackRequest`, `verifyMemberOidcEmailRequest`, `MemberOidcRequestPorts` | node | Tovu |
| `@jini-ai/user-management/member-login/unlink-identity` | Bind live session readers to identity unlink, locked revalidation and session reissue. | `createMemberIdentityUnlinkRequests`, `unlinkMemberIdentity` | node | Tovu |
| `@jini-ai/user-management` | Identity records, repositories, grants, permission vocabulary and domain errors. | `PrincipalRecord`, `SessionRecord`, `permissionCatalog` | universal | Tovu |
| `@jini-ai/user-management/newsletter/delivery/tool-bindings` | Bind newsletter delivery adapters, product copy and an exchange-store factory to the existing delivery registrations. | `bindNewsletterDeliveryTools`, `BoundNewsletterDeliveryToolDeps`, `NewsletterDeliveryHostBindings`, `NewsletterDeliveryBindingPorts` | universal | Tovu |
| `@jini-ai/user-management/server` | Authentication, sessions, authorization, administration, hashing, seeding and tool registrations. | `login`, `validateSession`, `buildIdentityRegistrations`, `Argon2PasswordHasher` | node | Tovu, Jenzi |
| `@jini-ai/user-management/mail/status/tool-registrations` | Mail status and approval-gated test-send tools over host mail and confirmation ports. | `buildMailStatusRegistrations`, `contributeMailStatusTools` | universal | none yet |
| `@jini-ai/user-management/mail/status/provider-operations` | Plan and save provider credentials without activation, and recheck explicit provider changes. | `planMailProviderCredential`, `saveMailProviderCredential`, `activateMailProvider` | universal | Tovu |
| `@jini-ai/user-management/mail/status/provider-tool-registrations` | Discover provider/plugin metadata and hand credential setup to the host's secure form. | `buildMailProviderRegistrations`, `contributeMailProviderTools` | universal | Tovu |
| `@jini-ai/user-management/mail/status/delivery-tool-registrations` | Mail readiness, activity, suppressions and approval-gated capture removal. | `buildMailDeliveryRegistrations`, `contributeMailDeliveryTools` | universal | Tovu |
| `@jini-ai/user-management/members/tool-registrations` | Members tools using injected host read vocabulary and mail transport. | `buildMembersRegistrations`, `contributeMembersTools` | universal | Tovu |
| `@jini-ai/user-management/newsletter/tool-registrations` | Newsletter tools with host read vocabulary and service dependency builders. | `buildNewsletterRegistrations`, `contributeNewsletterTools` | universal | Tovu |
| `@jini-ai/user-management/newsletter/tool-registrations.deps` | Assemble the send pipeline with the bound launch setting, defaulting to disabled. | `toNewsletterSendPipelineDeps` | universal | Tovu |
| `@jini-ai/user-management/newsletter/delivery/tool-registrations` | Owner test sends and approval-gated campaign delivery with injected confirmation, copy and diagnostics. | `buildNewsletterDeliveryRegistrations`, `contributeNewsletterDeliveryTools` | universal | none yet |
| `@jini-ai/user-management/identity/sql/kernel-user-trash-adapter` | User trash adapter over an injected kernel, account guard, event serializer and purge port; optional entity namespace. | `createUserTrashAdapter`, `USER_ENTITY_TYPE`, `UserTrashAdapterDeps` | universal | Tovu |
| `@jini-ai/user-management/react` | Login/Users/Members screens and hooks with host session/workspace/API ports. | `Login`, `Users`, `Members`, `useUsers` | browser | Tovu, Jenzi |
| `@jini-ai/user-management/react/testing` | Fake login/users/roles/members ports for fixtures. | `createFakeLoginPort`, `createFakeUsersPort`, `createFakeRolesPort` | browser | none yet |
| `@jini-ai/user-management/mail/status/host-bindings` | Bind mail tool contributors and provider credentials to injected host operations, category and stores. | `bindMailStatusTools`, `bindMailDeliveryTools`, `bindMailProviderCredentials` | universal | Tovu |

## capability · `@jini-ai/theming`

theming · [README](packages/theming/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/theming` | Theme token vocabulary, the default theme and the default appearance setting. | `themeTokens`, `requiredTokens`, `defaultTheme`, `defaultAppearance` | universal | Jenzi, Sanaa |
| `@jini-ai/theming/fallback` | Generate fallback CSS custom properties and bridge a theme into a stylesheet. | `createJiniFallbackCss`, `themeBridgeCss`, `createThemeSheet` | universal | Jenzi, Sanaa |
| `@jini-ai/theming/server` | Appearance service over a host store, plus agent tool registrations to change it. | `createAppearance`, `createAppearanceToolRegistrations` | node | none yet |
| `@jini-ai/theming/react` | Appearance settings component over a host client. | `Appearance` | browser | none yet |
| `@jini-ai/theming/react.css` | Stylesheet for the Appearance component. | CSS asset | browser | none yet |

## capability · `@jini-ai/rn-app-modules`

app-modules · [README](packages/rn-app-modules/README.md) · React Native modules with synthetic test hosts.

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/rn-app-modules/notifications` | Native notifications inbox view. | `NotificationsInboxView` | react-native | none yet |
| `@jini-ai/rn-app-modules/notifications/core` | Notification inbox records, preferences and typed errors. | `NotificationEventConflictError`, `NOTIFICATIONS_NOT_FOUND` | universal | none yet |
| `@jini-ai/rn-app-modules/notifications/testing` | In-memory notifications store and synthetic fixtures for tests. | `createInMemoryNotificationsStore`, `createSyntheticClock` | universal | none yet |
| `@jini-ai/rn-app-modules/settings/core` | Settings boundary over Jini's settings ledger: resolved settings and typed errors. | `SettingsRevisionConflictError`, `SETTINGS_AUTHORIZATION_DENIED` | universal | none yet |
| `@jini-ai/rn-app-modules/settings/testing` | Fake settings host and synthetic fixtures. | `createFakeSettingsHost`, `SYNTHETIC_SETTINGS_DEFINITION` | universal | none yet |
| `@jini-ai/rn-app-modules/sync/core` | Local/server sync change pages, local writes and typed errors. | `SYNC_REVISION_CONFLICT`, `SYNC_MUTATION_CONFLICT` | universal | none yet |
| `@jini-ai/rn-app-modules/sync/testing` | In-memory local and server sync hosts, barriers and fault injection. | `createInMemoryLocalHost`, `createInMemoryServerHost`, `createFaultInjector` | universal | none yet |

## tooling · `@jini-ai/plugin-catalog`

plugin-packaging · [README](packages/plugin-catalog/README.md) · Metadata for independently installed plugins; no plugin payloads.

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/plugin-catalog/catalog` | Static catalog of installable Jini plugins. | `catalog.json` asset | universal | none yet |

**Not listed on purpose:** `@jini-ai/integration-tests` and `@jini-ai/plugin-fixture-provider` are private, test-only packages (cross-package integration suites and a plugin-host conformance fixture); apps must not import them. Charts via Recharts is not its own package: it ships as the `@jini-ai/agent-plugins/charts-recharts` agent plugin and the `@jini-ai/provider-plugins/charts-recharts/*` provider plugin.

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
| `@jini-ai/vibecoding/core` | EditTarget port, edit application, bounded edit history and per-turn text receipts with conditional Undo. | `EditTarget`, `applyEdits`, `createEditHistory`, `createTurnChangeReceipt`, `undoTurnChangeReceipt` | universal | Jenzi |
| `@jini-ai/vibecoding/html` | Address tagged regions of one HTML document with an injected parser/store. | `createHtmlRegionTarget`, `isValidRegionHandle` | universal | Tovu |
| `@jini-ai/vibecoding/html/node` | parse5-backed region parser and whole-document validation for Node hosts. | `createParse5RegionParser`, `isValidRegionHandle` | node | Tovu |
| `@jini-ai/vibecoding/react` | Subscribable edit sessions, tool registrations and parts/preview/workbench components. | `createVibecodingSession`, `createVibecodingToolRegistrations`, `PartsViewer`, `VibecodingWorkbench` | browser | none yet · **AVAILABLE, unused: keep (owner 10-07)** |

## integration · `@jini-ai/agent-door`

runtime-adapter · [README](packages/agent-door/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/agent-door` | Mount authenticated MCP chat and approvals over existing host or renderer sessions. | `mountAgentDoor`, `mergeApprovalSources`, `createRunObserver`, `fromAssistantHost`, `fromChatTransport` | node | none yet |
| `@jini-ai/agent-door/phone` | Drive iOS simulators and Android devices through the development door. | `PhoneBackend`, `createPhoneBackend`, `createPhoneSession` | node | Jenzi |
| `@jini-ai/agent-door/browser` | Observe mounted chat panes, send guarded prompts and register pending cards. | `observeChatPanes`, `serveDoorChat`, `createApprovalRegistry` | browser | none yet |
| `@jini-ai/agent-door/contracts` | Describe tool calls and replies across the renderer channel. | Channel message types | universal | none yet |

## integration · `@jini-ai/integrations`

vendor-integration-gateway · [README](packages/integrations/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/integrations/media-providers` | Generate images/video/audio through vendor dispatch and durable task storage. | `createMediaDispatchEngine`, `createMediaProviderRegistry`, `createSqliteMediaTaskStore` | node | Tovu, OM |
| `@jini-ai/integrations/media-providers/catalog` | Browser-safe provider/model capability catalog with no vendor dispatch. | `findProvider`, `findMediaModel`, `modelsForSurface` | universal | Tovu, DIFM, Jenzi; Jini: agent-runtime |
| `@jini-ai/integrations/credentialed-http` | Bind credentials to permitted origins and send audited/redacted guarded requests. | `makeCredentialedRequest`, `buildAuthorizationHeader`, `resolveRequestTarget` | node | Tovu |
| `@jini-ai/integrations/webhooks` | Manage subscriptions, signed deliveries, independent retries, claim leases, the cancellable delivery loop and envelope storage ports. | `createSubscription`, `enqueueDelivery`, `processDueDeliveries`, `startWebhookDeliveryWorker`, `signPayload` | node | Tovu |

## integration · `@jini-ai/mcp`

protocol-adapter · [README](packages/mcp/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/mcp/react/external-mcp/ExternalMcpAdmissionsBanner` | Injected external MCP admissions/form behavior. | `ExternalMcpAdmissionsBannerProps`, `ExternalMcpAdmissionsBanner` | browser | none yet |
| `@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks` | Injected external MCP admissions/form behavior. | `resolveExternalMcpCardHandles`, `useSavedAllowedToolNamesById`, `useExternalMcpDriftCopy`, `buildAllowWritePatch`, `ExternalMcpAddFormController`, `useExternalMcpAddForm` | browser | Tovu, Jenzi |
| `@jini-ai/mcp` | Serve MCP tools/resources; bind run-scoped browser discovery and delegated execution; config/token storage and external-agent install planning. | `createMcpToolServer`, `RUN_TOOLS`, `bindBrowserBridgeTools`, `readMcpConfig`, `planAgentInstall` | node | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: agent-door |
| `@jini-ai/mcp/tools/ask-choice` | Ask human choices with schema, select/question builders and bound answer tickets. | `createAskChoiceTool`, `createAskChoiceAnswerTicketStore` | universal | Tovu, DIFM, Jenzi |
| `@jini-ai/mcp/federation` | Admit federated servers; sessions, trust, fingerprints, reload and call orchestration. | `connectMcpHttpSession`, `buildFederatedMcpRegistrations` | node | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/mcp/federation/approvals` | Human confirmation, remembered approvals and safe destructive-call rules. | `buildFederatedCallConfirmSpec`, `createFederatedCallConfirmer` | node | Tovu, Jenzi |
| `@jini-ai/mcp/federation/stdio` | Launch stdio sessions with child environment, CWD and trusted toolchain resolution. | `resolveStdioChildCwd`, `keepStderrTail`, `createStderrTail` | node | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/mcp/federation/testing` | In-memory approvals/sessions and scripted transports; some production hosts use memory repos. | `InMemoryMcpSession`, `InMemoryExternalMcpToolApprovalRepo`, `createInMemoryConversationToolApprovalStore` | universal | Tovu |
| `@jini-ai/mcp/bin` | Serve one run or connect stdio to a running agent door. | `serve`, `jini-mcp door --app <id>` | node | Jenzi |

## integration · `@jini-ai/oauth`

protocol-client · [README](packages/oauth/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/oauth` | OAuth discovery/registration, code+PKCE/device grants, refresh and token/cache orchestration. | `createPkcePair`, `beginAuthorizationCode`, `refreshAccessToken`, `discoverAuthorizationServer` | node | Tovu, OM, DIFM; Jini: agent-runtime |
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
| `@jini-ai/agent-plugins` | Validate portable Agent Plugins manifests and expose standard path/schema constants. | `isMcpManifest`, `isPluginManifest`, `validatePluginManifest` | universal | Jenzi |
| `@jini-ai/agent-plugins/ui-ux-design/*` | Bundled installable plugin JSON/Markdown/static skill assets; no callable exports. | `plugin.json`, `mcp.json`, `skills/*/SKILL.md` | universal | none yet |
| `@jini-ai/agent-plugins/lifecycle` | Install/activate/uninstall plugins with locks, bundles, digests, trust and MCP provisioning ports; plugin-contributed providers for core's provider registry. | `createAgentPluginLifecycle`, `createAgentPluginActivations`, `createAgentPluginLayout`, `defineProviderContribution`, `contributeProviders` | node | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/node-adapters/agent-plugins` | Native filesystem/process/file-lock/atomic-writer effects for plugin lifecycle (moved out of agent-plugins lifecycle, R11a). | `createNodeAgentPluginEffects` | node | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/node-adapters/revisions` | Host-clock revision runtime with native UUIDs and exact UTF-8 SHA-256 digests; ID and hashing effects can be injected. | `createNodeRevisionRuntime`, `RevisionRuntime` | node | Tovu |
| `@jini-ai/node-adapters/fs` | Node file-lock and atomic-writer ports over `@jini-ai/platform` functions. | `createFileLockPort`, `createAtomicWriterPort` | node | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/node-adapters/process` | Node process-control and spawn ports. | `createProcessControlPort`, `createSpawnPort`, `nodeSpawnPort`, `nodeCommandShell` | node | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/agent-plugins/lifecycle/yauzl` | ZIP archive reader over a host-supplied optional yauzl module. | `createYauzlAgentPluginArchiveReader` | node | Tovu, OM, DIFM |
| `@jini-ai/agent-plugins/manifest` | Strict plugin/MCP manifest parsing and namespace metadata readers. | `parseAgentPluginManifest`, `parseAgentPluginMcpConfig`, `readAgentPluginExtension` | universal | Tovu |
| `@jini-ai/agent-plugins/persistent-state` | Locked plugin-owned memory/data paths and Layout B migration; state survives uninstall by default. | `pluginStatePaths`, `createPluginMemory`, `migratePluginLayout` | node | Tovu, Jenzi |

## tooling · `@jini-ai/provider-plugins`

plugin-packaging · [README](packages/provider-plugins/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | Read one failing conversation by incident, run, or trace ID, including resumed segments. | `readTraceTimeline` | node | none yet |

## tooling · `@jini-ai/diagnostics`

diagnostics · [README](packages/diagnostics/README.md) · [On-demand UI performance recipe](packages/diagnostics/docs/ui-performance-check.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/diagnostics` | Redact local text and paths; summarize process memory and detect growth. | `redactText`, `maskLocalPaths`, `aggregateProcessMemory`, `createMemoryGrowthDetector` | node | Tovu |
| `@jini-ai/diagnostics/redaction/secrets-only` | Apply secret-only telemetry policy over core's canonical secret shapes. | `redactSecretShapes`, `SECRET_PATTERNS` | universal | Tovu, DIFM, Jenzi; Jini: chat |
| `@jini-ai/diagnostics/observability` | Resolve runtime telemetry configuration and track requests/spans through ports. | `resolveObservabilityConfig`, `combineObservabilityPorts`, `createHookObservabilityPort`, `instrumentStorageKernel` | universal | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/diagnostics/observability/node` | AsyncLocalStorage span scope for Node request tracing. | `createAsyncLocalSpanScope` | node | Tovu, OM, Jenzi |
| `@jini-ai/diagnostics/web-evidence` | Capture bounded page structure, network/storage/cookie evidence with trusted host URLs. | `collectPageStructure`, `collectPageEvidence`, `normalizeSitePath` | universal | Tovu |
| `@jini-ai/diagnostics/web-evidence/playwright` | Adapt injected Playwright browser operations to web evidence capture. | `openPlaywrightSiteEvidenceBrowser` | node | Tovu |
| `@jini-ai/diagnostics/domain-dns` | Bounded public DNS/TLS/domain diagnostics over explicit resolver/network ports. | `readPublicDomain`, `readPublicDnsName`, `createDomainDnsChecks` | node | Tovu |
| `@jini-ai/diagnostics/local-text` | Redact credentials and mask the literal home directory in local child, native and gate output. | `redactLocalText` | node | Tovu |
| `@jini-ai/diagnostics/console-tee` | Redact then capture console output and child-process streams without ever breaking the original output. | `installConsoleTee`, `createRedactedOutputSink` | node | Tovu |

## tooling · `@jini-ai/plugins`

plugin-packaging · [README](packages/plugins/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/plugins/glue` | Validate host attachment vocabulary and gate/dispatch contributed capabilities; host loader is not implemented. | `validateGlueManifest`, `resolveCallSiteDispatch`, `buildGlueCapabilityGate` | universal | none yet |
| `@jini-ai/plugins/host/node/archive-reader` | Bind bounded in-memory ZIP policy and special-entry refusals to an injected streaming reader. | `createPluginArchiveReader`, `PluginArchiveReadPort`, `CreatePluginArchiveReaderRequired` | node | Tovu |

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
