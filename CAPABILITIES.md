# Jini capabilities — reuse before writing

Checked 2026-12-17 against the working tree; `pnpm guard` fails when a public export is missing here or a name here no longer exists. Find the owning entry point here, then read its linked package docs and contracts before adding behavior. This is an index; [package metadata and runtime rules](packages/README.md) and package READMEs/source maps remain the detailed references.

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

**Coverage:** 46 public packages (45 top-level plus nested `packages/cms/forms`), 3111 declared export entries, every one with a row: curated tables first, then the [Full export index](#full-export-index). 650 entries have no direct importer in the scope below. Wildcard exports count as one entry. Private test-only packages are left out (see the note before [Optional host bindings](#optional-host-bindings)).

**Used by:** direct static/dynamic imports and re-exports, checked 2026-12-17 with `rg` in the app repos Tovu, Open-Marketing (OM), DoItForMe (DIFM), Jenzi and Sanaa Studio (Sanaa), and in other Jini packages (`Jini: …`), including type-only contract users. node_modules, dist, ADS-memory, tests, fixtures, e2e, generated output and same-package imports are excluded. `none yet` describes that entry point in this scope; its implementation may still be used internally or through a broader barrel. `pnpm guard` checks names, not this column: refresh it when you touch a row.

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
| Admin modules and required ports | `@jini-ai/core/contracts/admin-module`, `@jini-ai/admin/core/module` | `defineAdminModule`, `adminPort`; then `createAdmin` |
| Posts list screen and controller | `@jini-ai/admin/posts/Posts`, `@jini-ai/admin/posts/hooks/use-posts.hooks` | `bindPosts`, `bindPostsHooks`; browser entries with host-injected ports, hooks, copy, paths, sorting, and component kit |
| Admin shell and navigation | `@jini-ai/admin/react/shell` | `AdminShell` |
| Outbox contracts / delivery worker | `@jini-ai/core/contracts/events`, `@jini-ai/infra/events/outbox` | `OutboxPort`; worker: `processOutbox`, `startOutboxDrainer` |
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
| SQL kernels / migrations / store copy | `@jini-ai/db/kernel` | `buildKernel` (contract `StorageKernel` in `@jini-ai/core/contracts/storage`); use db/migrate and db/kernel/store-copy |
| Owner-scoped chat persistence | `@jini-ai/chat/store` | ChatStore; use store/sqlite, store/pglite or store/postgres |
| Run lifecycle / tool authorization gate | `@jini-ai/daemon` | `createRunLifecycle`, `createToolExecutor` |
| Selected Library files, notes and draft citations in one chat | `@jini-ai/daemon/conversation-references` | `createConversationReferences`, `buildConversationReferenceTools`; injected host selection verification, source reader and revocable grant storage |
| Boards / asset grids / tree browsers | `@jini-ai/ui` | ResourceBoard, AssetGrid, AssetTreeBrowser; retained families below |
| Versions / revisions / iframe reuse | `@jini-ai/ui` | VersionManagerModal, RevisionDiffCard, IframeKeepAliveProvider; retained families below |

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

## Full export index

Every other public entry point, generated from each package's `exports` map and its entry source. The curated tables above explain the main entries; this index makes sure nothing exported is invisible. Key exports are the first few runtime exports (factories first); read the entry source for the rest. Used by follows the definition at the top of this file. After adding an export, `node --import tsx scripts/check-capabilities.ts --suggest` prints its row; `pnpm guard` fails until it is here or in a curated table.

### `@jini-ai/admin` (767 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/admin/agent-plugins/models` | `AgentPluginSummary`, `AgentPluginListRow`, `AgentPluginActivationInput` | universal | Tovu, Jenzi |
| `@jini-ai/admin/browser/server-reconnect` | `createServerReconnect`, `shouldRetryAfterReconnect`, `probeReadyz` | browser | Tovu |
| `@jini-ai/admin/browser/settings-events` | `subscribeToSettingsChanges` | browser | Tovu |
| `@jini-ai/admin/comments/adapters/http` | `createHttpCommentsApi`, `createHttpCommentsSession`, `CommentsTransportPort` | universal | Tovu |
| `@jini-ai/admin/comments/adapters/memory` | `createMemoryCommentsApi` | universal | none yet |
| `@jini-ai/admin/comments/conformance` | `runCommentsApiConformance` | universal | none yet |
| `@jini-ai/admin/comments/react/comments-i18n/comments-hooks-i18n` | `COMMENTS_HOOKS_I18N` | universal | none yet |
| `@jini-ai/admin/comments/react/comments-i18n/comments-queue-i18n` | `COMMENTS_QUEUE_I18N` | universal | none yet |
| `@jini-ai/admin/comments/react/comments-i18n/comments-row-menu-i18n` | `COMMENTS_ROW_MENU_I18N` | universal | none yet |
| `@jini-ai/admin/comments/react/comments-i18n/comments-settings-i18n` | `COMMENTS_SETTINGS_I18N` | universal | none yet |
| `@jini-ai/admin/comments/react/comments-i18n/create-comments-dictionary` | `createCommentsDictionary` | universal | Tovu |
| `@jini-ai/admin/comments/react` | `useComments`, `useWiredComments`, `useCommentQueue` | browser | Tovu |
| `@jini-ai/admin/comments` | `createCommentsController`, `createCommentQueueController`, `createCommentSettingsController` | universal | Tovu |
| `@jini-ai/admin/core/bind-dictionary-names` | `bindDictionaryNames` | universal | none yet |
| `@jini-ai/admin/core/i18n-common` | `ADMIN_COMMON_I18N` | universal | Tovu |
| `@jini-ai/admin/deployment/Deployment.hooks` | `navigateDeploymentTab`, `NavigateToRoute` | browser | Tovu |
| `@jini-ai/admin/deployment/api/deployment-api.types` | `AdminDeploymentEnvVarStatus`, `AdminDeploymentOverview`, `AdminDockerfileSource` | universal | Tovu |
| `@jini-ai/admin/deployment/api/deployment-api` | `createDeploymentApi`, `DeploymentApiDeps` | universal | Tovu |
| `@jini-ai/admin/deployment/deployment-i18n` | `createDeploymentTranslator`, `dockerfileLineCountLabel`, `deploymentOverviewLoadErrorMessage` | browser | Tovu |
| `@jini-ai/admin/deployment/host/hooks/deployment-overview-port.hooks` | `DeploymentOverviewPort` | universal | Tovu |
| `@jini-ai/admin/deployment/host/hooks/dockerfile-source-port.hooks` | `DockerfileSourcePort` | universal | Tovu |
| `@jini-ai/admin/deployment/host/hooks/publish-credentials-port.hooks` | `PublishCredentialSaveResult`, `PublishCredentialsPort` | universal | Tovu |
| `@jini-ai/admin/forms/adapters/http` | `createHttpFormsApi`, `createHttpFormsTrash`, `FormsTransportPort` | universal | Tovu |
| `@jini-ai/admin/forms/adapters/memory` | `createMemoryFormsApi` | universal | none yet |
| `@jini-ai/admin/forms/conformance` | `runFormsApiConformance`, `FormsConformanceResult` | universal | none yet |
| `@jini-ai/admin/forms/react` | `useFormsPorts`, `useFormsList`, `useFormEditor` | browser | Tovu |
| `@jini-ai/admin/forms` | `buildFieldAttributesPatch`, `createFormsListController`, `createFormEditorController` | universal | Tovu |
| `@jini-ai/admin/pages/PageEditorPreview` | `PagePreview`, `PreviewEmbeds` | browser | none yet |
| `@jini-ai/admin/pages/PageEditor` | `bindPageEditor`, `PageEditor`, `PageEditorProps` | browser | none yet |
| `@jini-ai/admin/pages/Pages.hooks` | `createPagesTabSelect` | browser | none yet |
| `@jini-ai/admin/pages/Pages` | `pagesListNotice`, `Pages`, `PagesThemeTabController` | browser | Tovu |
| `@jini-ai/admin/pages/ThemePageDetailsModal.hooks` | `useThemePageDetailsModal`, `ThemePageDetailsModalController` | browser | Tovu |
| `@jini-ai/admin/pages/api/pages-api.types` | `AdminPagePluginEmbed` | universal | Tovu |
| `@jini-ai/admin/pages/api/pages-api` | `createPagesApi`, `PagesApiDeps` | universal | Tovu |
| `@jini-ai/admin/pages/hooks/pages-port.hooks` | `PageListRow`, `PageListPatch`, `PagesPort` | universal | Tovu |
| `@jini-ai/admin/pages/hooks/pages-tab-url.hooks` | `resolvePagesTabFromUrl`, `writePagesTabToUrl`, `PagesTabId` | browser | none yet |
| `@jini-ai/admin/pages/hooks/theme-canvas-port.hooks` | `ThemeTokens`, `ThemeCanvasPort` | universal | Tovu |
| `@jini-ai/admin/pages/hooks/theme-canvas-wrapper` | `deriveContentWrapperChain` | browser | Tovu |
| `@jini-ai/admin/pages/hooks/theme-pages-fake-port` | `createFakeThemePagesPort`, `FakeThemePagesPortOptions` | universal | none yet |
| `@jini-ai/admin/pages/hooks/theme-pages-port.hooks` | `ThemePageSlugCollision`, `ThemePagesFileEntry`, `ThemePagesPort` | universal | Tovu |
| `@jini-ai/admin/pages/hooks/use-editor-html-jump.hooks` | `useEditorHtmlJump`, `measureTextareaCaretTop`, `RequestEditHtml` | browser | Tovu |
| `@jini-ai/admin/pages/hooks/use-interactive-flush.hooks` | `useInteractiveEditorFlush`, `INTERACTIVE_FLUSH_TIMEOUT_MS`, `InteractiveFlushCollaborators` | browser | Tovu |
| `@jini-ai/admin/pages/hooks/use-page-editor.hooks` | `usePageEditor`, `bindPageEditorHooks`, `PageEditorDependencies` | browser | none yet |
| `@jini-ai/admin/pages/hooks/use-pages.hooks` | `usePageRowMenuHandleMap`, `usePages`, `PagesController` | browser | Tovu |
| `@jini-ai/admin/pages/hooks/use-theme-pages.hooks` | `useThemePages`, `ThemePageRow`, `ThemePagesController` | browser | Tovu |
| `@jini-ai/admin/pages/lib/embed-placeholder` | `createEmbedPlaceholderDescriber`, `isProtectedEmbedElement`, `CanvasEmbedPlaceholderDescriptor` | browser | none yet |
| `@jini-ai/admin/pages/lib/page-preview-youtube` | `pagePreviewYoutubeIds` | universal | none yet |
| `@jini-ai/admin/pages/lib/prettify-html` | `prettifyHtml` | universal | none yet |
| `@jini-ai/admin/pages/page-editor-i18n` | `createPageEditorTranslator`, `PAGE_EDITOR_DICT`, `SCRIPT_BLOCK_DICT` | universal | Tovu |
| `@jini-ai/admin/pages/page-editor-rules` | `buildPageSavePlan`, `buildPageAutosaveDraft`, `pickerValueToChoice` | universal | Tovu |
| `@jini-ai/admin/pages/page-route-rules` | `createPageRouteRules`, `PageAdminHandle`, `ThemePageRowMenuHandlers` | universal | Tovu |
| `@jini-ai/admin/pages/pages-i18n` | `t`, `PAGES_DICT` | universal | Tovu |
| `@jini-ai/admin/pages/pages-list-rules` | `buildPageRowMenuHandleMap`, `pageRowMenuItems`, `PageRowMenuHandlers` | universal | none yet |
| `@jini-ai/admin/playground/adapters/http` | `playgroundHttpSupport` | universal | none yet |
| `@jini-ai/admin/playground/adapters/memory` | `createMemoryPlaygroundTargets` | universal | DIFM |
| `@jini-ai/admin/playground/conformance` | `runPlaygroundApiConformance` | universal | none yet |
| `@jini-ai/admin/playground/react` | `usePlaygroundPorts`, `playground` | browser | DIFM |
| `@jini-ai/admin/playground` | `createPlaygroundController`, `playgroundModule`, `canMountPlayground` | universal | none yet |
| `@jini-ai/admin/posts/PostAuthorFields` | `PostAuthorFields` | browser | none yet |
| `@jini-ai/admin/posts/PostPublishingFields` | `PostPublishAtField`, `PostPublishAtFieldProps` | browser | none yet |
| `@jini-ai/admin/posts/PostSettingsDialog` | `PostSettingsDialog`, `PostSettingsDialogProps` | browser | Tovu |
| `@jini-ai/admin/posts/PostUrlDialog` | `PostUrlDialog`, `PostUrlDialogView` | browser | Tovu |
| `@jini-ai/admin/posts/Posts.hooks` | `createPostsTranslator` | universal | none yet |
| `@jini-ai/admin/posts/Posts` | `bindPosts`, `postsListNotice`, `Posts` | browser | Tovu |
| `@jini-ai/admin/posts/api/posts-api.types` | `AdminPostCreateInput`, `AdminPost` | universal | Tovu |
| `@jini-ai/admin/posts/api/posts-api` | `createPostsApi`, `createPostsDraftRecoveryRead`, `PostsApiDeps` | universal | Tovu |
| `@jini-ai/admin/posts/editor/PostDeleteConfirmDialog` | `PostDeleteConfirmDialog` | browser | Tovu |
| `@jini-ai/admin/posts/editor/notices/PostAutosaveRecoveryBanner` | `serializePostDraftRestore`, `PostAutosaveRecoveryBanner`, `POST_DRAFT_RESTORE_HANDLE` | browser | Tovu |
| `@jini-ai/admin/posts/editor/notices/PostAutosaveStaleBanner` | `PostAutosaveStaleBanner` | browser | Tovu |
| `@jini-ai/admin/posts/editor/notices/PostVersionConflictBanner` | `PostVersionConflictBanner` | browser | Tovu |
| `@jini-ai/admin/posts/editor/template/PostEditorTemplateModalGate` | `PostEditorTemplateModalGate`, `PostEditorTemplateSourceModalProps`, `PostEditorTemplateModalGateProps` | browser | Tovu |
| `@jini-ai/admin/posts/editor/template/PostEditorTemplatePicker` | `PostEditorTemplatePicker` | browser | Tovu |
| `@jini-ai/admin/posts/editor/toolbar/ToolbarCharacterCount` | `ToolbarCharacterCount` | browser | Tovu |
| `@jini-ai/admin/posts/editor/toolbar/ToolbarOverflowMenu` | `ToolbarOverflowMenu` | browser | Tovu |
| `@jini-ai/admin/posts/hooks/posts-list-port.hooks` | `PostsListPort` | universal | Tovu |
| `@jini-ai/admin/posts/hooks/use-post-editor-ui.hooks` | `usePostEditorUi`, `usePostSettingsDialog`, `useToolbarOverflow` | browser | Tovu |
| `@jini-ai/admin/posts/hooks/use-posts.hooks` | `usePostRowMenuHandleMap`, `usePosts`, `bindPostsHooks` | browser | Tovu |
| `@jini-ai/admin/posts/post-editor-route-key` | `createPostEditorRouteKeyStore`, `PostEditorRouteKeyStore` | universal | Tovu |
| `@jini-ai/admin/posts/post-url-dialog.css` | asset | browser | Tovu |
| `@jini-ai/admin/posts/posts-i18n/create-posts-dictionary` | `createPostsDictionary` | universal | Tovu |
| `@jini-ai/admin/posts/posts-i18n/posts-editor-header-i18n` | `POSTS_EDITOR_HEADER_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-errors-i18n` | `POSTS_ERRORS_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-list-i18n` | `POSTS_LIST_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-list-sort-i18n` | `POSTS_LIST_SORT_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-save-feedback-i18n` | `POSTS_SAVE_FEEDBACK_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-settings-dialog-i18n` | `POSTS_SETTINGS_DIALOG_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-slug-collision-i18n` | `POSTS_SLUG_COLLISION_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-template-preview-i18n` | `POSTS_TEMPLATE_PREVIEW_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-toolbar-blocks-i18n` | `POSTS_TOOLBAR_BLOCKS_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-toolbar-marks-i18n` | `POSTS_TOOLBAR_MARKS_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-toolbar-style-i18n` | `POSTS_TOOLBAR_STYLE_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-trash-dialog-i18n` | `POSTS_TRASH_DIALOG_I18N` | universal | none yet |
| `@jini-ai/admin/posts/posts-i18n/posts-url-dialog-i18n` | `POSTS_URL_DIALOG_I18N` | universal | none yet |
| `@jini-ai/admin/posts/view-tabs` | `VIEW_TABS`, `VIEWS`, `PostEditorView` | universal | Tovu |
| `@jini-ai/admin/publish-content/screen/hooks/publish-availability.store` | `readPublishToLiveAvailability`, `createPublishToLiveAvailabilityStore`, `PublishToLiveAvailabilityStore` | browser | Tovu |
| `@jini-ai/admin/publish-content/screen/hooks/publish-request.store` | `createPublishRequestStore`, `OpenPublishRequest`, `PublishRequestStore` | browser | Tovu |
| `@jini-ai/admin/publish-content/screen/hooks/use-publish-section-button.hooks` | `usePublishSectionButton`, `PublishSectionButtonSection`, `PublishSectionButtonHost` | browser | Tovu |
| `@jini-ai/admin/publish-content/screen/publish-scope` | `publishScopeTitleKey`, `publishScopeDescriptionKey`, `PublishScopeSlice` | universal | Tovu |
| `@jini-ai/admin/react/kit` | `useAdminKit`, `useAgentHandle`, `useFocusTrap` | browser | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/admin/react/settings/SettingsPageLayout` | `SettingsAboutPanel`, `SettingsPageLayout`, `SettingsPageLayoutProps` | browser | none yet |
| `@jini-ai/admin/react/shell/Placeholder` | `findNavGroupLabel`, `ComingSoonNotice`, `Placeholder` | browser | Tovu |
| `@jini-ai/admin/react/sidebar-customization` | `createSidebarCustomization`, `SidebarAgentOptions`, `SidebarCustomizationKit` | browser | Jenzi |
| `@jini-ai/admin/react/testing-kit` | `fixtureQuery`, `fakeAdminKit` | browser | none yet |
| `@jini-ai/admin/recovery/api/recovery-api` | `createRecoveryApi`, `RecoveryApiDeps` | universal | Tovu |
| `@jini-ai/admin/recovery/hooks/recovery-port.hooks` | `RecoveryPort` | universal | Tovu |
| `@jini-ai/admin/recovery/hooks/restore-flow-port.hooks` | `RestoreFlowPort` | universal | Tovu |
| `@jini-ai/admin/recovery/hooks/use-recovery-navigation.hooks` | `useRecoveryNavigation`, `RecoveryNavigationPort` | browser | Tovu |
| `@jini-ai/admin/recovery/hooks/use-recovery.hooks` | `useRecovery`, `RecoveryController`, `RecoveryHost` | browser | Tovu |
| `@jini-ai/admin/recovery/hooks/use-restore-flow.hooks` | `useRestoreFlow`, `RestoreFlowHost`, `RestoreFlowArgs` | browser | Tovu |
| `@jini-ai/admin/recovery/recovery-i18n` | `t`, `sinceDiscardMessage`, `discardCountLine` | browser | Tovu |
| `@jini-ai/admin/recovery/rules` | `parseDeepLinkEnvelope`, `categoryLabel`, `costClassLabel` | browser | Tovu |
| `@jini-ai/admin/redirects/adapters/http` | `createHttpRedirectsApi`, `RedirectsTransportPort` | universal | Tovu |
| `@jini-ai/admin/redirects/adapters/memory` | `createMemoryRedirectsApi` | universal | none yet |
| `@jini-ai/admin/redirects/conformance` | `runRedirectsApiConformance` | universal | none yet |
| `@jini-ai/admin/redirects/react` | `useRedirectsPorts`, `useRedirects`, `useHitCountCell` | browser | Tovu |
| `@jini-ai/admin/redirects` | `buildCreateRedirectPayload`, `parseImportPayload`, `createRedirectsController` | universal | Tovu |
| `@jini-ai/admin/roles/PolicyRow` | `PolicyRow`, `PolicyRowController`, `PolicyPermissionController` | browser | none yet |
| `@jini-ai/admin/roles/Roles.hooks` | `resolveRolesTabId`, `resolveRolesTabs`, `RolesIcon` | browser | none yet |
| `@jini-ai/admin/roles/RolesSection` | `RolesSection`, `RoleCreateFormController`, `RoleRowController` | browser | none yet |
| `@jini-ai/admin/roles/Roles` | `Roles`, `RolesProps` | browser | Tovu |
| `@jini-ai/admin/roles/hooks/use-roles.hooks` | `useRoles`, `PendingPermissionRemove`, `RolesController` | browser | Tovu |
| `@jini-ai/admin/roles/i18n/roles-sentence-parts` | `rolesDescriptionParts`, `roleDeleteBodyParts`, `policyDeleteBodyParts` | universal | none yet |
| `@jini-ai/admin/roles/roles-i18n` | `t` | universal | none yet |
| `@jini-ai/admin/roles/rules` | `describeApiError`, `roleMenuItems`, `policyMenuItems` | universal | Tovu |
| `@jini-ai/admin/screens/analytics/analytics-i18n` | `t` | universal | Tovu |
| `@jini-ai/admin/screens/analytics/api/analytics-api.types` | `AdminAnalyticsHit` | universal | none yet |
| `@jini-ai/admin/screens/analytics/api/analytics-api` | `createAnalyticsApi`, `AnalyticsApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/analytics/hooks/analytics-dependencies.hooks` | `createFakeAnalyticsPort`, `FakeAnalyticsPortOptions` | universal | none yet |
| `@jini-ai/admin/screens/analytics/hooks/analytics-port.hooks` | `AnalyticsPort` | universal | Tovu |
| `@jini-ai/admin/screens/analytics/hooks/use-analytics.hooks` | `useAnalytics`, `AnalyticsController` | browser | Tovu |
| `@jini-ai/admin/screens/analytics` | `Analytics`, `AnalyticsProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/AdminAssistantSwitch` | `AdminAssistantSwitch`, `AdminAssistantSwitchProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/AdminPermanentDeletes` | `AdminPermanentDeletes`, `AdminPermanentDeletesCopy`, `AdminPermanentDeletesProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/AdminSubagents` | `AdminSubagents`, `AdminSubagentsProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/AssistantDaemonRestart` | `assistantDaemonStatusMessage`, `assistantRestartResultMessage`, `AssistantDaemonRestart` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/AssistantToggleRow` | `AssistantToggleRow`, `AssistantToggleRowProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/OwnerGrantStatus` | `OwnerGrantStatus`, `OwnerGrantStatusProps` | browser | none yet |
| `@jini-ai/admin/screens/assistant-settings/VisitorAssistantPanel` | `createVisitorMoreInfo`, `VisitorAssistantPanel`, `VisitorAssistantPanelProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/VisitorAssistantTabs` | `VisitorAssistantTabs`, `VisitorAssistantTabsProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/VisitorToolsPanel` | `visitorToolDefaultLimitsText`, `VisitorToolsPanel`, `VisitorToolSegmentedProps` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/admin-subagents.types` | `AdminSubagentsSettings`, `AdminSubagentsController`, `UseAdminSubagentsHook` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-admin-assistant-switch.hooks` | `useAdminAssistantSwitch`, `AdminAssistantSwitchController` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-admin-permanent-deletes.hooks` | `useAdminPermanentDeletes`, `PermanentDeleteTool`, `PermanentDeletesSettings` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-ai-assistant-locale-sync.hooks` | `useAiAssistantLocaleSync`, `AiAssistantLocaleSyncHookProps`, `AiAssistantLocaleSyncDependencies` | browser | none yet |
| `@jini-ai/admin/screens/assistant-settings/use-ai-assistant.hooks` | `useAiAssistant`, `AiAssistantPort`, `AiAssistantDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-assistant-owner-grant.hooks` | `useAssistantOwnerGrantSettings`, `useAssistantOwnerGrant`, `SiteGrantPort` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-visitor-assistant-panel.hooks` | `useVisitorAssistantPanel`, `visitorAssistantStatus`, `VISITOR_STATUS_COPY` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-visitor-assistant-tabs.hooks` | `useVisitorAssistantTabs` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-visitor-credential-form.hooks` | `useVisitorCredentialForm` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/use-visitor-tools.hooks` | `parseLimitsDraft`, `useVisitorTools`, `useVisitorToolLimitsDraft` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/visitor-credential-form-actions` | `runVisitorKeyTest`, `runVisitorTestConnection`, `saveVisitorKey` | browser | none yet |
| `@jini-ai/admin/screens/assistant-settings/visitor-credential-form-port` | `ApiProtocol`, `ProviderPreset`, `ByokProviderCredentials` | browser | Tovu |
| `@jini-ai/admin/screens/assistant-settings/visitor-credential-form.rules` | `hasStoredCredential`, `isPresetSuppliedEndpoint`, `configuredPresetIds` | browser | none yet |
| `@jini-ai/admin/screens/auth/Login.hooks` | `createLoginTranslator` | browser | none yet |
| `@jini-ai/admin/screens/auth/Login` | `Login`, `LoginProps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/auth/OwnerRecoverySignIn.hooks` | `useOwnerRecoverySignIn` | browser | Tovu |
| `@jini-ai/admin/screens/auth/OwnerRecoverySignIn` | `OwnerRecoverySignIn`, `OwnerRecoverySignInProps` | browser | Tovu |
| `@jini-ai/admin/screens/auth/api/auth-api` | `createAuthApi`, `AuthApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/auth/auth-host-slots` | `AuthSecretInputProps`, `AuthErrorNoticeProps`, `AuthPasskeySignInProps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/auth/hooks/login-port.hooks` | `LoginPort` | browser | Tovu |
| `@jini-ai/admin/screens/auth/hooks/use-login.hooks` | `useLogin`, `LoginHookProps`, `LoginDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/authentication/Authentication` | `Authentication`, `AuthenticationProps` | browser | Tovu |
| `@jini-ai/admin/screens/authentication/authentication-host-slots` | `AuthenticationSecretInputProps`, `AuthenticationSettingsTab`, `AuthenticationSettingsShellProps` | browser | Tovu |
| `@jini-ai/admin/screens/authentication/authentication.css` | asset | browser | Tovu |
| `@jini-ai/admin/screens/authentication/model/provider-schemas` | `AuthenticationProviderId`, `AuthenticationCredentialFieldSchema`, `AuthenticationProviderSchema` | browser | Tovu |
| `@jini-ai/admin/screens/collections/CollectionEntries` | `CollectionEntries`, `CollectionEntriesProps` | browser | Tovu |
| `@jini-ai/admin/screens/collections/Collections` | `Collections`, `CollectionsProps` | browser | Tovu |
| `@jini-ai/admin/screens/collections/EditFieldsDialog` | `EditFieldsDialog`, `EditFieldsDialogProps` | browser | none yet |
| `@jini-ai/admin/screens/collections/LifecycleConfirmDialog` | `LifecycleConfirmDialog`, `LifecycleConfirmDialogProps` | browser | none yet |
| `@jini-ai/admin/screens/collections/NewContentTypeDialog` | `NewContentTypeDialog`, `NewContentTypeDialogProps` | browser | none yet |
| `@jini-ai/admin/screens/collections/api/collections-api.types` | `CONTENT_TYPE_FIELD_KINDS`, `ContentTypeFieldKind`, `ContentTypeFieldDef` | universal | Tovu |
| `@jini-ai/admin/screens/collections/api/collections-api` | `createCollectionsApi`, `CollectionsRequestFn`, `CollectionsApi` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/collections/collections-host-kit` | `CollectionsApiErrorLike`, `CollectionsHostKit` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/collections/collections-i18n/collections-audit-embed-i18n` | `COLLECTIONS_AUDIT_I18N`, `COLLECTIONS_EMBED_I18N` | universal | none yet |
| `@jini-ai/admin/screens/collections/collections-i18n/collections-dialogs-i18n` | `COLLECTIONS_DIALOGS_I18N` | universal | none yet |
| `@jini-ai/admin/screens/collections/collections-i18n/collections-entries-i18n` | `COLLECTIONS_ENTRIES_I18N` | universal | none yet |
| `@jini-ai/admin/screens/collections/collections-i18n/collections-hooks-i18n` | `COLLECTIONS_HOOKS_I18N` | universal | none yet |
| `@jini-ai/admin/screens/collections/collections-i18n/collections-lifecycle-i18n` | `lifecycleFailureMessage`, `entryLifecycleFailureMessage` | universal | none yet |
| `@jini-ai/admin/screens/collections/collections-i18n/collections-list-i18n` | `COLLECTIONS_LIST_I18N` | universal | none yet |
| `@jini-ai/admin/screens/collections/collections-i18n/create-collections-dictionary` | `createCollectionsDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/collections/hooks/collection-entries-dependencies.hooks` | `createCollectionEntriesPort`, `createFakeCollectionEntriesPort`, `FakeCollectionEntriesPortOptions` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/collections/hooks/collection-entry-editor-dependencies.hooks` | `createCollectionEntryEditorPort`, `createFakeCollectionEntryEditorPort`, `FakeCollectionEntryEditorPortOptions` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/collections/hooks/collections-dependencies.hooks` | `createCollectionsPort`, `createFakeCollectionsPort`, `FakeCollectionsPortOptions` | universal | Tovu |
| `@jini-ai/admin/screens/collections/hooks/edit-fields-dialog-dependencies.hooks` | `createEditFieldsDialogPort`, `createFakeEditFieldsDialogPort`, `FakeEditFieldsDialogPortOptions` | universal | Tovu |
| `@jini-ai/admin/screens/collections/hooks/edit-fields-dialog-port.hooks` | `EditFieldsDialogPort` | universal | none yet |
| `@jini-ai/admin/screens/collections/hooks/new-content-type-dialog-dependencies.hooks` | `createNewContentTypeDialogPort`, `createFakeNewContentTypeDialogPort`, `FakeNewContentTypeDialogPortOptions` | universal | Tovu |
| `@jini-ai/admin/screens/collections/hooks/new-content-type-dialog-port.hooks` | `NewContentTypeDialogPort` | universal | none yet |
| `@jini-ai/admin/screens/collections/hooks/use-collection-entries.hooks` | `useCollectionEntries`, `CollectionEntriesController`, `CollectionEntriesDependencies` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/collections/hooks/use-collection-entry-editor.hooks` | `useCollectionEntryEditor`, `CollectionEntryBodyEditor`, `CollectionEntryEditorProps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/collections/hooks/use-collections.hooks` | `useCollections`, `CollectionsController`, `CollectionsDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/collections/hooks/use-edit-fields-dialog.hooks` | `useEditFieldsDialog`, `EditFieldsDialogController` | browser | Tovu |
| `@jini-ai/admin/screens/collections/hooks/use-json-field-control.hooks` | `useJsonFieldControl`, `JsonFieldControlState` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/collections/hooks/use-lifecycle-confirm-dialog.hooks` | `useLifecycleConfirmDialog`, `LifecycleConfirmDialogController`, `LifecycleConfirmDialogDependencies` | universal | Tovu |
| `@jini-ai/admin/screens/collections/hooks/use-new-content-type-dialog.hooks` | `useNewContentTypeDialog`, `NewContentTypeDialogController`, `NewContentTypeDialogDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/collections/rules` | `validateKey`, `validateFieldName`, `createDraftRowIdCounter` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/comments/api/comments-api.types` | `CommentStatus`, `AdminComment`, `AdminCommentsQueuePage` | universal | none yet |
| `@jini-ai/admin/screens/comments/api/comments-api` | `createCommentsApi`, `CommentsRequestFn`, `CreateCommentsApiArgs` | universal | none yet |
| `@jini-ai/admin/screens/comments` | `Comments`, `CommentsModulePanelHook`, `CommentsPanelProps` | browser | Tovu |
| `@jini-ai/admin/screens/consent/ConsentOverviewTab` | `ConsentOverviewTab`, `ConsentOverviewTabProps` | browser | none yet |
| `@jini-ai/admin/screens/consent/CookieConsent` | `CookieConsent`, `ConsentScreenFieldsProps`, `ConsentScreenUi` | browser | Tovu |
| `@jini-ai/admin/screens/consent/consent-autosave` | `createConsentAutosave`, `ConsentAutosaveEvents`, `ConsentTimers` | universal | none yet |
| `@jini-ai/admin/screens/consent/consent-dictionary` | `translate`, `CONSENT_DICT` | universal | none yet |
| `@jini-ai/admin/screens/consent/consent-i18n` | `consentTranslation`, `ConsentTranslation` | universal | Tovu |
| `@jini-ai/admin/screens/consent/consent-settings.css` | asset | browser | Tovu |
| `@jini-ai/admin/screens/consent/rules` | `resolveConsentTabId`, `consentProblemTab`, `pausedByCategory` | universal | Tovu |
| `@jini-ai/admin/screens/consent/settings.hooks` | `createConsentRevisionsPort`, `ConsentRevision`, `ConsentEditorLimits` | universal | Tovu |
| `@jini-ai/admin/screens/consent/use-consent-page.hooks` | `useConsentPage`, `useConsentPreview`, `useConsentPreviewScale` | browser | Tovu |
| `@jini-ai/admin/screens/content-analysis/ContentAnalysisCard` | `ContentAnalysisCard` | browser | Tovu |
| `@jini-ai/admin/screens/content-analysis/content-analysis-i18n` | `t`, `CONTENT_ANALYSIS_KEYS`, `CONTENT_ANALYSIS_ROWS` | universal | none yet |
| `@jini-ai/admin/screens/content-analysis/hooks/content-analysis-dependencies.hooks` | `createFakeContentAnalysisPort`, `FakeContentAnalysisPortOptions` | universal | none yet |
| `@jini-ai/admin/screens/content-analysis/hooks/content-analysis-port.hooks` | `PluginPreviewResponse`, `ContentAnalysisPort` | universal | Tovu |
| `@jini-ai/admin/screens/content-analysis/hooks/use-content-analysis.hooks` | `useContentAnalysis`, `ContentAnalysisTarget`, `ContentAnalysisDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/content-analysis/rules` | `parseContentAnalysisReport`, `buildContentAnalysisView`, `storedAnalysis` | universal | none yet |
| `@jini-ai/admin/screens/dashboard/Dashboard` | `Dashboard`, `PersistedDisclosure`, `DashboardLinks` | browser | Tovu |
| `@jini-ai/admin/screens/dashboard/dashboard-i18n` | `createDashboardTranslator`, `t`, `DASHBOARD_DICT` | universal | Tovu |
| `@jini-ai/admin/screens/dashboard/dashboard-view.types` | `DashboardActivityRow`, `DashboardSiteKeyState` | universal | none yet |
| `@jini-ai/admin/screens/dashboard/dashboard.css` | asset | browser | Tovu |
| `@jini-ai/admin/screens/dashboard/hooks/dashboard-port.hooks` | `DashboardPort` | universal | Tovu |
| `@jini-ai/admin/screens/dashboard/hooks/fake-dashboard-port` | `createFakeDashboardPort`, `FakeDashboardPortOptions` | universal | none yet |
| `@jini-ai/admin/screens/dashboard/hooks/use-dashboard.hooks` | `useDashboard`, `StatState`, `DashboardController` | browser | Tovu |
| `@jini-ai/admin/screens/dashboard/rules` | `mergeRecent`, `activityRowHref`, `activeThemeName` | universal | Tovu |
| `@jini-ai/admin/screens/database/Database.hooks` | `navigateDatabaseTab` | browser | none yet |
| `@jini-ai/admin/screens/database/Database` | `Database`, `DatabaseHostParts`, `TimelineSectionProps` | browser | Tovu |
| `@jini-ai/admin/screens/database/api/database-api` | `createDatabaseApi`, `DatabaseApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/database/database-i18n` | `t`, `planReadyMessage` | browser | none yet |
| `@jini-ai/admin/screens/database/hooks/migrate-forward-section-port.hooks` | `MigrateForwardSectionPort` | universal | Tovu |
| `@jini-ai/admin/screens/database/hooks/schema-state-section-port.hooks` | `SchemaStateSectionPort` | universal | Tovu |
| `@jini-ai/admin/screens/database/hooks/timeline-section-port.hooks` | `TimelineSectionPort` | universal | Tovu |
| `@jini-ai/admin/screens/database/hooks/use-migrate-forward-section.hooks` | `useMigrateForwardSection`, `CeremonyStep`, `MigrateForwardSectionController` | browser | Tovu |
| `@jini-ai/admin/screens/database/hooks/use-schema-state-section.hooks` | `useSchemaStateSection`, `SchemaStateSectionController`, `SchemaStateSectionHost` | browser | Tovu |
| `@jini-ai/admin/screens/database/hooks/use-timeline-section.hooks` | `useTimelineSection`, `navigateToRecoveryWithDeepLink`, `TimelineSectionController` | browser | Tovu |
| `@jini-ai/admin/screens/database/rules` | `resolveSchemaStateWarning`, `viewInRecoveryAccessibleName`, `KEYS` | browser | none yet |
| `@jini-ai/admin/screens/email/Email.hooks` | `createEmailTabLabel`, `createEmailNavigate` | universal | Tovu |
| `@jini-ai/admin/screens/email/EmailActivityTab` | `EmailActivityTab` | browser | Tovu |
| `@jini-ai/admin/screens/email/EmailOverviewTab` | `testResultLine`, `EmailOverviewTab` | browser | Tovu |
| `@jini-ai/admin/screens/email/EmailParts` | `when`, `Chip`, `Section` | browser | Tovu |
| `@jini-ai/admin/screens/email/EmailProviderTab.hooks` | `createEmailProviderLabel`, `createEmailProviderSelect` | browser | Tovu |
| `@jini-ai/admin/screens/email/EmailSegments` | `Segments` | browser | none yet |
| `@jini-ai/admin/screens/email/EmailSenderTab` | `EmailSenderTab`, `EmailStatusFacts` | browser | Tovu |
| `@jini-ai/admin/screens/email/EmailTemplateEditor.hooks` | `createEmailPageTranslator`, `EmailPageEditorTranslate` | universal | none yet |
| `@jini-ai/admin/screens/email/EmailTemplateEditor` | `editorStatus`, `EmailTemplateEditor` | browser | none yet |
| `@jini-ai/admin/screens/email/EmailTemplatesTab` | `EmailTemplatesTab` | browser | Tovu |
| `@jini-ai/admin/screens/email/api/mail-status-api.types` | `ProviderDomainVerification`, `AdminMailStatus` | universal | Tovu |
| `@jini-ai/admin/screens/email/api/mail-status-api` | `createMailStatusApi`, `MailStatusApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/email/email-api.types` | `MailSuppressionEntry`, `MailLane`, `MailProviderField` | universal | Tovu |
| `@jini-ai/admin/screens/email/email-api` | `createEmailApi`, `EmailApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/email/email-i18n` | `t`, `EMAIL_DICT` | universal | Tovu |
| `@jini-ai/admin/screens/email/email.css` | asset | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/email-load.hooks` | `useLoad`, `errorMessage`, `isForbidden` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email-activity.hooks` | `useCaptureClearFlow`, `useEmailActivity`, `STALE_CAPTURE_MESSAGE` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email-overview.hooks` | `useEmailOverview`, `EmailOverviewController` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email-provider.hooks` | `useProviderChoices`, `useEmailProvider`, `isFullyActive` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email-sender.hooks` | `readSenderRows`, `useEmailSender`, `isValidSenderEmail` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email-template-editor.hooks` | `useEmailTemplateEditor`, `templateFieldNames`, `saveFailureText` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email-template-view.hooks` | `useEmailTemplateView`, `EmailTemplateTab`, `EmailTemplateViewState` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email-templates.hooks` | `useEmailTemplates`, `templateEditorPath`, `EmailTemplatesController` | browser | Tovu |
| `@jini-ai/admin/screens/email/hooks/use-email.hooks` | `useEmail`, `emailSummary`, `EmailStatusView` | browser | Tovu |
| `@jini-ai/admin/screens/forms/api/forms-api.types` | `AdminFormField`, `AdminFormNotify`, `AdminFormDefinition` | universal | Tovu |
| `@jini-ai/admin/screens/forms/api/forms-api` | `createFormsApi` | universal | Tovu |
| `@jini-ai/admin/screens/forms/create-forms-dictionary` | `createFormsDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/forms/forms-attributes-explainer-i18n` | `FORMS_ATTRIBUTES_EXPLAINER_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/forms-editor-chrome-i18n` | `FORMS_EDITOR_CHROME_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/forms-editor-i18n` | `FORMS_EDITOR_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/forms-field-editor-i18n` | `FORMS_FIELD_EDITOR_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/forms-field-settings-i18n` | `FIELD_SETTINGS_KEYS`, `FIELD_SETTINGS_TRANSLATIONS`, `FORMS_FIELD_SETTINGS_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/forms-leave-guard-i18n` | `FORMS_LEAVE_GUARD_KEYS`, `FORMS_LEAVE_GUARD_TRANSLATIONS`, `FORMS_LEAVE_GUARD_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/forms-list-i18n` | `FORMS_LIST_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/forms-submissions-i18n` | `FORMS_SUBMISSIONS_I18N` | universal | none yet |
| `@jini-ai/admin/screens/forms/index-aligned-translations` | `indexAlignedTranslations` | universal | none yet |
| `@jini-ai/admin/screens/forms` | `FormsList`, `FormEditor`, `FormsModulePanelHook` | browser | Tovu |
| `@jini-ai/admin/screens/fs-files/folder-drop-port` | `getFolderDropPort`, `FolderDropMode`, `FolderDropPort` | browser | Tovu, OM, Jenzi |
| `@jini-ai/admin/screens/fs-files/folder-drop.rules` | `reasonForCustomRootFailure`, `dropHasFolder`, `confirmationNotice` | browser | Tovu |
| `@jini-ai/admin/screens/fs-files/use-folder-drop.hooks` | `useFolderDrop`, `UseFolderDrop`, `UseFolderDropInput` | browser | Tovu |
| `@jini-ai/admin/screens/fs-files/use-native-folder-picker.hooks` | `useNativeFolderPicker`, `UseNativeFolderPickerDeps`, `UseNativeFolderPicker` | browser | none yet |
| `@jini-ai/admin/screens/import-export/GitBackupCard` | `GitBackupCard`, `SOURCE_CONTROL_HREF` | browser | none yet |
| `@jini-ai/admin/screens/import-export/ImportExport` | `ImportExport`, `ImportExportSiteExportTab`, `ImportExportSiteImportTab` | browser | Tovu |
| `@jini-ai/admin/screens/import-export/api/import-export-api` | `createImportExportApi`, `ImportExportApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/import-export/git-backup-rules` | `backupConnectionLabels`, `gitBackupFormReady`, `gitBackupPlanInput` | universal | none yet |
| `@jini-ai/admin/screens/import-export/hooks/git-backup-port.hooks` | `createFakeGitBackupPort`, `GitBackupPlanInput`, `GitBackupRefusal` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/import-export/hooks/use-git-backup.hooks` | `useGitBackup`, `GitBackupController`, `GitBackupHost` | browser | Tovu |
| `@jini-ai/admin/screens/import-export/hooks/use-import-export.hooks` | `useImportExportTranslate`, `useSitesSectionAvailable`, `ImportExportTranslateHost` | browser | Tovu |
| `@jini-ai/admin/screens/import-export/import-export-i18n` | `t`, `IMPORT_EXPORT_DICT` | universal | none yet |
| `@jini-ai/admin/screens/import-export/import-export-links` | `IMPORT_EXPORT_LINKS`, `ImportExportLink` | universal | none yet |
| `@jini-ai/admin/screens/integrations/IntegrationsRedirect` | `IntegrationsRedirect` | universal | Tovu |
| `@jini-ai/admin/screens/integrations/agent-plugin-ports` | `AgentPluginInstallResult`, `AgentPluginInstallPort`, `AgentPluginsPort` | universal | Tovu |
| `@jini-ai/admin/screens/integrations/api/integrations-api` | `createIntegrationsApi`, `IntegrationsRequestFn` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/integrations/hooks/use-integrations-redirect.hooks` | `useIntegrationsRedirect` | browser | Tovu |
| `@jini-ai/admin/screens/integrations/integrations-i18n` | `createIntegrationsDictionary`, `deleteWebhookBody`, `actionsForWebhookLabel` | universal | Tovu |
| `@jini-ai/admin/screens/library/Library.hooks` | `resolveLibraryTabId`, `resolveLibraryTabs`, `createRenameKeyDown` | browser | none yet |
| `@jini-ai/admin/screens/library/Library` | `documentMenuItems`, `markdownFrameDocument`, `Library` | browser | Tovu |
| `@jini-ai/admin/screens/library/hooks/library-api-port.hooks` | `createApiLibraryPort`, `LibraryApiClient`, `LibraryFetch` | browser | Tovu |
| `@jini-ai/admin/screens/library/hooks/library-port.hooks` | `LibraryPort` | universal | Tovu |
| `@jini-ai/admin/screens/library/hooks/use-library.hooks` | `useLibrary`, `LibraryUploadRow`, `LibraryPreviewState` | browser | Tovu |
| `@jini-ai/admin/screens/library/library-i18n/create-library-dictionary` | `createLibraryDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/library/library-i18n/library-i18n-data` | `LIBRARY_I18N` | universal | none yet |
| `@jini-ai/admin/screens/library/rules` | `libraryExtension`, `libraryFileProblem`, `formatLibraryBytes` | universal | Tovu |
| `@jini-ai/admin/screens/media/Media` | `Media`, `MediaProps` | browser | Tovu |
| `@jini-ai/admin/screens/media/api/media-api` | `createMediaApi`, `AdminMediaProviderMap`, `MediaRequestFn` | universal | Tovu |
| `@jini-ai/admin/screens/media/grid-size` | `parseMediaGridSize`, `MEDIA_GRID_SIZES`, `MediaGridSize` | universal | none yet |
| `@jini-ai/admin/screens/media/hooks/fake-media-port` | `createFakeMediaPort`, `FakeMediaPortOptions` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/media-port.hooks` | `MediaPort` | universal | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-edit-media-modal.hooks` | `useEditMediaModal` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-edit-media-panel.hooks` | `useEditMediaPanel`, `bindEditMediaPanel`, `withDescriptionPatch` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-media-card-details.hooks` | `useMediaCardDetails` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-media-card-metadata.hooks` | `useMediaCardMetadata` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-media-grid-size.hooks` | `useMediaGridSize` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-media-item-link.hooks` | `useMediaItemLink`, `mediaItemPath` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-media-preview.hooks` | `useMediaPreview`, `PreviewStage`, `MediaPreviewController` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-media-tabs.hooks` | `resolveActiveTab`, `useMediaTabs`, `mediaItemPath` | browser | Tovu |
| `@jini-ai/admin/screens/media/hooks/use-media.hooks` | `useMedia`, `bindMedia`, `MediaDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/media/media-i18n/create-media-dictionary` | `createMediaDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/media/media-i18n/media-addons-i18n` | `MEDIA_ADDONS_I18N`, `MEDIA_AUDIT_STRINGS`, `MEDIA_IMPORT_STRINGS` | universal | none yet |
| `@jini-ai/admin/screens/media/media-i18n/media-dialogs-i18n` | `MEDIA_DIALOGS_BASE_I18N` | universal | none yet |
| `@jini-ai/admin/screens/media/media-i18n/media-edit-panel-i18n` | `MEDIA_EDIT_PANEL_I18N` | universal | none yet |
| `@jini-ai/admin/screens/media/media-i18n/media-hooks-i18n` | `MEDIA_HOOKS_I18N` | universal | none yet |
| `@jini-ai/admin/screens/media/media-i18n/media-html-attributes-i18n` | `MEDIA_HTML_ATTRIBUTES_I18N` | universal | none yet |
| `@jini-ai/admin/screens/media/media-i18n/media-library-i18n` | `MEDIA_LIBRARY_I18N` | universal | none yet |
| `@jini-ai/admin/screens/media/media-i18n/media-toolbar-i18n` | `MEDIA_TOOLBAR_BASE_I18N` | universal | none yet |
| `@jini-ai/admin/screens/media/media-providers-port` | `createMediaProvidersPort`, `createMediaProviderCatalogPort`, `MediaProviderCatalogPort` | universal | Tovu |
| `@jini-ai/admin/screens/media/media-tabs.hooks` | `resolveMediaTabs`, `resolveMediaTabChange` | browser | none yet |
| `@jini-ai/admin/screens/media/pinned-media-providers` | `PINNED_MEDIA_PROVIDER_IDS` | universal | Tovu |
| `@jini-ai/admin/screens/media/rules` | `readFileAsBase64`, `resolveLightboxItem`, `parseOptionalPixelSize` | universal | Tovu, OM |
| `@jini-ai/admin/screens/menus/MenuEditor.hooks` | `useMenuItemRemove` | browser | Tovu |
| `@jini-ai/admin/screens/menus/MenuEditor` | `MenuEditor` | browser | Tovu |
| `@jini-ai/admin/screens/menus/MenuPageLinkFields.hooks` | `useMenuTargetEditor`, `useMenuPageLinkFields` | browser | Tovu |
| `@jini-ai/admin/screens/menus/MenuPageLinkFields` | `MenuPageLinkFields` | browser | none yet |
| `@jini-ai/admin/screens/menus/Menus` | `Menus` | browser | Tovu |
| `@jini-ai/admin/screens/menus/api/menus-api.types` | `AdminMenuTarget`, `AdminMenuItemAttrs`, `AdminMenuItem` | universal | Tovu |
| `@jini-ai/admin/screens/menus/api/menus-api` | `createMenusApi`, `MenusApi` | universal | Tovu |
| `@jini-ai/admin/screens/menus/hooks/menus-dependencies.hooks` | `createMenusPort`, `createFakeMenusPort`, `MenusTrashClient` | universal | Tovu |
| `@jini-ai/admin/screens/menus/hooks/use-menu-editor-state.hooks` | `useMenuEditorState`, `useMenuFieldActions`, `useMenuItemActions` | browser | Tovu |
| `@jini-ai/admin/screens/menus/hooks/use-menu-editor-writes.hooks` | `useMenuCopyEmbed`, `useMenuSave`, `MenuEditorClipboard` | browser | Tovu |
| `@jini-ai/admin/screens/menus/hooks/use-menu-editor.hooks` | `useMenuEditor`, `MenuEditorController` | browser | Tovu |
| `@jini-ai/admin/screens/menus/hooks/use-menus.hooks` | `useMenus`, `MenusController` | browser | Tovu |
| `@jini-ai/admin/screens/menus/hooks/use-route-guarded-menu-editor.hooks` | `useRouteGuardedMenuEditor` | browser | Tovu |
| `@jini-ai/admin/screens/menus/html-rules` | `menuHtmlEmbed`, `menuHtmlStarter`, `menuAuthoringForSave` | universal | none yet |
| `@jini-ai/admin/screens/menus/menus-host-kit` | `MenusApiErrorLike`, `MenusHostKit` | universal | Tovu |
| `@jini-ai/admin/screens/menus/menus-i18n/create-menus-dictionary` | `createMenusDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/menus/menus-i18n/menus-editor-i18n` | `MENUS_EDITOR_I18N` | universal | none yet |
| `@jini-ai/admin/screens/menus/menus-i18n/menus-item-advanced-i18n` | `MENUS_ITEM_ADVANCED_I18N` | universal | none yet |
| `@jini-ai/admin/screens/menus/menus-i18n/menus-item-fields-i18n` | `MENUS_ITEM_FIELDS_I18N` | universal | none yet |
| `@jini-ai/admin/screens/menus/menus-i18n/menus-list-i18n` | `MENUS_LIST_I18N` | universal | none yet |
| `@jini-ai/admin/screens/menus/menus-i18n/menus-page-link-i18n` | `MENUS_PAGE_LINK_I18N` | universal | none yet |
| `@jini-ai/admin/screens/menus/page-link-rules` | `menuTargetEditorKind`, `hasPageLinks`, `pageTargetForChoice` | universal | none yet |
| `@jini-ai/admin/screens/observability/Observability` | `Observability`, `ObservabilityProps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/api/observability-api.types` | `AdminObservabilityStatus`, `AdminTelemetryTestResult` | universal | none yet |
| `@jini-ai/admin/screens/observability/api/observability-api` | `createObservabilityApi`, `ObservabilityApi` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/hooks/observability-status-dependencies.hooks` | `createObservabilityStatusPort`, `createFakeObservabilityStatusPort` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/hooks/recent-server-errors-dependencies.hooks` | `createRecentServerErrorsPort`, `createFakeRecentServerErrorsPort` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/hooks/use-observability-status.hooks` | `useObservabilityStatus`, `ObservabilityErrorDescriber`, `ObservabilityStatusController` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/hooks/use-observability-tab.hooks` | `useObservabilityTab`, `ObservabilityTabArgs` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/hooks/use-queries-tab.hooks` | `useQueriesTab`, `QueriesIdentityPort`, `QueriesTabController` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/hooks/use-recent-error-item.hooks` | `useRecentErrorItem`, `RecentErrorItemArgs` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/hooks/use-recent-server-errors.hooks` | `useRecentServerErrors`, `RECENT_ERRORS_LIMIT`, `RecentServerErrorRow` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/observability-i18n` | `t` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/observability-visuals` | `QueriesIcon`, `PulseIcon`, `GaugeIcon` | browser | none yet |
| `@jini-ai/admin/screens/observability/observability.css` | asset | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/queries-panel` | `QueriesPanel`, `QueryCachePanel` | browser | none yet |
| `@jini-ai/admin/screens/observability/recent-errors-panel` | `RecentErrorsPanel`, `RecentErrorItemDependencies`, `RecentErrorItemController` | browser | none yet |
| `@jini-ai/admin/screens/observability/recent-errors-rules` | `summarizeErrorMessage`, `shortenSourcePath`, `segmentErrorPaths` | universal | none yet |
| `@jini-ai/admin/screens/observability/recent-errors.css` | asset | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/observability/tool-gaps-panel` | `ToolGapsPanel`, `ToolGapsRead` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AddAgentPluginPanel` | `AddAgentPluginPanel` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AddPluginPanel` | `AddPluginPanel` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AgentPluginDisableConfirmDialog` | `AgentPluginDisableConfirmDialog` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AgentPluginLinkedLock` | `linkedPluginHref`, `AgentPluginLinkedLock`, `LINKED_PLUGIN_TIP` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AgentPluginManageButton` | `AgentPluginManageButton` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AgentPluginMaturity` | `AgentPluginMaturity`, `SOON_PLUGIN_TIP` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AgentPluginMemoryPanel` | `AgentPluginMemoryPanel` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/AgentPluginRow` | `AgentPluginRow`, `AgentPluginRowStateControl` | browser | Jenzi |
| `@jini-ai/admin/screens/plugins/AgentPluginSurfaceFrame` | `AgentPluginSurfaceFrame` | browser | Jenzi |
| `@jini-ai/admin/screens/plugins/AgentPluginUpdateControl` | `AgentPluginUpdateControl`, `AgentPluginUpdateSlot` | browser | none yet |
| `@jini-ai/admin/screens/plugins/AgentPlugins.hooks` | `useAgentPluginConfirmation` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/AgentPlugins` | `bindAgentPlugins`, `AgentPlugins`, `AgentPluginsController` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/PackageFilesModal` | `PackageFilesModal`, `PackageFilesModalProps` | browser | Tovu, DIFM, Jenzi |
| `@jini-ai/admin/screens/plugins/PluginPackageFilesModal` | `PluginPackageFilesModal` | browser | none yet |
| `@jini-ai/admin/screens/plugins/PluginProviderSettingField.hooks` | `usePluginProviderChoice`, `CUSTOM` | browser | none yet |
| `@jini-ai/admin/screens/plugins/PluginProviderSettingField` | `ProviderSettingField` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/PluginRemoveConfirmDialog` | `PluginRemoveConfirmDialog` | browser | none yet |
| `@jini-ai/admin/screens/plugins/PluginRow` | `PluginRow` | browser | Jenzi |
| `@jini-ai/admin/screens/plugins/Plugins` | `bindPlugins`, `Plugins`, `PluginsProps` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/add-plugin-tab-soon` | `addPluginTabSoonTag`, `marketplaceTabSoonTag`, `ADD_PLUGIN_TAB_SOON` | universal | none yet |
| `@jini-ai/admin/screens/plugins/admin-surface-theme` | `readAdminTheme`, `watchAdminTheme` | browser | none yet |
| `@jini-ai/admin/screens/plugins/agent-plugins-visuals` | `InstalledIcon`, `MarketplaceIcon`, `UploadIcon` | browser | DIFM |
| `@jini-ai/admin/screens/plugins/api/plugins-api.types` | `AdminPluginProviderSettingField`, `AdminPluginProviderSettings` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/api/plugins-api` | `createPluginsApi` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/composer-capabilities` | `emptyComposerCapabilityProjection`, `projectComposerCapabilities`, `composerSlashPrefix` | universal | Tovu, OM, Jenzi |
| `@jini-ai/admin/screens/plugins/composer-skills.hooks` | `useSelectedSkills`, `useComposerDiscoveryDraft`, `useSkillOnlySend` | browser | none yet |
| `@jini-ai/admin/screens/plugins/hooks/agent-plugin-memory-port.hooks` | `PluginMemoryListing`, `AgentPluginMemoryPort` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/agent-plugin-surfaces-port.hooks` | `AgentPluginSurfaceSummary`, `HostSignInLink`, `AgentPluginSurfaceActionAnswer` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/plugin-install-port.hooks` | `PluginInstallPreview`, `PluginInstallSource`, `PluginInstallPort` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/plugins-port.hooks` | `PluginsPort` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-admin-surface-frame.hooks` | `useAdminSurfaceFrame`, `AdminSurfaceFrameController` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-details-modal.hooks` | `useAgentPluginDetailsModal`, `useAgentPluginDetailsView`, `AgentPluginDetailsModalController` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-disable-confirm.hooks` | `useAgentPluginDisableConfirm` | browser | none yet |
| `@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-install.hooks` | `useAgentPluginInstall`, `AgentPluginInstallHost`, `AgentPluginInstallController` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-memory.hooks` | `useAgentPluginMemory`, `AgentPluginMemoryController` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-surfaces.hooks` | `useAgentPluginSurfaces` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-tab.hooks` | `useAgentPluginTab` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-update.hooks` | `useAgentPluginUpdate`, `AgentPluginUpdateState` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-linked-lock-tip.hooks` | `linkedLockTip` | browser | none yet |
| `@jini-ai/admin/screens/plugins/hooks/use-plugin-install.hooks` | `usePluginInstall`, `IsInstallApiError`, `PluginInstallController` | browser | none yet |
| `@jini-ai/admin/screens/plugins/hooks/use-plugin-package-files.hooks` | `usePluginPackageFiles`, `PluginPackageFilesController` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-plugin-provider-settings.hooks` | `usePluginProviderSettings`, `PluginProviderSettingsController` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/hooks/use-plugin-remove-confirm.hooks` | `usePluginRemoveConfirm` | browser | none yet |
| `@jini-ai/admin/screens/plugins/hooks/use-plugin-row-focus.hooks` | `usePluginRowFocus` | browser | none yet |
| `@jini-ai/admin/screens/plugins/hooks/use-plugins.hooks` | `usePlugins`, `PluginsDependencies`, `PluginsController` | browser | Tovu |
| `@jini-ai/admin/screens/plugins/plugins-i18n` | `createPluginsDictionary`, `PLUGINS_DICT_TEMPLATE` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/plugins-memory-i18n` | `t`, `PLUGIN_MEMORY_DICT` | universal | Tovu |
| `@jini-ai/admin/screens/plugins/plugins-visuals` | `InstalledTabIcon`, `DownloadedTabIcon`, `MarketplaceTabIcon` | browser | DIFM |
| `@jini-ai/admin/screens/plugins/provider-settings-dialog.css` | asset | browser | none yet |
| `@jini-ai/admin/screens/plugins/resolve-composer-discovery-outcome` | `resolveComposerDiscoveryOutcome`, `ResolveComposerDiscoveryOutcomeDeps` | browser | none yet |
| `@jini-ai/admin/screens/plugins/rules-context` | `usePluginRules`, `PluginRulesProvider` | browser | Jenzi |
| `@jini-ai/admin/screens/plugins/rules` | `createPluginRules`, `PackageFilesReadFailure`, `PACKAGE_FILE_TREE_LOCALE` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/plugins/selected-skills` | `selectedSkillsFromContext`, `promptWithSelectedSkills`, `draftAfterSkillSelection` | universal | Tovu, OM |
| `@jini-ai/admin/screens/providers/AlwaysAllowPanel` | `AlwaysAllowPanel`, `AlwaysAllowPanelProps` | browser | none yet |
| `@jini-ai/admin/screens/providers/Providers.hooks` | `navigateProvidersTab` | browser | none yet |
| `@jini-ai/admin/screens/providers/Providers` | `bindProviders`, `Providers`, `ProvidersProps` | browser | Tovu |
| `@jini-ai/admin/screens/providers/always-allow-ports` | `AlwaysAllowPort` | universal | Tovu |
| `@jini-ai/admin/screens/providers/always-allow-rules` | `groupAlwaysAllow`, `formatGrantedAt`, `ALWAYS_ALLOW_LIST_KEY` | universal | none yet |
| `@jini-ai/admin/screens/providers/always-allow.css` | asset | browser | Tovu |
| `@jini-ai/admin/screens/providers/api/providers-api` | `createProvidersApi`, `ProvidersRequestFn`, `ProvidersApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/providers/hooks/use-always-allow.hooks` | `useAlwaysAllow`, `AlwaysAllowController` | browser | Tovu |
| `@jini-ai/admin/screens/providers/hooks/use-providers.hooks` | `useProviders`, `ProvidersController` | browser | none yet |
| `@jini-ai/admin/screens/providers/providers-i18n` | `createProvidersDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/redirects/redirects-i18n` | `t`, `importRulesLabel`, `importResultSummary` | browser | Tovu |
| `@jini-ai/admin/screens/redirects` | `Redirects` | browser | Tovu |
| `@jini-ai/admin/screens/routines/RoutineForm` | `RoutineForm` | browser | none yet |
| `@jini-ai/admin/screens/routines/Routines.hooks` | `useRoutinesController`, `ROUTINES_POLL_MS`, `RoutinesView` | browser | Tovu |
| `@jini-ai/admin/screens/routines/RoutinesMount` | `RoutinesMount` | browser | Tovu |
| `@jini-ai/admin/screens/routines/Routines` | `Routines`, `RoutinesT`, `RoutinesKit` | browser | Tovu |
| `@jini-ai/admin/screens/routines/project-routine-row` | `projectRoutineRow`, `RoutineViewRow` | universal | none yet |
| `@jini-ai/admin/screens/routines/routines-api` | `createRoutinesApi`, `RoutinesApiError`, `RoutineAvailabilityState` | universal | Tovu |
| `@jini-ai/admin/screens/seo/seo-i18n` | `t` | universal | Tovu |
| `@jini-ai/admin/screens/seo` | `Seo` | browser | Tovu |
| `@jini-ai/admin/screens/settings/ExternalMcpRemoveConfirmDialog` | `ExternalMcpRemoveConfirmDialog`, `ExternalMcpRemoveConfirmFrameProps`, `ExternalMcpRemoveConfirmDialogProps` | browser | none yet |
| `@jini-ai/admin/screens/settings/ExternalMcpSharedChoice.hooks` | `useExternalMcpSharedChoice`, `SharedView`, `ExternalMcpSharedChoicePort` | browser | Tovu |
| `@jini-ai/admin/screens/settings/ExternalMcpSharedChoice` | `ExternalMcpSharedChoice` | browser | none yet |
| `@jini-ai/admin/screens/settings/ExternalMcpToolPicker.hooks` | `useToolRowHandles`, `useToolPickerFilter`, `toolPickerHandle` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/ExternalMcpToolPicker` | `ExternalMcpToolPicker`, `ExternalMcpToolPickerCollaborators` | browser | Tovu |
| `@jini-ai/admin/screens/settings/ExternalMcpToolsModal.hooks` | `useExternalMcpToolsModalEscape` | browser | Tovu |
| `@jini-ai/admin/screens/settings/ExternalMcpToolsModal` | `ExternalMcpToolsModal` | browser | none yet |
| `@jini-ai/admin/screens/settings/SettingsUi.hooks` | `createSettingsUiTranslators`, `createSettingsTabChange` | browser | Tovu |
| `@jini-ai/admin/screens/settings/SettingsUi` | `bindSettingsUi`, `SettingsUi`, `SettingsUiProps` | browser | Tovu |
| `@jini-ai/admin/screens/settings/UserInterfaceSettingsPanel.hooks` | `createUserInterfaceSettingsPanelTranslator` | universal | none yet |
| `@jini-ai/admin/screens/settings/UserInterfaceSettingsPanel` | `UserInterfaceSettingsPanel`, `UserInterfaceSettingsPanelTab`, `UseUserInterfaceSettingsTab` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/external-mcp-connection-drift` | `describeAdmissionDrift` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/external-mcp-drift-copy` | `EXTERNAL_MCP_DRIFT_COPY` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/external-mcp-drift-types` | `AdmissionDriftKind`, `AdmissionDriftEntry`, `AdmissionDriftConnection` | universal | none yet |
| `@jini-ai/admin/screens/settings/external-mcp-i18n` | `t` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/external-mcp-tool-drift` | `parseSavedToolNames`, `admissionRestartHelps`, `describeDriftHeadline` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/external-mcp-tool-picker-rules` | `displayToolDescription`, `describeProbeUnreachable`, `isRecommendedByDefault` | universal | Tovu |
| `@jini-ai/admin/screens/settings/hooks/use-external-mcp-oauth-connect.hooks` | `useExternalMcpOAuthConnect`, `ExternalMcpOAuthConnectPort`, `ExternalMcpOAuthConnectState` | browser | Tovu |
| `@jini-ai/admin/screens/settings/hooks/use-external-mcp-remove-confirm.hooks` | `useExternalMcpRemoveConfirm`, `ExternalMcpRemoveConfirmCopyBuilder`, `ExternalMcpRemoveConfirmController` | browser | Tovu |
| `@jini-ai/admin/screens/settings/hooks/use-external-mcp-tool-picker.hooks` | `useExternalMcpToolPicker`, `ExternalMcpToolPickerPort`, `ExternalMcpToolPickerController` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/hooks/use-settings-active-tab-scroll.hooks` | `useSettingsActiveTabScroll` | browser | Tovu |
| `@jini-ai/admin/screens/settings/hooks/use-settings-locale-sync.hooks` | `useSettingsLocaleSync`, `SettingsLocaleSyncHookProps`, `SettingsLocaleSyncDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/settings/rules` | `resolveExternalMcpEffectiveTransport`, `resolveExternalMcpEffectiveAuthMode`, `buildExternalMcpFieldSpecs` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/settings/settings-capabilities-i18n` | `createSettingsCapabilitiesDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/settings/settings-execution-i18n` | `t`, `aiAgentPanelDictionaries` | universal | Tovu |
| `@jini-ai/admin/screens/settings/settings-i18n` | `t` | universal | Tovu |
| `@jini-ai/admin/screens/settings/settings-interface-i18n` | `t` | universal | none yet |
| `@jini-ai/admin/screens/settings/settings-memory-i18n` | `t`, `memoryPanelDictionaries` | universal | none yet |
| `@jini-ai/admin/screens/settings/user-interface-settings.css` | asset | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/sites/AllSitesTab` | `AllSitesTab`, `SitesEmptyStateCopy`, `CreatedTokens` | browser | Tovu |
| `@jini-ai/admin/screens/sites/LocalSiteConfirmDialog` | `LocalSiteConfirmDialog` | browser | Tovu |
| `@jini-ai/admin/screens/sites/SiteCardView` | `SiteCardView`, `SiteCardBindings` | browser | none yet |
| `@jini-ai/admin/screens/sites/SiteTrashTab` | `SiteTrashTab` | browser | Tovu |
| `@jini-ai/admin/screens/sites/sites-list-rules` | `resolveSitesRowHandles`, `resolveSiteSubtitle`, `resolveSitesEmpty` | universal | Tovu |
| `@jini-ai/admin/screens/sites/sites-port.hooks` | `SitesPort` | universal | Tovu |
| `@jini-ai/admin/screens/sites/sites-screen-ports` | `SitesCardTone`, `SitesListToolbarCopy`, `SitesScreenSite` | universal | Tovu |
| `@jini-ai/admin/screens/sites/use-local-sites.hooks` | `useLocalSites`, `LocalSitesIntervalTimers`, `ConfirmableLocalSiteAction` | browser | Tovu |
| `@jini-ai/admin/screens/sites/use-site-confirm.hooks` | `useSiteConfirm`, `SiteConfirmPresentation`, `SiteConfirmController` | browser | Tovu |
| `@jini-ai/admin/screens/sites/use-sites-config.hooks` | `useSitesConfig`, `SitesConfigController` | browser | Tovu |
| `@jini-ai/admin/screens/sites/use-sites-snapshot.hooks` | `useSitesSnapshot`, `SitesListingScope` | browser | Tovu |
| `@jini-ai/admin/screens/skills/SkillInstallConfirmation` | `SkillInstallConfirmation` | browser | none yet |
| `@jini-ai/admin/screens/skills/SkillRemoveConfirmDialog` | `SkillRemoveConfirmDialog` | browser | none yet |
| `@jini-ai/admin/screens/skills/SkillRow` | `SkillRow` | browser | none yet |
| `@jini-ai/admin/screens/skills/Skills.hooks` | `useSkillsTranslator` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/skills/Skills` | `Skills` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/skills/skill-drop` | `captureSkillDrop` | browser | none yet |
| `@jini-ai/admin/screens/skills/skill-failure` | `skillFailure` | universal | Tovu, OM, Jenzi |
| `@jini-ai/admin/screens/skills/skill-upload` | `prepareSkillUpload`, `SkillUploadFailure` | universal | Tovu, OM, Jenzi |
| `@jini-ai/admin/screens/skills/skills-i18n` | `t` | universal | none yet |
| `@jini-ai/admin/screens/skills/skills-screen.types` | `SkillRowView`, `SkillFailureHost`, `SkillInstallView` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/skills/skills-visuals` | `SkillChevronIcon` | browser | none yet |
| `@jini-ai/admin/screens/skills/skills.css` | asset | browser | Tovu, OM, Jenzi |
| `@jini-ai/admin/screens/skills/use-skill-confirmation.hooks` | `useSkillConfirmation`, `useSkillInstallConfirmation` | browser | Tovu, OM, Jenzi |
| `@jini-ai/admin/screens/skills/use-skills-tabs.hooks` | `useSkillsTabs` | browser | Tovu |
| `@jini-ai/admin/screens/storage/StoragePanel` | `StoragePanel` | browser | none yet |
| `@jini-ai/admin/screens/storage/StorageScreen` | `StorageScreen`, `StorageScreenProps` | browser | none yet |
| `@jini-ai/admin/screens/storage/api/screenshot-cleanup-api` | `createScreenshotCleanupClient`, `ScreenshotCleanupPreview`, `ScreenshotCleanupResult` | universal | Tovu |
| `@jini-ai/admin/screens/storage/api/storage-api` | `createStorageClient`, `RetentionPolicyKind`, `RetentionMeasurement` | universal | Tovu |
| `@jini-ai/admin/screens/storage/hooks/use-screenshot-cleanup.hooks` | `useScreenshotCleanup`, `ScreenshotCleanupState`, `ScreenshotCleanupController` | browser | Tovu |
| `@jini-ai/admin/screens/storage/hooks/use-storage.hooks` | `useWiredStorage`, `formatBytes`, `StorageLink` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/TaxonomyRowMenu.hooks` | `useTaxonomyRowMenu` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/TaxonomyRowMenu` | `TaxonomyRowMenu` | browser | none yet |
| `@jini-ai/admin/screens/taxonomy/Taxonomy` | `Taxonomy`, `TaxonomyProps` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/TermPicker` | `TermPicker`, `TermPickerSuggestInputProps`, `TermPickerProps` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/api/taxonomy-api.types` | `AdminTaxonomy`, `AdminTerm`, `AdminTaxonomyWithTerms` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/api/taxonomy-api` | `createTaxonomyApi`, `TaxonomyApi` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/merge-term-section-dependencies.hooks` | `createMergeTermSectionPort`, `createFakeMergeTermSectionPort` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/merge-term-section-port.hooks` | `MergeTermSectionPort` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/hooks/new-taxonomy-form-dependencies.hooks` | `createNewTaxonomyFormPort`, `createFakeNewTaxonomyFormPort` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/new-taxonomy-form-port.hooks` | `NewTaxonomyFormPort` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/hooks/new-term-form-dependencies.hooks` | `createNewTermFormPort`, `createFakeNewTermFormPort`, `AdminTermCreateCall` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/new-term-form-port.hooks` | `NewTermFormPort` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/hooks/taxonomy-dependencies.hooks` | `createTaxonomyPort`, `createFakeTaxonomyPort`, `TaxonomyTrashClient` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/taxonomy-port.hooks` | `TaxonomyPort` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/hooks/term-picker-dependencies.hooks` | `createTermPickerPort`, `createFakeTermPickerPort`, `FakeTermPickerPortOptions` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/term-picker-port.hooks` | `TermPickerPort` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/hooks/use-merge-term-section.hooks` | `useMergeTermSection`, `MergeStep`, `MergeTermSectionOptions` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/use-new-taxonomy-form.hooks` | `useNewTaxonomyForm`, `NewTaxonomyFormOptions`, `NewTaxonomyFormController` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/use-new-term-form.hooks` | `useNewTermForm`, `NewTermFormOptions`, `NewTermFormController` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/use-taxonomy-html-embed.hooks` | `useTaxonomyHtmlEmbed` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/use-taxonomy.hooks` | `useTaxonomy`, `TaxonomyController`, `UseTaxonomyArgs` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/use-term-detail-panel.hooks` | `useTermDetailPanel`, `TermDetailPanelOptions`, `TermDetailPanelController` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/use-term-list-reveal.hooks` | `useTermListReveal`, `TermListReveal` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/hooks/use-term-picker.hooks` | `useTermPicker`, `TermPickerController`, `TermPickerDependencies` | browser | Tovu |
| `@jini-ai/admin/screens/taxonomy/html-rules` | `taxonomyHtmlEmbed` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/rules` | `visibleTaxonomyError`, `termDepth`, `otherMergeTargets` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/taxonomy-host-kit` | `TaxonomyApiErrorLike`, `TaxonomyErrorKit`, `TaxonomyLocalFailure` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/taxonomy-i18n/create-taxonomy-dictionary` | `createTaxonomyDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/taxonomy/taxonomy-i18n/taxonomy-detail-i18n` | `TAXONOMY_DETAIL_I18N` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/taxonomy-i18n/taxonomy-hooks-i18n` | `TAXONOMY_HOOKS_I18N` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/taxonomy-i18n/taxonomy-merge-i18n` | `TAXONOMY_MERGE_I18N` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/taxonomy-i18n/taxonomy-screen-i18n` | `TAXONOMY_SCREEN_I18N` | universal | none yet |
| `@jini-ai/admin/screens/taxonomy/taxonomy-i18n/taxonomy-term-picker-i18n` | `TAXONOMY_TERM_PICKER_I18N`, `TAXONOMY_TERM_PICKER_ADD_I18N`, `TAXONOMY_TERM_PICKER_REVEAL_I18N` | universal | none yet |
| `@jini-ai/admin/screens/trash/Trash` | `Trash`, `TrashProps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/trash/api/trash-api` | `createTrashApi`, `TrashApiDeps` | universal | Tovu |
| `@jini-ai/admin/screens/trash/hooks/trash-port.hooks` | `TrashPort` | universal | Tovu, Jenzi |
| `@jini-ai/admin/screens/trash/hooks/use-trash.hooks` | `useTrash`, `TrashController`, `TrashT` | browser | Tovu, Jenzi |
| `@jini-ai/admin/screens/trash/rules` | `coverageLine`, `retentionLine`, `entityTypeLabel` | universal | none yet |
| `@jini-ai/admin/screens/trash/trash-i18n/create-trash-dictionary` | `createTrashDictionary` | universal | Tovu |
| `@jini-ai/admin/screens/webmcp/BrowserAgentSettingsPanel` | `BrowserAgentSettingsPanel`, `BrowserAgentSettingsTranslate` | browser | Tovu |
| `@jini-ai/admin/screens/webmcp/browser-agent-settings.hooks` | `createBrowserAgentSettingsPort`, `useBrowserAgentSettings`, `BrowserAgentSettingsPort` | browser | Tovu |
| `@jini-ai/admin/screens/webmcp/webmcp-i18n` | `WEBMCP_KEYS`, `WEBMCP_DICT` | universal | Tovu |
| `@jini-ai/admin/screens/widgets/api/widgets-api.types` | `AdminWidgetType`, `AdminWidget`, `AdminWidgetWhereUsedReference` | universal | Tovu |
| `@jini-ai/admin/screens/widgets/api/widgets-api` | `createWidgetsApi`, `WidgetsRequestFn`, `CreateWidgetsApiArgs` | universal | Tovu |
| `@jini-ai/admin/screens/widgets` | `WidgetsLibrary`, `WidgetRegions`, `WidgetRegionEditor` | browser | Tovu |
| `@jini-ai/admin/screens/workspace/Workspace` | `Workspace`, `WorkspaceController`, `WorkspaceProps` | browser | Tovu |
| `@jini-ai/admin/screens/workspace/hooks/use-workspace.hooks` | `useWorkspace`, `WorkspaceTranslate`, `WorkspaceErrorDescriber` | browser | Tovu |
| `@jini-ai/admin/screens/workspace/hooks/workspace-port.hooks` | `WorkspacePort` | universal | Tovu |
| `@jini-ai/admin/screens/workspace/rules` | `isWorkspaceDirty` | browser | none yet |
| `@jini-ai/admin/security/access-token-categories` | `accessTokenCategoryLabel`, `accessTokenCategoryMatches`, `sortAccessTokenGroups` | universal | Tovu |
| `@jini-ai/admin/security/access-token-providers` | `accessTokenProviders`, `accessTokenProviderInfo`, `accessTokenProvidersWithSavedRows` | universal | Tovu |
| `@jini-ai/admin/security/access-token-rows` | `buildAccessTokenRows`, `buildCustomCredentialRows`, `accessTokenRowMatchesQuery` | universal | none yet |
| `@jini-ai/admin/security/api/security-api.types` | `AdminPublishCredentialProviderId`, `AdminPublishCredentialSummary`, `AdminPublishCredentialVerification` | universal | Tovu |
| `@jini-ai/admin/security/api/security-api` | `createSecurityApi`, `SecurityApiDeps` | universal | Tovu |
| `@jini-ai/admin/security/custom-credential-forms` | `buildCustomProviderConnectionInput`, `buildCustomCredentialUpdatePatch`, `buildAdditionalHostsInput` | universal | none yet |
| `@jini-ai/admin/security/host/AccessTokensTab.hooks` | `useRemoveConfirmDialog`, `useAddCustomCredentialDialog`, `useMergedSecretsOrder` | browser | Tovu |
| `@jini-ai/admin/security/host/AccessTokensTab` | `bindAccessTokensTab`, `AccessTokensTab`, `AccessTokensTabBindings` | browser | Tovu |
| `@jini-ai/admin/security/host/CopyKeysDialog` | `CopyKeysDialog` | browser | none yet |
| `@jini-ai/admin/security/host/Security.hooks` | `navigateSecurityTab` | browser | Tovu |
| `@jini-ai/admin/security/host/SiteKeyTab.hooks` | `useRevealedKeyCopy`, `RevealedKeyCopyState`, `RevealedKeyClipboard` | browser | Tovu |
| `@jini-ai/admin/security/host/copy-keys-dialog.css` | asset | browser | Tovu |
| `@jini-ai/admin/security/host/hooks/access-tokens-port.hooks` | `AccessTokensPort` | universal | Tovu |
| `@jini-ai/admin/security/host/hooks/other-credentials-port.hooks` | `OtherCredentialsPort` | universal | Tovu |
| `@jini-ai/admin/security/host/hooks/security-permissions-port.hooks` | `SecurityPermissionsPort` | universal | Tovu |
| `@jini-ai/admin/security/host/hooks/site-key-status.rules` | `siteKeyStatusBadgeLabel` | universal | Tovu |
| `@jini-ai/admin/security/host/hooks/use-access-tokens.hooks` | `useAccessTokens`, `bindAccessTokens`, `DraftFields` | browser | Tovu |
| `@jini-ai/admin/security/host/hooks/use-copy-keys.hooks` | `useCopyKeys`, `CopyKeysPort`, `CopyKeysArgs` | browser | Tovu |
| `@jini-ai/admin/security/host/hooks/use-other-credentials.hooks` | `useOtherCredentials`, `bindOtherCredentials`, `OtherCredentialStoreInfo` | browser | Tovu |
| `@jini-ai/admin/security/host/hooks/use-security-permissions.hooks` | `useSecurityPermissions`, `SecurityPermissionsController` | browser | Tovu |
| `@jini-ai/admin/security/react/live/Security` | `bindSecurity`, `Security`, `SecurityProps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/security/security-i18n` | `createSecurityDictionary`, `sharedKeyReplaceWarning`, `copyKeysResultText` | universal | Tovu |
| `@jini-ai/admin/seo/adapters/http` | `createHttpSeoApi`, `SeoTransportPort`, `SeoSitemapTransportPort` | universal | Tovu |
| `@jini-ai/admin/seo/adapters/memory` | `createMemorySeoApi`, `SeoEntrySeed`, `MemorySeoOptions` | universal | none yet |
| `@jini-ai/admin/seo/conformance` | `runSeoApiConformance` | universal | none yet |
| `@jini-ai/admin/seo/react` | `useSeoPorts`, `resolveSeoTabs`, `sitemapStateLabel` | browser | Tovu |
| `@jini-ai/admin/seo` | `buildMediaRef`, `buildSeoSettingsPatch`, `parseSitemapXml` | universal | Tovu |
| `@jini-ai/admin/shell/components/AdminByokKeyPanel.hooks` | `createAdminByokKeyPanelTranslator` | browser | Tovu |
| `@jini-ai/admin/shell/components/AdminFailureNotice/AdminFailureNotice` | `AdminFailureNotice`, `AdminFailureNoticeChannel`, `AdminFailureNoticeProps` | browser | Tovu |
| `@jini-ai/admin/shell/components/AdminFailureNotice/admin-failure-notice.css` | asset | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard.hooks` | `useAgentFailureSurface`, `useAgentFailureCard`, `hasAgentFailureNotice` | browser | Tovu, OM |
| `@jini-ai/admin/shell/components/AssistantDock/AgentFailureCard` | `AgentFailureCard`, `AgentFailureRedactionOptions` | browser | Tovu, OM |
| `@jini-ai/admin/shell/components/AssistantDock/AssistantDock.state.hooks` | `bindAssistantDockState`, `useAssistantDockState`, `AssistantDockState` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/AssistantDock` | `bindAssistantDock`, `AssistantDock`, `AssistantDockProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/DockChatPane` | `bindDockChatPane`, `DockChatPane` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/DockCleanupHeader` | `DockCleanupHeader`, `DockChatCleanup`, `DockChatCleanupPanel` | browser | OM |
| `@jini-ai/admin/shell/components/AssistantDock/DockHeaderTip.hooks` | `useDockHeaderTip`, `DockHeaderTipControllerHook` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/DockHeaderTip` | `DockHeaderTip` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/components/AssistantDock/DockHeader` | `DockHeader`, `DockConversationTools`, `DockHeaderProps` | browser | OM, Jenzi |
| `@jini-ai/admin/shell/components/AssistantDock/DockLeadingAccessory` | `DockLeadingAccessory`, `DockLeadingAccessoryProps` | browser | OM |
| `@jini-ai/admin/shell/components/AssistantDock/DockSettingsMenu` | `DockSettingsMenu`, `DockSettingsSegmentedProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/FolderDropConfirmation` | `FolderDropConfirmation`, `FolderDropConfirmationProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/FolderDropError` | `FolderDropError`, `FolderDropErrorProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/FolderDropNotice` | `FolderDropNotice`, `FolderDropNoticeProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/FolderDropPathHint` | `FolderDropPathHint`, `FolderDropPathHintProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/FolderPathButton` | `FolderPathButton`, `FolderPathButtonProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/MessageOverflowModal.hooks` | `useMessageOverflowModal`, `MessageOverflowModalController` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/MessageOverflowModal` | `MessageOverflowModal`, `MessageOverflowModalProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/OverflowAwareMcpUiSurfaceCard` | `OverflowAwareMcpUiSurfaceCard`, `OverflowAwareMcpUiSurfaceCardProps` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/SelectedAgentPluginTray` | `SelectedAgentPluginTray`, `SelectedAgentPluginChip`, `SelectedAgentPluginTrayProps` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/SlowRunNoticeCard.hooks` | `resolveSlowRunDetail`, `isSlowRunNoticeVisible` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/SlowRunNoticeCard` | `SlowRunNoticeCard` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/SubagentsIndicator` | `SubagentsIndicator`, `UseSubagentsIndicatorSettings` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/agent-failure-hints` | `localFailureHints`, `GEMINI_INELIGIBLE_HINT` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/agent-failure-scanners` | `stripOscSequences`, `stripCsiSequences`, `stripControlCharacters` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/agent-failure` | `redactAgentFailure`, `extractAgentFailure`, `matchAgentFailureHint` | browser | Tovu, OM |
| `@jini-ai/admin/shell/components/AssistantDock/assistant-dock-i18n` | `createChatI18nAdapter`, `t`, `ASSISTANT_DOCK_DICT` | universal | Tovu, OM |
| `@jini-ai/admin/shell/components/AssistantDock/assistant-dock-props` | `optionalChatPaneProps`, `executionChatPaneProps`, `voiceFooterAccessory` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/assistant-runtime-preferences` | `readAssistantRuntimePreferences`, `loadAssistantRuntimePreferences`, `saveAssistantRuntimePreferences` | universal | Tovu, OM, Jenzi |
| `@jini-ai/admin/shell/components/AssistantDock/chat-agent-plugin-preferences` | `readChatAgentPlugins`, `loadChatAgentPlugins`, `saveChatAgentPlugins` | universal | Tovu, Jenzi |
| `@jini-ai/admin/shell/components/AssistantDock/chat-display-preferences` | `readChatDisplayPreferences`, `toChatToolCallDisplay`, `chatDisplayCandidates` | universal | Tovu, OM, Jenzi |
| `@jini-ai/admin/shell/components/AssistantDock/dock-header-rules` | `shouldShowHeaderTip`, `isChoiceSection`, `groupOptionTooltips` | browser | OM |
| `@jini-ai/admin/shell/components/AssistantDock/dock.css` | asset | browser | OM |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/agents-inventory.hooks` | `useAgentsLoader`, `createAgentsLoader`, `readDaemonOnline` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/assistant-mcp-ui` | `buildAssistantMcpUiSandboxProxyUrl` | universal | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/assistant-transport.hooks` | `useAssistantTransport`, `useLocalCliDaemonPrewarm`, `useAssistantTransportSeam` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/chat-package-kind` | `chatPackageKind`, `partitionChatPackages` | universal | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/conversation-refresh.hooks` | `useConversationRefreshSignal` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config-refresh` | `subscribeExecutionConfigRefresh`, `subscribeStoredKeyRefresh` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/messages-change.hooks` | `useMessagesChangeHandler`, `shouldPublishOnMessagesChange`, `shouldPublishContentOnToolProgress` | browser | OM |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/open-mcp-ui-link` | `openMcpUiLink` | universal | Tovu, DIFM |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/run-context.hooks` | `resolveRunContext`, `useRunContext` | browser | OM |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/runtime-access.hooks` | `useRuntimeAccess`, `useAgentsPlaceholder`, `useRuntimeAccessSeam` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/selected-agent-plugins.hooks` | `useSelectedAgentPlugins`, `useSelectedPluginChips`, `UseSelectedAgentPlugins` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-assistant-empty-state.hooks` | `useAssistantEmptyState` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-assistant-runtime-preferences.hooks` | `useAssistantRuntimePreferences`, `AssistantRuntimePreferencesPort`, `AssistantRuntimePreferencesController` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-chat-agent-plugins.hooks` | `useChatAgentPlugins`, `ChatAgentPluginsPort`, `ChatAgentPluginsController` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-chat-display-preferences.hooks` | `useChatDisplayPreferences`, `sameChatDisplay`, `ChatDisplayPreferences` | browser | Tovu |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-composer-send-stop-guard.hooks` | `useComposerSendStopGuard`, `enabledComposerButton` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-routed-a2ui-surface-card.hooks` | `useRoutedA2uiSurfaceCard`, `surfaceIdOf`, `latestSurfaceIdIn` | browser | Tovu, OM |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-selected-agent-auth-warning.hooks` | `useSelectedAgentAuthWarning`, `AuthDetectionPort`, `RescannableRuntimeAccess` | browser | OM |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/useOverflowDetection.hooks` | `useOverflowDetection`, `UseOverflowDetectionResult` | browser | none yet |
| `@jini-ai/admin/shell/components/AssistantDock/local-cli-selection-echo` | `isSelectionNormalizationEcho` | browser | Jenzi |
| `@jini-ai/admin/shell/components/ChatFab/ChatFab.hooks` | `useFabPosition`, `FAB_EDGE_MARGIN`, `FabPositionResult` | browser | OM |
| `@jini-ai/admin/shell/components/ChatFab/ChatFab` | `ChatFab` | browser | Tovu, OM, Jenzi |
| `@jini-ai/admin/shell/components/CodeView/preview-modal-icons` | `CODE_PREVIEW_MODAL_ICONS` | browser | Tovu |
| `@jini-ai/admin/shell/components/ConfirmActionDialog` | `ConfirmActionDialog` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/components/DevicePreview/DevicePreview.hooks` | `useDevicePreviewDevice`, `usePreviewPaneWidth`, `devicePreviewScale` | browser | Tovu |
| `@jini-ai/admin/shell/components/DevicePreview/DevicePreviewFrame` | `DevicePreviewFrame` | browser | Tovu |
| `@jini-ai/admin/shell/components/DevicePreview/DevicePreviewToggle` | `DevicePreviewToggle` | browser | Tovu |
| `@jini-ai/admin/shell/components/InstallTabCard/InstallTabCard` | `InstallTabCard`, `InstallTabOption`, `InstallTabFieldRow` | browser | Tovu, DIFM, Jenzi |
| `@jini-ai/admin/shell/components/InstallTabCard/install-tab-card.css` | asset | browser | Tovu, DIFM, Jenzi |
| `@jini-ai/admin/shell/components/InstallTabCard/use-folder-upload.hooks` | `useFolderUpload`, `FOLDER_TOO_MANY`, `FolderZipRefusalReason` | browser | Tovu |
| `@jini-ai/admin/shell/components/InstallTabCard/use-zip-drop.hooks` | `useZipDrop`, `ZipDropController` | browser | DIFM |
| `@jini-ai/admin/shell/components/MailStatusBanner/MailStatusBanner` | `MailStatusBanner`, `UseMailStatusBannerHook`, `MailStatusBannerProps` | browser | none yet |
| `@jini-ai/admin/shell/components/MailStatusBanner/mail-status-banner.css` | asset | browser | none yet |
| `@jini-ai/admin/shell/components/MediaEditDialog/MediaEditDialog.hooks` | `useMediaEditDialog`, `MediaEditDialogValue`, `MediaEditDialogController` | browser | Tovu |
| `@jini-ai/admin/shell/components/MediaPickerDialog/JiniMediaPicker.hooks` | `useJiniMediaPicker`, `JiniMediaPickerRow`, `JiniMediaPickerArgs` | browser | Tovu |
| `@jini-ai/admin/shell/components/MediaPickerDialog/media-picker-port.hooks` | `MediaPickerPort` | browser | Tovu |
| `@jini-ai/admin/shell/components/PlainTextBlocks` | `PlainTextBlocks` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/components/SecretInput/SecretInput` | `secretToggleLabels`, `SecretInput`, `SecretInputProps` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/components/Select/Select.hooks` | `buildOptionId`, `resolveTabTarget`, `applyHighlightKey` | browser | none yet |
| `@jini-ai/admin/shell/components/ServerRestartingBanner/ServerRestartingBanner` | `ServerRestartingBanner`, `ServerRestartingBannerProps` | browser | Tovu |
| `@jini-ai/admin/shell/components/ServerRestartingBanner/hooks/use-server-connection-status.hooks` | `useServerConnectionBanner`, `ServerConnectionStatusPort`, `ServerConnectionBannerText` | browser | Tovu |
| `@jini-ai/admin/shell/components/ServerRestartingBanner/server-restarting-banner.css` | asset | browser | Tovu |
| `@jini-ai/admin/shell/components/SitesSidebarNav` | `SitesSidebarNav`, `UseSitesSidebarNavHook`, `SitesSidebarNavList` | browser | Tovu |
| `@jini-ai/admin/shell/components/TemplateSource/ViewTemplateButton` | `ViewTemplateButton`, `ViewTemplateButtonProps` | browser | Tovu |
| `@jini-ai/admin/shell/components/TemplateSource/template-source-port.hooks` | `TemplateSourcePort` | browser | Tovu |
| `@jini-ai/admin/shell/components/WidgetConfigFields/HtmlAttributeRows.hooks` | `useHtmlAttributeRows`, `HtmlAttributeRow`, `HtmlAttributeRowsController` | browser | Tovu |
| `@jini-ai/admin/shell/components/WidgetConfigFields/PlacementContentFields` | `PlacementContentFields`, `PlacementContentEditorProps`, `PlacementContentFieldsProps` | browser | Tovu |
| `@jini-ai/admin/shell/components/WidgetConfigFields/WidgetConfigFields.hooks` | `useSocialLinksConfig`, `useRecentEntriesConfig`, `useFetchedOptions` | browser | Tovu |
| `@jini-ai/admin/shell/components/WidgetConfigFields/media-content-rules` | `readMediaContent`, `mediaLayoutsFor`, `layoutUsesColumns` | browser | Tovu |
| `@jini-ai/admin/shell/components/WidgetConfigFields/widget-config-fields-port.hooks` | `WidgetConfigFieldsPort` | browser | Tovu |
| `@jini-ai/admin/shell/components/WidgetPickerDialog/widget-picker-port.hooks` | `WidgetPickerPort` | browser | Tovu |
| `@jini-ai/admin/shell/components/line-icon` | `LINE_ICON` | browser | Tovu |
| `@jini-ai/admin/shell/components/shared-components-i18n` | `t`, `SHARED_COMPONENTS_DICT` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks` | `createFakeAdminExecutionCredentialPort`, `UNSET_ADMIN_EXECUTION_CREDENTIAL`, `AdminExecutionCredentialPort` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/admin-locale-port.hooks` | `AdminLocalePort` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/assistant-chats-port.hooks` | `AssistantConversation`, `AssistantChatsPort` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-admin-appearance-snapshot.hooks` | `useAdminAppearanceSnapshot`, `advanceAppearancePreview`, `UseAdminAppearanceSnapshotArgs` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-admin-document-locale.hooks` | `useAdminDocumentLocale` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-admin-locale.hooks` | `useAdminLocale`, `UseAdminLocaleArgs` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-agent-screen-context.hooks` | `useAgentScreenRoute`, `useAgentScreenEntry` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-assistant-chats.hooks` | `useAssistantChats`, `sharedPort`, `LastConversationStore` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/hooks/use-cms-sidebar-label-tooltips.hooks` | `useCmsSidebarLabelTooltips` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks` | `useContentRefreshSubscription` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/hooks/use-credential-hint.hooks` | `useCredentialHint`, `useStoredCredentialHint`, `StoredCredentialView` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-desktop-view-release.hooks` | `useDesktopViewRelease` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-dock-auto-rail.hooks` | `useDockAutoRail`, `shouldAutoRail`, `MIN_PAGE_WIDTH_PX` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-drawer-active-item-centring.hooks` | `useDrawerActiveItemCentring`, `centredScrollOffset`, `centreActiveDrawerItem` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-external-entry-refresh.hooks` | `useExternalEntryRefresh`, `ExternalEntryRefreshInput`, `ExternalEntryRefreshController` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-interface-preferences.hooks` | `useInterfacePreferences`, `resolveAdminLayoutClassName`, `InterfacePreferences` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-list-table-cell-labels.hooks` | `useListTableCellLabels`, `labelListTableCells` | browser | Tovu |
| `@jini-ai/admin/shell/hooks/use-sidebar-empty-click-toggle.hooks` | `useSidebarEmptyClickToggle`, `isEmptySidebarClick`, `SIDEBAR_CONTROL_SELECTOR` | browser | Tovu, DIFM, Jenzi |
| `@jini-ai/admin/shell/hooks/use-sites-sidebar-nav.hooks` | `useSitesSidebarNav`, `UseSitesSnapshotHook`, `TranslateNavLabel` | browser | Tovu |
| `@jini-ai/admin/shell/lib/acceptance-cancellation` | `withAcceptanceCancellation` | browser | Tovu |
| `@jini-ai/admin/shell/lib/addons-routes` | `resolveAddonsRoute`, `AddonsRoutePolicy`, `AddonsRouteResolution` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/admin-boot-scope` | `useAdminBootScope`, `AdminBootScopeContext` | browser | Tovu |
| `@jini-ai/admin/shell/lib/admin-draft-identity` | `setAdminDraftIdentity`, `getAdminDraftIdentity` | browser | Tovu |
| `@jini-ai/admin/shell/lib/admin-failure-reporter` | `createAdminFailureReporter`, `isClipboardRefusal`, `AdminFailureChannelPort` | browser | Tovu |
| `@jini-ai/admin/shell/lib/admin-frontend-session` | `adminFrontendTabId`, `publishAdminPageSurface`, `subscribeToAdminPageSurfaces` | browser | Tovu |
| `@jini-ai/admin/shell/lib/admin-http/config` | `WORKSPACE_ID`, `BASE` | universal | Tovu |
| `@jini-ai/admin/shell/lib/admin-http/request` | `createAdminHttp`, `buildFetchInit`, `CreateAdminHttpPorts` | browser | Tovu |
| `@jini-ai/admin/shell/lib/admin-http/settings-api.types` | `SettingValueResponse`, `SettingResetResponse` | universal | none yet |
| `@jini-ai/admin/shell/lib/admin-http/settings-api` | `createSettingsApi`, `SettingsApiDeps` | browser | Tovu |
| `@jini-ai/admin/shell/lib/admin-http/urls` | `authenticatedAdminUrl`, `adminSitePreviewUrl` | universal | Tovu |
| `@jini-ai/admin/shell/lib/admin-nav-i18n` | `translateAdminNavGroups`, `ADMIN_NAV_DICT`, `AdminNavLabelTranslator` | browser | Tovu |
| `@jini-ai/admin/shell/lib/admin-post-list-sort` | `compareAdminPostsByTitle`, `compareAdminPostsBySlug`, `compareAdminPostsByStatus` | universal | Tovu |
| `@jini-ai/admin/shell/lib/agent-screen-context` | `createAgentScreenContextStore`, `readAgentScreenContext`, `publishAgentScreenRoute` | browser | Tovu |
| `@jini-ai/admin/shell/lib/agent-screenshot-bus` | `subscribeToScreenshotCaptured`, `publishScreenshotCaptured`, `resetScreenshotCapturedBus` | browser | Tovu |
| `@jini-ai/admin/shell/lib/agent-screenshot` | `buildScreenshotFailureResult`, `captureAdminScreenshotToolResult`, `ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID` | browser | Tovu |
| `@jini-ai/admin/shell/lib/ascii-slug` | `asciiSlug` | browser | Tovu |
| `@jini-ai/admin/shell/lib/assistant-agents-snapshot` | `createAssistantAgentsSnapshot`, `settledPlaceholderAgents`, `AgentInventoryStore` | browser | Tovu |
| `@jini-ai/admin/shell/lib/assistant-daemon-activation` | `activateAssistantDaemon`, `prepareAssistantPageBinding`, `PageBindingBridge` | browser | Tovu |
| `@jini-ai/admin/shell/lib/assistant-dock-bus` | `subscribeToAssistantDock`, `getAssistantDockOpen`, `publishAssistantDockState` | browser | Tovu, OM |
| `@jini-ai/admin/shell/lib/assistant-permanent-deletes` | `createAssistantPermanentDeletesPort`, `AssistantPermanentDeletesSettings`, `AssistantPermanentDeletesPort` | browser | Tovu |
| `@jini-ai/admin/shell/lib/assistant-prompt-bus` | `useAssistantPromptRequests`, `requestAssistantPrompt`, `resetAssistantPromptBus` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/assistant-subagents` | `createAssistantSubagentsPort`, `SUBAGENT_DANGERS`, `AssistantCliAgentPermissions` | browser | Tovu |
| `@jini-ai/admin/shell/lib/boot-token-fragment` | `takeBootToken` | browser | Tovu |
| `@jini-ai/admin/shell/lib/browser-stream` | `startBrowserStream`, `browserStreamPorts`, `StreamChannel` | browser | Tovu |
| `@jini-ai/admin/shell/lib/browser-working-directory-access` | `createBrowserWorkingDirectoryAccess`, `isDirectoryPickerSupported` | browser | none yet |
| `@jini-ai/admin/shell/lib/content-refresh-bus` | `subscribeToContentRefresh`, `publishContentRefresh`, `contentRefreshApplies` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/credential-card-guidance` | `guideToPendingCredentialCard`, `onAdminSecretRedacted` | browser | Tovu |
| `@jini-ai/admin/shell/lib/credential-submit-error` | `createCredentialSubmitErrorClassifier`, `CredentialSubmitFailure`, `ClassifyCredentialSubmitError` | browser | Tovu |
| `@jini-ai/admin/shell/lib/descriptor-i18n` | `descriptorText`, `localizePublishTargets`, `localizeSourceControlProviders` | universal | Tovu |
| `@jini-ai/admin/shell/lib/editor-failure-i18n` | `EDITOR_FAILURE_DICT` | browser | Tovu |
| `@jini-ai/admin/shell/lib/editor-template-options.rules` | `editorTemplateOptions` | browser | Tovu |
| `@jini-ai/admin/shell/lib/escape-owned-by-inner-layer` | `isEscapeOwnedByInnerLayer`, `InnerLayerQueryRoot` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/execution-settings-ledger` | `readExecutionMode`, `readByokProtocol`, `readByokProviderId` | universal | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/external-entry-refresh` | `isNewerRevision`, `decideExternalEntryRefresh`, `ExternalEntryRevision` | browser | none yet |
| `@jini-ai/admin/shell/lib/fetch-query/adapter-context` | `AdminFetchQueryAdapterContext` | browser | Tovu |
| `@jini-ai/admin/shell/lib/i18n-common` | `createCommonDictionary` | universal | Tovu |
| `@jini-ai/admin/shell/lib/import-export-routes` | `resolveImportExportRoute`, `MovedTabsRoutePolicy` | browser | Tovu |
| `@jini-ai/admin/shell/lib/live-tiptap-editor` | `isLiveEditor`, `LiveEditorCandidate` | universal | Tovu |
| `@jini-ai/admin/shell/lib/media-embed-extension.hooks` | `readMediaEmbedAttrs`, `useMediaEmbedNodeView`, `mediaPreviewKind` | browser | Tovu |
| `@jini-ai/admin/shell/lib/media-image-extension.hooks` | `createMediaImageTranslator`, `createMediaImageReplace` | universal | Tovu |
| `@jini-ai/admin/shell/lib/page-lifecycle` | `createPageLifecycle`, `PageLifecycleEvents` | browser | Tovu |
| `@jini-ai/admin/shell/lib/plain-text-blocks` | `toPlainTextBlocks`, `PlainTextBlock` | browser | none yet |
| `@jini-ai/admin/shell/lib/playground-render-target-bus` | `subscribeToPlaygroundRenderTarget`, `getPlaygroundRenderTarget`, `setPlaygroundRenderTarget` | browser | Tovu, OM |
| `@jini-ai/admin/shell/lib/queued-daemon-start` | `startQueuedDaemonRun`, `browserQueuedStartPorts`, `QueuedStartPorts` | browser | Tovu |
| `@jini-ai/admin/shell/lib/router` | `useRouteLocation`, `adminHref`, `currentRoutePath` | browser | Tovu |
| `@jini-ai/admin/shell/lib/server-failure` | `isUnexpectedServerFailure` | browser | Tovu |
| `@jini-ai/admin/shell/lib/settings-effective-reads` | `shareSettingsEffectiveRead`, `dropInFlightSettingsReads`, `SettingResolvedValue` | browser | none yet |
| `@jini-ai/admin/shell/lib/settings-refresh-bus` | `subscribeToSettingsRefresh`, `publishSettingsRefresh`, `resetSettingsRefreshBus` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/shell-failure-log` | `bindShellFailureLogger`, `reportShellFailure`, `ShellFailureLogger` | browser | Tovu |
| `@jini-ai/admin/shell/lib/slug-redirect-path` | `slugRedirectPath` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/status-labels` | `serverLabel`, `recipientLabel`, `pluginMetadataLabel` | browser | Tovu |
| `@jini-ai/admin/shell/lib/stored-credential-endpoint` | `createProbeErrorDescribers`, `storedKeyIsForOtherEndpoint`, `hasUsableKey` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/stream-activity` | `createStreamActivity`, `adminStreamActivity`, `subscriptionEnded` | browser | Tovu |
| `@jini-ai/admin/shell/lib/tab-event-source` | `openTabEventSource` | browser | Tovu |
| `@jini-ai/admin/shell/lib/translation-entry` | `translationEntry` | browser | Tovu |
| `@jini-ai/admin/shell/lib/unchanged-save-warning` | `unchangedSaveHandlers` | browser | Tovu |
| `@jini-ai/admin/shell/lib/unique-id` | `uniqueId` | browser | Tovu |
| `@jini-ai/admin/shell/lib/version-conflict` | `createVersionConflict`, `VERSION_CONFLICT_MESSAGE`, `RequestErrorGuard` | browser | Tovu, Jenzi |
| `@jini-ai/admin/shell/lib/viewer-time-zone` | `VIEWER_TIME_ZONE` | browser | Tovu |
| `@jini-ai/admin/shell/lib/visitor-tools` | `createVisitorToolsPort`, `VISITOR_TOOLS_CONFLICT_CODE`, `VISITOR_TOOLS_NAMESPACE` | browser | Tovu |
| `@jini-ai/admin/shell/lib/widget-embed-placement-content` | `supportsPlacementContent`, `initialPlacementDraft`, `placementContentAttr` | browser | Tovu |
| `@jini-ai/admin/sites/transfer/use-export-password.hooks` | `useExportPassword`, `ExportPasswordPort`, `ExportPasswordLabels` | browser | Tovu |
| `@jini-ai/admin/source-control/adapters/http` | `createHttpSourceControlApi` | universal | none yet |
| `@jini-ai/admin/source-control/adapters/memory` | `createMemorySourceControlApi` | universal | none yet |
| `@jini-ai/admin/source-control/api/source-control-api.types` | `AdminSourceControlProviderId`, `AdminSourceControlCredentialForm`, `AdminSourceControlProviderDescriptor` | universal | Tovu |
| `@jini-ai/admin/source-control/api/source-control-api` | `createSourceControlApi`, `SourceControlApiDeps` | universal | Tovu |
| `@jini-ai/admin/source-control/conformance` | `runSourceControlApiConformance` | universal | none yet |
| `@jini-ai/admin/source-control/host/SourceControl.hooks` | `navigateSourceControlTab`, `NavigateToRoute` | browser | Tovu |
| `@jini-ai/admin/source-control/host/hooks/source-control-credentials-port.hooks` | `SourceControlCredentialsPort` | universal | Tovu |
| `@jini-ai/admin/source-control/react` | `useSourceControlPorts`, `sourceControl`, `SourceControlControllerContext` | browser | none yet |
| `@jini-ai/admin/source-control/source-control-i18n` | `createSourceControlTranslator`, `sourceControlCredentialsLoadErrorMessage`, `sourceControlCredentialSaveErrorMessage` | universal | Tovu |
| `@jini-ai/admin/source-control` | `createSourceControlController`, `buildSourceControlConnection`, `sourceControlModule` | universal | none yet |
| `@jini-ai/admin/themes/default/admin.css` | asset | browser | Jenzi |
| `@jini-ai/admin/themes/default/chat.css` | asset | browser | OM |
| `@jini-ai/admin/themes/default/manifest.json` | asset | universal | none yet |
| `@jini-ai/admin/users/users-i18n` | `t` | universal | Tovu |
| `@jini-ai/admin/widgets/adapters/http` | `createHttpWidgetsApi`, `WidgetsTransportPort` | universal | Tovu |
| `@jini-ai/admin/widgets/adapters/memory` | `createMemoryWidgetsApi`, `MemoryWidgetsSeed` | universal | none yet |
| `@jini-ai/admin/widgets/conformance` | `runWidgetsApiConformance` | universal | none yet |
| `@jini-ai/admin/widgets/react/widgets-i18n/create-widgets-dictionary` | `createWidgetsDictionary` | universal | Tovu |
| `@jini-ai/admin/widgets/react/widgets-i18n/widgets-editors-i18n` | `WIDGETS_EDITORS_I18N` | universal | none yet |
| `@jini-ai/admin/widgets/react/widgets-i18n/widgets-hooks-i18n` | `WIDGETS_HOOKS_I18N` | universal | none yet |
| `@jini-ai/admin/widgets/react/widgets-i18n/widgets-library-i18n` | `WIDGETS_LIBRARY_I18N` | universal | none yet |
| `@jini-ai/admin/widgets/react/widgets-i18n/widgets-preview-i18n` | `WIDGETS_PREVIEW_I18N` | universal | none yet |
| `@jini-ai/admin/widgets/react/widgets-i18n/widgets-regions-i18n` | `WIDGETS_REGIONS_I18N` | universal | none yet |
| `@jini-ai/admin/widgets/react` | `useWidgetsPorts`, `useWidgetsOptions`, `widgets` | browser | Tovu |
| `@jini-ai/admin/widgets` | `buildDraftPlacement`, `resolveEditorWidgetType`, `resolveWidgetRegionSaveError` | universal | Tovu |

</details>

### `@jini-ai/agent-plugins` (148 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/agent-plugins/admin-surfaces/client` | `createAdminSurfaceClient`, `AdminSurfaceCallError`, `AdminSurfaceParentPort` | universal | none yet |
| `@jini-ai/agent-plugins/admin-surfaces/connections` | `createAdminSurfaceConnections`, `AdminSurfaceConnectionsDeps`, `IssuedSignIn` | universal | Tovu |
| `@jini-ai/agent-plugins/admin-surfaces/node` | `createIssuedSignInCollector`, `HostSignInLink`, `IssuedSignInCollector` | node | Tovu |
| `@jini-ai/agent-plugins/admin-surfaces` | `readAdminSurfaceTheme`, `parseAdminSurfacesFile`, `createAdminSurfaceMount` | universal | Tovu, OM, Jenzi |
| `@jini-ai/agent-plugins/ai-engineering/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/ai-engineering` | asset | universal | none yet |
| `@jini-ai/agent-plugins/ainsep-browser/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/ainsep-browser` | asset | universal | none yet |
| `@jini-ai/agent-plugins/calendar/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/calendar` | asset | universal | none yet |
| `@jini-ai/agent-plugins/calendly/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/calendly` | asset | universal | none yet |
| `@jini-ai/agent-plugins/charts-echarts/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/charts-echarts` | asset | universal | none yet |
| `@jini-ai/agent-plugins/charts-recharts/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/charts-recharts` | asset | universal | none yet |
| `@jini-ai/agent-plugins/cloudflare/*` | files under this path | universal | Jenzi |
| `@jini-ai/agent-plugins/cloudflare` | asset | universal | none yet |
| `@jini-ai/agent-plugins/commerce/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/commerce` | asset | universal | none yet |
| `@jini-ai/agent-plugins/composio/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/composio` | asset | universal | none yet |
| `@jini-ai/agent-plugins/connect/executable` | `registerAgentPluginExecutableTools`, `createAgentPluginDisclosure`, `createFrozenConnectionAccounts` | universal | Tovu |
| `@jini-ai/agent-plugins/connect/host-deps` | `resolveAgentPluginConnectRedirectUri`, `createAgentPluginConnectDeps`, `AgentPluginConnectHostDeps` | universal | Tovu |
| `@jini-ai/agent-plugins/connect/installed-plugin` | `resolveInstalledAgentPlugin`, `ResolvedAgentPluginForConnect` | universal | Tovu |
| `@jini-ai/agent-plugins/connect/new-site-agent-plugin-tokens` | `parseNewSiteAgentPluginTokens`, `resolveBundledAgentPlugin`, `describeNewSiteAgentPluginTokenRefusal` | node | Tovu |
| `@jini-ai/agent-plugins/connect/plugin-host` | `createPluginHost`, `PluginHostDiscoveryRecord`, `PluginHostActivation` | universal | Tovu |
| `@jini-ai/agent-plugins/connect` | `createCredentialSaveTools`, `createPluginCredentialCardOperations`, `parsePluginCredentialCards` | universal | Tovu, OM, DIFM |
| `@jini-ai/agent-plugins/core/export-props` | `validateAgentPluginExportProps`, `Entry` | universal | none yet |
| `@jini-ai/agent-plugins/core/folder-zip-error` | `FolderZipError` | universal | Tovu |
| `@jini-ai/agent-plugins/core/provider-plugin-link` | `linkedProviderOf` | universal | Tovu |
| `@jini-ai/agent-plugins/database/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/database` | asset | universal | none yet |
| `@jini-ai/agent-plugins/design-taste/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/design-taste` | asset | universal | none yet |
| `@jini-ai/agent-plugins/expo-rn/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/expo-rn` | asset | universal | none yet |
| `@jini-ai/agent-plugins/ffmpeg-transcode/*` | files under this path | universal | Tovu, Sanaa |
| `@jini-ai/agent-plugins/ffmpeg-transcode/adapter` | `buildVideoTranscodeArgs`, `createFfmpegMediaTranscoder`, `VIDEO_TRANSCODE_TIMEOUT_MS` | node | Tovu, Sanaa |
| `@jini-ai/agent-plugins/ffmpeg-transcode` | asset | universal | Sanaa |
| `@jini-ai/agent-plugins/fly/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/fly` | asset | universal | none yet |
| `@jini-ai/agent-plugins/folder-zip/node` | `zipLocalFolder`, `zipCustomizedAgentPluginFolder`, `CustomizeAgentPluginFolderInput` | node | Tovu |
| `@jini-ai/agent-plugins/folder-zip` | `crc32`, `zipFolderFiles`, `FOLDER_EMPTY` | universal | Tovu, Jenzi |
| `@jini-ai/agent-plugins/formspree/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/formspree` | asset | universal | none yet |
| `@jini-ai/agent-plugins/github-pages/*` | files under this path | universal | Jenzi |
| `@jini-ai/agent-plugins/github-pages` | asset | universal | none yet |
| `@jini-ai/agent-plugins/github/*` | files under this path | universal | Jenzi |
| `@jini-ai/agent-plugins/github` | asset | universal | none yet |
| `@jini-ai/agent-plugins/google-forms/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/google-forms` | asset | universal | none yet |
| `@jini-ai/agent-plugins/google-login/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/google-login` | asset | universal | none yet |
| `@jini-ai/agent-plugins/google-workspace/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/google-workspace` | asset | universal | none yet |
| `@jini-ai/agent-plugins/higgsfield-media/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/higgsfield-media` | asset | universal | none yet |
| `@jini-ai/agent-plugins/html-fragment` | `readAgentPluginHtmlFragment`, `readAgentPluginAsset` | universal | none yet |
| `@jini-ai/agent-plugins/jev/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/jev` | asset | universal | none yet |
| `@jini-ai/agent-plugins/kuinetic/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/kuinetic` | asset | universal | none yet |
| `@jini-ai/agent-plugins/langfuse/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/langfuse` | asset | universal | none yet |
| `@jini-ai/agent-plugins/lifecycle/host-tools` | `readPluginMaturity`, `readProviderPluginLink`, `readInstalledAgentPluginIdentity` | node | Tovu, Jenzi |
| `@jini-ai/agent-plugins/lifecycle/mail` | `parseMailAdaptersFile`, `createMailContributions`, `createMailCatalog` | node | Tovu |
| `@jini-ai/agent-plugins/lifecycle/tools` | `parseAgentPluginToolsFile`, `defineAgentPluginToolContribution`, `createIssuedTokenMemories` | node | Tovu |
| `@jini-ai/agent-plugins/meilisearch/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/meilisearch` | asset | universal | none yet |
| `@jini-ai/agent-plugins/netlify/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/netlify` | asset | universal | none yet |
| `@jini-ai/agent-plugins/opentelemetry/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/opentelemetry` | asset | universal | none yet |
| `@jini-ai/agent-plugins/operations/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/operations` | asset | universal | none yet |
| `@jini-ai/agent-plugins/plugin-ui` | `createPluginUiLookController`, `assertPluginUiId`, `assertPluginUiLook` | universal | none yet |
| `@jini-ai/agent-plugins/posthog/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/posthog` | asset | universal | none yet |
| `@jini-ai/agent-plugins/railway/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/railway` | asset | universal | none yet |
| `@jini-ai/agent-plugins/react/*` | files under this path | universal | Tovu |
| `@jini-ai/agent-plugins/react/AgentPluginDetailsModal` | `AgentPluginDetailsModal`, `AgentPluginDetailsModalProps` | browser | Tovu |
| `@jini-ai/agent-plugins/react/agent-plugin-install-port` | `createAgentPluginInstallPort` | browser | Tovu |
| `@jini-ai/agent-plugins/react/installed-skills-composer-source` | `createInstalledSkillsComposerCapabilitySource` | browser | Tovu |
| `@jini-ai/agent-plugins/react/use-agent-plugins.hooks` | `useAgentPlugins`, `useWiredAgentPlugins`, `AgentPluginListRow` | browser | Tovu |
| `@jini-ai/agent-plugins/react` | asset | universal | none yet |
| `@jini-ai/agent-plugins/render/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/render` | asset | universal | none yet |
| `@jini-ai/agent-plugins/resend/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/resend` | asset | universal | none yet |
| `@jini-ai/agent-plugins/s3-compatible/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/s3-compatible` | asset | universal | none yet |
| `@jini-ai/agent-plugins/sentry/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/sentry` | asset | universal | none yet |
| `@jini-ai/agent-plugins/shadcn-ui/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/shadcn-ui` | asset | universal | none yet |
| `@jini-ai/agent-plugins/shopify/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/shopify` | asset | universal | none yet |
| `@jini-ai/agent-plugins/site-compliance/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/site-compliance` | asset | universal | none yet |
| `@jini-ai/agent-plugins/site-import/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/site-import` | asset | universal | none yet |
| `@jini-ai/agent-plugins/site/activation-effects` | `createAgentPluginEnabledReader`, `ResolveAgentPluginActivation` | node | Tovu |
| `@jini-ai/agent-plugins/site/admin-surfaces/capabilities` | `createAdminSurfaceCapabilities` | universal | Tovu |
| `@jini-ai/agent-plugins/site/admin-surfaces/delivery-bindings` | `createSurfaceDeliveryBindings`, `FormDeliveryBindingsStore`, `SurfaceDeliveryBindingsDeps` | universal | Tovu |
| `@jini-ai/agent-plugins/site/admin-surfaces/forms` | `createSurfaceForms` | universal | Tovu |
| `@jini-ai/agent-plugins/site/admin-surfaces/handlers` | `createAgentPluginAdminSurfaceHandlers`, `LoadAdminSurfaceHandlers`, `AgentPluginAdminSurfaceHandlers` | universal | Tovu |
| `@jini-ai/agent-plugins/site/admin-surfaces/public-config` | `createAdminSurfacePublicConfig`, `PUBLIC_CONFIG_REFUSED_MESSAGE` | universal | Tovu |
| `@jini-ai/agent-plugins/site/analytics-provider-registry` | `parseAnalyticsProvidersFile`, `analyticsProviderContribution`, `loadAnalyticsProviders` | node | Tovu |
| `@jini-ai/agent-plugins/site/auth-schemes` | `loadCredentialSchemeRegistry`, `loadCredentialSchemeRegistryFromSource`, `loadBundledCredentialSchemeRegistry` | node | Tovu |
| `@jini-ai/agent-plugins/site/automatic-agent-plugins` | `bindAutomaticGuidanceResolver`, `createScopedAutomaticPluginRuns`, `createAutomaticPluginRuns` | node | Tovu, DIFM |
| `@jini-ai/agent-plugins/site/bundled-contribution-sources` | `listBundledContributionSources`, `BundledContributionSources` | node | Tovu |
| `@jini-ai/agent-plugins/site/bundled-id-upgrade` | `upgradeRenamedBundledPlugins`, `restoreUnseededUpgrades`, `seedWithBundledIdUpgrade` | node | Tovu |
| `@jini-ai/agent-plugins/site/customize-tool` | `prepareCustomizedAgentPluginArchive`, `CustomizeAgentPluginDeps`, `CustomizeAgentPluginLifecycle` | node | Tovu |
| `@jini-ai/agent-plugins/site/deploy-split-activation` | `carryPluginRenameActivation`, `DeploySplitActivationPort` | universal | Tovu |
| `@jini-ai/agent-plugins/site/exports/diagnostics` | `selectPluginExport`, `checkPluginExportConfig`, `PluginEmbedValidationError` | universal | none yet |
| `@jini-ai/agent-plugins/site/exports/runtime` | `createPluginExportRuntime`, `PluginExportRenderSession`, `PluginExportRuntime` | universal | Tovu |
| `@jini-ai/agent-plugins/site/exports/source` | `createPluginExportSource`, `pluginExportFileUrl`, `PluginExportPackage` | universal | Tovu |
| `@jini-ai/agent-plugins/site/host-plugin-guidance` | `readHostPluginGuidance`, `readHostPluginFile`, `readHostPluginRefOverlays` | node | Tovu |
| `@jini-ai/agent-plugins/site/host-signals` | `parseHostSignalDeclaration`, `readBundledHostSignalDeclaration`, `resolveBundledHostSignals` | node | Tovu |
| `@jini-ai/agent-plugins/site/install-tool` | `bindAgentPluginsInstallTools`, `buildRegistrations`, `derivedRisk` | node | Tovu |
| `@jini-ai/agent-plugins/site/install-upload` | `createAgentPluginUpload`, `bindAgentPluginUpload`, `toObjectArgArchiveReader` | node | Tovu |
| `@jini-ai/agent-plugins/site/memory-i18n` | `memoryText` | universal | Tovu |
| `@jini-ai/agent-plugins/site/memory` | `createPluginMemoryBindings`, `appendPluginNotes`, `migrateSiteAgentPluginLayouts` | node | none yet |
| `@jini-ai/agent-plugins/site/plugin-memory` | `bindAgentPluginMemory`, `bindAgentPluginMemoryHost`, `AgentPluginMemoryHostPorts` | node | Tovu |
| `@jini-ai/agent-plugins/site/provider-plugin-link` | `bindProviderFacePorts`, `syncProviderFaces`, `followProviderActivations` | node | Tovu, Jenzi |
| `@jini-ai/agent-plugins/site/retired-plugin-tool-aliases` | `createRetiredPluginToolAliases` | universal | Tovu |
| `@jini-ai/agent-plugins/site/service-ports` | `AgentPluginMcpPort`, `AgentPluginMcpServicesPort`, `AgentPluginOAuthPort` | universal | Tovu |
| `@jini-ai/agent-plugins/site/set-enabled` | `createSetAgentPluginEnabled`, `setAgentPluginEnabled` | node | Tovu, Jenzi |
| `@jini-ai/agent-plugins/site/soon-lock` | `readHostPluginMaturity`, `findSoonAgentPlugin`, `assertAgentPluginReady` | node | Tovu |
| `@jini-ai/agent-plugins/site/supersession` | `parseSupersedes`, `readSupersessions`, `createBundledSourceManifestReader` | node | Tovu |
| `@jini-ai/agent-plugins/site/tool-catalog` | `createAgentPluginGuidanceCatalog`, `createAgentPluginsInstallCatalog`, `agentPluginGuidanceRisk` | universal | Tovu |
| `@jini-ai/agent-plugins/site/uninstall-tool` | `runAgentPluginUninstall`, `UninstallAgentPluginRequired`, `UninstallAgentPlugin` | node | Tovu |
| `@jini-ai/agent-plugins/site/update-effects` | `createAgentPluginUpdateEffects`, `createDeferredAgentPluginUpdateEffects`, `requireUpdateMcpDeps` | node | Tovu |
| `@jini-ai/agent-plugins/slide-design/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/slide-design` | asset | universal | none yet |
| `@jini-ai/agent-plugins/software-engineering/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/software-engineering` | asset | universal | none yet |
| `@jini-ai/agent-plugins/stripe/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/stripe` | asset | universal | none yet |
| `@jini-ai/agent-plugins/supabase/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/supabase` | asset | universal | none yet |
| `@jini-ai/agent-plugins/ui-ux-design` | asset | universal | none yet |
| `@jini-ai/agent-plugins/vercel/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/vercel` | asset | universal | none yet |
| `@jini-ai/agent-plugins/wordpress/*` | files under this path | universal | none yet |
| `@jini-ai/agent-plugins/wordpress` | asset | universal | none yet |

</details>

### `@jini-ai/agentic` (12 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/agentic/dom/admin-page-tools` | `registerAdminPageWebMcpTools`, `RequestAdminPageAction`, `DirectPageAction` | browser | Tovu |
| `@jini-ai/agentic/react/skills/api` | `createSkillsApi`, `SkillFiles` | browser | Tovu, Jenzi |
| `@jini-ai/agentic/react/skills/use-skill-files.hooks` | `useSkillFiles`, `useSkillFilesModal` | browser | Tovu, Jenzi |
| `@jini-ai/agentic/react/skills/use-skill-install.hooks` | `useSkillInstall` | browser | Tovu, OM, Jenzi |
| `@jini-ai/agentic/react/skills/use-skills.hooks` | `useSkills`, `SkillsController` | browser | Tovu, Jenzi |
| `@jini-ai/agentic/render-surface` | `createRenderUiToolRegistrations`, `a2uiActionOf`, `validatedA2uiMessage` | universal | Tovu, DIFM |
| `@jini-ai/agentic/skills/site/install-service` | `prepareSkillInstall`, `commitSkillInstall`, `installSkill` | node | Tovu, Jenzi |
| `@jini-ai/agentic/skills/site/install-tool` | `buildRegistrations`, `catalog`, `derivedRisk` | node | Tovu, Jenzi |
| `@jini-ai/agentic/skills/site/layout` | `resolveSkillLayout`, `SkillSiteHost`, `SkillLifecycleEvent` | node | Tovu, Jenzi |
| `@jini-ai/agentic/skills/site/live-registration` | `createLiveSkillRegistration`, `createSkillRefreshMiddleware`, `SkillsRefreshRegistry` | node | none yet |
| `@jini-ai/agentic/skills/site/tool-registrations` | `buildSkillToolRegistrations`, `registerInstalledSkillTools`, `loadInstalledSkillToolSources` | node | Tovu, Jenzi |
| `@jini-ai/agentic/skills/tools` | `buildSkillToolRegistrations`, `loadInstalledSkillToolSources`, `skillToolDerivedRisk` | node | Tovu, Jenzi |

</details>

### `@jini-ai/analytics` (12 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/analytics/admin-http/routes/recent-hits` | `analyticsRecentHitsRoute` | universal | Tovu |
| `@jini-ai/analytics/product` | `createAiGenerationSink`, `resolveBrowserAnalyticsMode`, `createNoopProductAnalytics` | universal | Tovu |
| `@jini-ai/analytics/public-http/routes/analytics-ingest` | `analyticsIngestRoute`, `AnalyticsIngestBeaconRouteDeps` | universal | Tovu |
| `@jini-ai/analytics/site/agent-tools` | `analyticsAgentToolCatalog` | universal | none yet |
| `@jini-ai/analytics/site/config.settings` | `createSettingsAnalyticsConfig`, `ensureAnalyticsSettingDefinitions`, `ANALYTICS_NAMESPACE` | universal | Tovu |
| `@jini-ai/analytics/site/contracts` | `VisitorAnalyticsDeps`, `BrowserAnalyticsSource` | universal | Tovu |
| `@jini-ai/analytics/site/forwarding` | `createAnalyticsForwarding`, `createPluginAnalyticsHooks`, `cacheAnalyticsProviders` | universal | Tovu |
| `@jini-ai/analytics/site/jini-adapters` | `createAnalyticsIngestBinding`, `createLocalAnalyticsSink`, `analyticsPrivacyPolicy` | universal | Tovu |
| `@jini-ai/analytics/site/ports` | `AnalyticsDisabledError`, `AnalyticsValidationError`, `AnalyticsPiiRejectedError` | universal | Tovu |
| `@jini-ai/analytics/site/salt` | `deriveDailySalt` | node | none yet |
| `@jini-ai/analytics/site/tool-registrations` | `buildAnalyticsRegistrations`, `analyticsDerivedRisk`, `contributeAnalyticsTools` | universal | Tovu |
| `@jini-ai/analytics/site/visitor-analytics` | `visitorAnalyticsProvenance`, `captureVisitorEvent`, `VisitorAnalyticsProvenance` | universal | Tovu |

</details>

### `@jini-ai/artifacts` (1 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/artifacts/node` | `createNodeArtifactStubFilesystem`, `findPriorArtifactSiblings`, `evaluateArtifactStubGuard` | node | none yet |

</details>

### `@jini-ai/capability-providers` (8 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/capability-providers/adapters/blob-storage` | `BlobStorageProvider`, `BlobStorageProviderOptions` | node | none yet |
| `@jini-ai/capability-providers/adapters/jwt-auth` | `JwtAuthProvider`, `JwtAuthProviderOptions`, `JwtAuthProviderOptionalArgs` | node | none yet |
| `@jini-ai/capability-providers/adapters/sqlite` | `SqliteDbProvider` | node | none yet |
| `@jini-ai/capability-providers/adapters/ws` | `createWebSocketRealtimeProvider`, `WebSocketRealtimeProvider`, `RealtimeWebSocketLike` | node | none yet |
| `@jini-ai/capability-providers/comments` | `createCommentsProviderRegistry`, `freezeCommentsDefinition`, `CommentsProviderRegistryToken` | universal | Tovu |
| `@jini-ai/capability-providers/unsafe-reference` | `createInMemoryAuthProvider`, `createInMemoryStorageProvider`, `createInMemoryPaymentsProvider` | universal | none yet |
| `@jini-ai/capability-providers/visitor-auth` | `validateVisitorAuthIdentityClaims`, `createVisitorAuthProviderRegistry`, `planVisitorAuthAuthorization` | universal | none yet |
| `@jini-ai/capability-providers` | `AuthProviderToken`, `StorageProviderToken`, `PaymentsProviderToken` | universal | none yet |

</details>

### `@jini-ai/chat` (28 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/chat/browser/agent-inventory` | `createAgentInventorySnapshot`, `AgentInventoryEntry`, `AgentInventorySnapshot` | browser | Tovu, OM |
| `@jini-ai/chat/browser/embed-send-bridge` | `createEmbedSendAgentControl`, `installEmbedSendBridge`, `InstallEmbedSendBridgeArgs` | browser | Tovu |
| `@jini-ai/chat/browser/lazy-loader` | `installLazyChatLoader`, `loadChatAssets`, `CHAT_BUBBLE_STYLE` | browser | Tovu |
| `@jini-ai/chat/core/assistant-client/ag-ui-approval-relay` | `readAgUiConfirmationInterrupt`, `createAgUiResumeInput`, `createAgUiAnswerOnce` | universal | Tovu |
| `@jini-ai/chat/core/assistant-tool-metadata` | `toolMetadata` | universal | Tovu |
| `@jini-ai/chat/core/durable-runs/run-finalizer` | `createRunCheckpointer`, `approximateJsonBytes`, `checkpointGrew` | universal | Tovu |
| `@jini-ai/chat/i18n/dictionaries` | `CHAT_DICTIONARIES` | universal | none yet |
| `@jini-ai/chat/react/admin-execution/ai-agent-presentation` | `createAgentPresentationPort`, `localCliScopeCopy`, `selectedAgentWarning` | universal | Tovu |
| `@jini-ai/chat/react/admin-execution/hooks/use-ai-agent-presentation.hooks` | `useAiAgentPresentation` | browser | Tovu |
| `@jini-ai/chat/react/bridged-chat` | `createStagedAttachmentUploader`, `useBridgedChatTransport`, `AttachmentStagingPort` | browser | Tovu |
| `@jini-ai/chat/react/chat-cleanup/ChatCleanupPanel` | `ChatCleanupPanel`, `ChatCleanupSelectionActions` | browser | Tovu, OM, Sanaa |
| `@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks` | `useChatListOverlay`, `useCleanupPreview`, `useSelectedDeletion` | browser | Tovu, OM, Sanaa |
| `@jini-ai/chat/react/chat-pane` | `createDaemonAttachmentUploader`, `createMcpUiToolCaller`, `createMidRunMessagePoster` | browser | OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/chat/react/components/RoutedA2uiSurfaceCard` | `RoutedA2uiSurfaceCard`, `RoutedA2uiSurfaceCardProps` | browser | Tovu, OM |
| `@jini-ai/chat/react/conversation-chat-pane` | `useConversationChatPane`, `conversationListView`, `selectionRunContext` | browser | none yet |
| `@jini-ai/chat/react/conversations` | `createConversationController`, `useStoredConversations`, `useConversationDeleteConfirmation` | browser | Tovu |
| `@jini-ai/chat/react/styles/chat-settings.css` | asset | browser | Tovu, OM, Jenzi, Sanaa |
| `@jini-ai/chat/server/ag-ui/resume` | `readConfirmationResume`, `createAgUiResumeRegistry`, `createAgUiPauseStore` | universal | Tovu, DIFM |
| `@jini-ai/chat/server/ag-ui` | `createAgUiSseWriter`, `createAgUiTextSegment`, `AgUiSseWriter` | universal | Tovu, DIFM |
| `@jini-ai/chat/server/chat-cleanup-routes` | `createChatCleanupRoutes`, `ChatCleanupPatchDeps`, `ChatCleanupPreviewDeps` | node | Tovu |
| `@jini-ai/chat/server/durable-runs` | `createRunAcceptance`, `createDurableRecovery`, `durableLaunch` | node | Tovu, OM |
| `@jini-ai/chat/store/attempt-base-retention` | `createAttemptBaseTrimPolicy`, `ATTEMPT_BASE_READERS`, `AttemptBaseReaderProof` | node | none yet |
| `@jini-ai/chat/store/runtime` | `createDurableRunStore`, `runLockKey`, `createChatRunLedger` | node | Tovu, OM |
| `@jini-ai/chat/transports/ag-ui` | `createAgUiFetchAgent`, `createAgUiBrowserDelivery`, `createAgUiConfirmationSession` | universal | Tovu, DIFM |
| `@jini-ai/chat/transports/fetch-sse` | `buildJsonChatRequest`, `createFetchSseTransport`, `mapJsonChatSseFrame` | universal | Jenzi, Sanaa |
| `@jini-ai/chat/transports/http` | `createAssistantTransportClient`, `createConditionalHistoryRead`, `createChatAttachmentValidator` | universal | Tovu, OM |
| `@jini-ai/chat/vanilla/style.css` | asset | browser | Tovu |
| `@jini-ai/chat/vanilla` | `createVanillaChatController`, `mountVanillaChat`, `VanillaChatControllerArgs` | browser | Tovu |

</details>

### `@jini-ai/cms` (838 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/cms/admin-http/http/agent-plugins` | `agentPluginLifecycleFields`, `agentPluginRowFields`, `AgentPluginLifecycleCandidate` | universal | none yet |
| `@jini-ai/cms/admin-http/http/change-sets` | `toChangeSetItemResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/http/entity-not-live` | `entityNotLiveResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/http/forms-write-error` | `formsWriteErrorWire` | universal | none yet |
| `@jini-ai/cms/admin-http/http/forms` | `toAdminFormDefinitionDto`, `toAdminFormDefinitionResponse`, `toAdminFormDefinitionListResponse` | node | none yet |
| `@jini-ai/cms/admin-http/http/integrations` | `toAdminSubscriptionResponse`, `toAdminDeliverySummary`, `toAdminDeliveryResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/http/media` | `toAdminMediaResponse`, `toAdminMediaListResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/http/members` | `toAdminMemberResponse`, `AdminMemberStatus`, `AdminMemberResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/http/menus` | `parseMenuHtmlAuthoring`, `toAdminMenuDto`, `toAdminMenuResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/http/newsletter` | `toDataResponse`, `NewsletterEntityType`, `NewsletterErrorResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/http/plugin-hook-error` | `createPluginHookErrorEnvelope`, `PluginHookFailure`, `PluginHookFailedBody` | universal | Tovu |
| `@jini-ai/cms/admin-http/http/posts` | `toAdminPostResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/http/presentation` | `toAdminPresentationResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/http/publish-content` | `readBackstopApplyReport`, `toPublishContentReportDto`, `PublishContentReportSourceRow` | universal | none yet |
| `@jini-ai/cms/admin-http/http/redirects` | `toAdminRedirectDto`, `toAdminRedirectResponse`, `toAdminRedirectListResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/http/trash` | `toAdminTrashResponse`, `AdminTrashRow` | universal | none yet |
| `@jini-ai/cms/admin-http/http/widgets` | `toAdminWidgetResponse`, `toAdminWidgetAreaResponse`, `widgetDomainErrorToResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/http/workspace` | `toAdminWorkspaceResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/limits` | `CONTENT_ENTRY_MAX_BODY_BYTES` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/admin-surfaces` | `defineAdminSurfaceRoutes`, `adminSurfaceWritePreflight`, `AdminSurfaceRouteSurface` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/connection-sign-in` | `apiConnectionSignInRoute`, `ApiConnectionSignInHandoff`, `ApiConnectionSignInRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/files` | `agentPluginFilesRoute`, `AgentPluginPackageRecord`, `AgentPluginFilesLayout` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/install-response` | `bodyParseRefusal`, `knownInstallRefusal`, `installedAgentPluginRow` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/install` | `agentPluginInstallZipRoute`, `agentPluginUpdateZipRoute`, `AgentPluginInstallRefusal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/list` | `agentPluginsListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/memory` | `agentPluginMemoryGetRoute`, `agentPluginMemoryPutRoute`, `AgentPluginMemoryGetRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/agent-plugins/set-enabled` | `agentPluginSetEnabledRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/delete-execution-credential` | `assistantDeleteExecutionCredentialRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/assistant/delete-site-credential` | `assistantDeleteSiteCredentialRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/detect-agents` | `toExecutionTabAgent`, `agentDiscoveryPending`, `assistantDetectAgentsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/execution-request-fields` | `readOptionalString`, `validateSupportedProtocol` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/assistant/execution-shared` | `readProbeRequestFields`, `resolveProbeCredentialOrReject`, `resolveTestAgentOutcome` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/assistant/get-chat-attachment` | `createChatAttachmentReadRoute`, `CHAT_ATTACHMENT_READ_PATH`, `ChatAttachmentRange` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/get-execution-credential` | `assistantGetExecutionCredentialRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/assistant/get-settings` | `assistantGetSettingsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/get-site-credential` | `assistantGetSiteCredentialRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/list-models` | `assistantListModelsRoute`, `ListModelsFn` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/assistant/put-execution-credential` | `assistantPutExecutionCredentialRoute`, `EXECUTION_CREDENTIAL_VALIDATION_CODE` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/assistant/put-settings` | `assistantPutSettingsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/put-site-credential` | `assistantPutSiteCredentialRoute`, `SITE_CREDENTIAL_VALIDATION_CODE` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/shared` | `rejectAssistantError`, `authorizeAssistant`, `assistantActorId` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/stored-credential-probe` | `resolveProbeCredential`, `ProbeCredentialRejection`, `ProbeCredentialResolution` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/assistant/test-agent` | `assistantTestAgentRoute`, `TestAgentFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/assistant/test-connection` | `assistantTestConnectionRoute`, `TestConnectionFn` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/assistant/visitor-tools` | `assistantVisitorToolsListRoute`, `assistantVisitorToolsConfigureRoute`, `ADMIN_VISITOR_TOOLS_PATH` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/change-sets/get` | `changeSetGetRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/change-sets/list` | `changeSetListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/change-sets/revert` | `changeSetRevertRoute`, `ChangeSetRevertRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/comments/get-settings` | `commentsGetSettingsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/comments/moderate` | `commentsModerationActionRoutes`, `commentsPurgeRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/comments/moderation-queue` | `commentsModerationQueueRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/comments/put-settings` | `commentsPutSettingsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/comments/shared` | `authorizeComments`, `commentsActorId`, `CommentsRoutePrincipal` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/commerce/status` | `commerceStatusRoute`, `CommerceStatusReadFn`, `CommerceStatusRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/consent/routes` | `consentSettingsGetRoute`, `consentReadinessRoute`, `consentDryRunRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/content-types/lifecycle` | `contentTypeLifecycleRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/content-types/list` | `contentTypeListRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/content-types/register` | `contentTypeRegisterRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/content-types/update-fields` | `contentTypeUpdateFieldsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/database/migrate-forward` | `databaseMigrateForwardPlanRoute`, `databaseMigrateForwardConfirmRoute`, `databaseMigrateForwardExecuteRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/database/restore-points` | `adminDatabaseRestorePointsListRoute`, `adminDatabaseRestorePointsCreateRoute`, `DatabaseRestorePointsListRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/database/schema-state` | `adminDatabaseSchemaStateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/database/timeline` | `adminDatabaseTimelineRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/email-templates/create` | `emailTemplateCreateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/email-templates/edit-html` | `emailTemplateEditHtmlRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/email-templates/get` | `emailTemplateGetRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/email-templates/list` | `emailTemplateListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/email-templates/preview` | `emailTemplatePreviewRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/email-templates/rename` | `emailTemplateRenameRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/email-templates/render` | `emailTemplateRenderRoute`, `EmailTemplateRenderRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/entries/create` | `entryCreateRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/entries/lifecycle` | `entryLifecycleRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/entries/list` | `entryListRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/entries/update` | `entryUpdateRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/external-mcp/admissions` | `externalMcpAdmissionsRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/external-mcp/delete` | `externalMcpDeleteRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/external-mcp/list` | `externalMcpListRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/external-mcp/oauth-disconnect` | `externalMcpOAuthDisconnectRoute`, `ExternalMcpProviderOAuthError`, `ExternalMcpReauthRequiredError` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/external-mcp/probe` | `registerExternalMcpProbeRoute`, `externalMcpProbeRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/external-mcp/provider-refusal` | `externalMcpProviderRefusal` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/external-mcp/put` | `externalMcpPutRoute` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/external-mcp/route-helpers` | `runWithExternalMcpRateLimit`, `externalMcpErrorStatus`, `withinRateLimit` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/external-mcp/tool-approvals` | `externalMcpToolApprovalsListRoute`, `externalMcpToolApprovalRevokeRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/authoring` | `formsAuthoringRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/create` | `formsCreateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/delete-submission` | `formsDeleteSubmissionRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/get-by-id` | `formsGetRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/get-submission` | `formsGetSubmissionRoute`, `FormsSubmissionInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/list-submissions` | `formsListSubmissionsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/list` | `formsListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/providers` | `formsProvidersRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/pull-submissions` | `formsPullSubmissionsRoute`, `FormsPullFailedError`, `FormsPullSubmissionsRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/resolve-definition` | `resolveFormDefinitionByIdOrSlug`, `ResolveFormDefinitionDeps` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/forms/update` | `formsUpdateRoute`, `FormsUpdatePatch`, `FormsUpdateWriteTarget` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/forms/write-error` | `formsWriteErrorAnswer`, `rejectFormsWriteError`, `formsFieldValidationAnswer` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/fs-files/custom-root` | `fsCustomRootGetRoute`, `fsCustomRootPutRoute`, `fsCustomRootDeleteRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/fs-files/folder-picker` | `createFsFolderPickerRoutes`, `FsFolderPickerRouteDeps`, `FsFolderPickerPrincipal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/integrations/create` | `integrationsCreateRoute`, `WebhookSubscriptionCreateFn`, `IntegrationsCreateRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/integrations/delete` | `integrationsDeleteRoute`, `WebhookSubscriptionDeleteFn`, `IntegrationsDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/integrations/deliveries` | `integrationsDeliveriesRoute`, `IntegrationsDeliveriesRouteDeps`, `IntegrationsDeliveriesInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/integrations/list` | `integrationsListRoute`, `IntegrationsListRouteDeps`, `AdminWebhookSubscriptionListEnvelope` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/integrations/pause` | `integrationsPauseRoute`, `WebhookSubscriptionPauseFn`, `IntegrationsPauseRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/integrations/shared` | `webhookMessageMapping`, `rejectWebhookError`, `authorizeIntegrations` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/media/batch-providers` | `mediaBatchProvidersRoute`, `MediaBatchProvidersRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/byte-size` | `resolveMediaByteSizes`, `MediaByteSizeDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/delete-provider` | `mediaDeleteProviderRoute`, `MediaProviderRemoveFn`, `MediaDeleteProviderRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/delete` | `mediaDeleteRoute`, `MediaPurgeFn`, `MediaForgetRemovedFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/get-providers` | `mediaProvidersReply`, `mediaGetProvidersRoute`, `MEDIA_PROVIDERS_REVISION_RESPONSE_HEADER` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/grid` | `parseMediaGridInput`, `mediaGridRoute`, `MediaGridPosition` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/media/import-url` | `mediaImportUrlRoute`, `MediaImportUpload`, `MediaImportUrlRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/list` | `mediaListRoute`, `MediaListLookup`, `MediaListRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/patch-provider` | `requireProviderFields`, `mediaPatchProviderRoute`, `FIELDS_INVALID` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/provider-catalog` | `mediaProviderCatalogRoute`, `MediaProviderCatalogRouteDeps`, `MediaProviderCatalogResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/put-providers` | `mediaPutProvidersRoute`, `MEDIA_PROVIDERS_STALE_MESSAGE`, `MEDIA_PROVIDERS_STALE_CODE` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/replace` | `mediaReplaceRoute`, `MediaStoredDescriber`, `MediaReplacement` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/media/shared` | `decodeMediaUploadBase64`, `rejectMediaError`, `authorizeMedia` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/stored-media-response` | `toStoredMediaResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/text` | `mediaTextRoute`, `MEDIA_TEXT_RESPONSE_HEADERS`, `MediaTextReader` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/trash` | `mediaTrashRoute`, `MediaRemoveFn`, `MediaTrashRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/media/update` | `mediaUpdateRoute`, `MediaUpdateRouteDeps` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/media/upload` | `mediaUploadRoute`, `UploadRequestFields`, `MediaUploadInput` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/media/where-used` | `mediaWhereUsedRoute`, `MediaWhereUsedRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/members/delete` | `memberDeleteRoute`, `MemberTrashFn`, `MemberDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/members/disable` | `memberDisableRoute`, `MemberDisableFn`, `MemberDisableRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/members/get-by-id` | `memberGetRoute`, `MemberGetRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/members/list` | `memberListRoute`, `MemberListRouteDeps`, `MemberListInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/members/request-magic-link` | `memberRequestMagicLinkRoute`, `MemberSignInLinkResult`, `MemberRequestSignInLinkFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/members/shared` | `rejectMemberError`, `authorizeMemberManage`, `memberActorId` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/menus/assign-location` | `menuAssignLocationRoute`, `MenuAssignLocationRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/menus/create` | `menuCreateRoute`, `MenuCreateRouteDeps`, `MenuCreateInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/menus/delete` | `menuDeleteRoute`, `MenuDeleteRouteDeps`, `MenuDeleteInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/menus/get-by-id` | `menuGetRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/menus/list` | `menuListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/menus/shared` | `mapMenuError`, `rejectMenuError`, `authorizeMenus` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/menus/update-tree` | `menuUpdateTreeRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/archive-list` | `newsletterArchiveListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/cancel-campaign` | `newsletterCancelCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/create-campaign` | `newsletterCreateCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/create-list` | `newsletterCreateListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/create-subscription` | `newsletterCreateSubscriptionRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/get-campaign` | `newsletterGetCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/import-subscriptions` | `newsletterImportSubscriptionsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/list-campaigns` | `newsletterListCampaignsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/list-lists` | `newsletterListListsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/list-send-log` | `newsletterListSendLogRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/list-subscriptions` | `newsletterListSubscriptionsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/pause-campaign` | `newsletterPauseCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/remove-subscription` | `newsletterRemoveSubscriptionRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/resend-confirmation` | `newsletterResendConfirmationRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/resume-campaign` | `newsletterResumeCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/schedule-campaign` | `newsletterScheduleCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/send-campaign` | `newsletterSendCampaignRoute`, `NewsletterSendPipeline` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/send-test-campaign` | `newsletterSendTestCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/newsletter/update-campaign` | `newsletterUpdateCampaignRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/pages/create` | `pageCreateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/pages/delete` | `pageDeleteRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/pages/get-by-id` | `pageGetRoute`, `PageEmbedCatalogRow`, `PageEmbedSummary` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/pages/list` | `pageListRoute`, `PageListRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/pages/update-html` | `pageUpdateHtmlRoute`, `PageHtmlStore`, `PageUpdateHtmlRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/pages/update` | `pageUpdateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/chart-providers` | `chartProviderMetadata`, `chartProviderAsset`, `ChartProviderEntry` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/files` | `pluginFilesRoute`, `PluginFilesRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/list` | `pluginListRoute`, `PluginListRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/preview` | `pluginPreviewStatusRoute`, `pluginPreviewRunRoute`, `PluginHookFailure` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/project-key-use` | `projectKeyUseRoute`, `ProjectKeyUseRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/provider-settings` | `pluginProviderSettingsGetRoute`, `pluginProviderSettingsSaveRoute`, `ProviderSettingsStore` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/set-enabled` | `pluginSetEnabledRoute`, `PluginSetEnabledInput`, `PluginSetEnabledErrors` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/plugins/uninstall` | `pluginUninstallRoute`, `PluginUninstallInput`, `PluginUninstallErrors` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/autosave` | `postAutosaveGetRoute`, `postAutosaveDeleteRoute`, `postAutosavePutRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/create` | `postCreateRoute`, `PostCreateRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/delete` | `postDeleteRoute`, `PostDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/get-by-id` | `postGetRoute`, `PostGetRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/list` | `postListRoute`, `PostListRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/revision-thinning` | `createRevisionThinningRoutes` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/posts/template-preview-embeds` | `createTemplatePreviewEmbedsRoute`, `projectPreviewYoutubeIds`, `PreviewEmbedsInput` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/template-preview` | `renderAuthorizedTemplatePreview`, `templatePreviewGetRoute`, `templatePreviewPostRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/posts/update` | `postUpdateRoute`, `PostUpdateRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/presentation/get` | `presentationGetRoute`, `PresentationThemeCard`, `PresentationResponseFields` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/presentation/patch` | `presentationPatchRoute`, `PresentationPatchThemeCard`, `PresentationPatchResponseFields` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/presentation/rescan-themes` | `themeRescanRoute`, `ThemeRescanChange`, `ThemeRescanEnvelope` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/backstop` | `backstopStatusRoute`, `backstopRunRoute`, `backstopSendRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/blob-get` | `blobGetRoute`, `BlobGetSource`, `BlobGetRouteDeps` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/blob-put` | `decodeBlobBytes`, `blobPutRoute`, `BlobPutRouteDeps` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/blobs-probe` | `blobsProbeRoute`, `BlobsProbeRouteDeps` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/bundle-create` | `validateBundleBody`, `bundleCreateRoute`, `ValidatedBundleEntity` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/capabilities` | `capabilitiesRoute`, `CapabilitiesGrant`, `CapabilitiesHandler` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/destination` | `destinationReadRoute`, `destinationConnectRoute`, `destinationDisconnectRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/export` | `exportRoute`, `ExportPackedEntity`, `ExportRouteDeps` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/import-errors` | `knownImportErrorResponse`, `ImportErrorResponse`, `ImportErrorHost` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/import` | `readOverwriteEntityKeys`, `importPlanRoute`, `importConfirmRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/peers` | `peerListRoute`, `peerCreateRoute`, `peerUpdateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/publish-content/route-helpers` | `createMappedErrorResponse`, `knownMappedErrorResponse`, `mappedErrorResponse` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/publish-content/transport-shared` | `rejectPublishError`, `authorizePublishContent`, `bodyRecord` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/recovery/deep-link` | `recoveryDeepLinkRoute`, `RecoveryDeepLinkRouteDeps`, `RecoveryDeepLinkPrincipal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/recovery/disclosure` | `recoveryDisclosureRoute`, `RecoveryDisclosureRouteDeps`, `RecoveryDisclosurePrincipal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/recovery/restore-points` | `recoveryRestorePointsListRoute`, `RecoveryRestorePointsListRouteDeps`, `RecoveryRestorePointsListPrincipal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/recovery/restore` | `recoveryRestorePlanRoute`, `recoveryRestoreConfirmRoute`, `recoveryRestoreExecuteRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/recovery/status` | `recoveryStatusRoute`, `RecoveryStatusRouteDeps`, `RecoveryStatusPrincipal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/redirects/create` | `redirectCreateRoute`, `RedirectCreateRouteDeps`, `RedirectCreateInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/redirects/get-by-id` | `redirectGetRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/redirects/hits` | `redirectHitsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/redirects/import` | `redirectImportRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/redirects/list` | `redirectListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/redirects/shared` | `matchRedirectError`, `rejectRedirectError`, `authorizeRedirectsManage` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/redirects/tombstone` | `redirectTombstoneRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/redirects/update` | `redirectUpdateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/seo/get-entry-analyze` | `seoGetEntryAnalyzeRoute` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/seo/get-entry` | `seoGetEntryRoute`, `SeoGetEntryRouteDeps` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/seo/get-settings` | `seoGetSettingsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/seo/post-sitemap-regenerate` | `seoPostSitemapRegenerateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/seo/put-entry` | `seoPutEntryRoute` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/seo/put-settings` | `seoPutSettingsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/clear` | `settingsClearRoute`, `CLEAR_ERROR_MAPPINGS` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/events` | `createNamespaceResolver`, `openSettingsEventsRequest`, `registerSettingsEventsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/get-effective` | `settingsGetEffectiveRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/get-raw` | `settingsGetRawRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/list-definitions` | `settingsListDefinitionsRoute`, `SettingsListDefinitionsRouteDeps`, `SettingsDefinitionSummary` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/preview-feed-access` | `authorizeChangeFeed` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/protected-namespaces` | `touchesProtectedNamespaces` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/settings/register-definitions` | `settingsRegisterDefinitionsRoute`, `REGISTER_DEFINITIONS_ERROR_MAPPINGS` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/reset` | `settingsResetRoute`, `RESET_ERROR_MAPPINGS` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/set` | `settingsSetRoute`, `SET_ERROR_MAPPINGS` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/settings/shared` | `parseSettingAddress`, `runSettingsRoute`, `resolveSettingsReadTarget` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/site/profile` | `parseSections`, `parsePageLimit`, `siteProfileRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/sites/local-sites` | `localSiteStartRoute`, `localSiteStopRoute`, `localSiteTrashRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/sites/site-previews` | `sitePreviewTargets`, `servingAddressOf`, `sitePreviewRoute` | node | Tovu |
| `@jini-ai/cms/admin-http/routes/sites/sites-home` | `parseSitesSettingsDirectory`, `validateSitesSettingsDirectories`, `sitesConfigReadRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/skills/files` | `skillFilesRoute`, `SkillFilesRouteDeps` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/skills/guidance` | `skillGuidanceRoute`, `SkillGuidanceRouteDeps` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/skills/install` | `skillInstallRoute`, `SkillUploadFile`, `SkillInstallRequest` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/skills/list` | `skillListRoute`, `SkillListRouteDeps` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/skills/set-enabled` | `skillSetEnabledRoute`, `SkillSetEnabledRouteDeps` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/skills/uninstall` | `skillUninstallRoute`, `SkillUninstallRouteDeps` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/system/assistant-daemon` | `assistantDaemonRestartRoute`, `AdminAssistantDaemonDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/assistant-owner-grant` | `createOwnerGrantRoutes`, `OwnerGrantBody`, `OwnerGrantPolicy` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/assistant-permanent-deletes` | `assistantPermanentDeletesGrant`, `ASSISTANT_PERMANENT_DELETES_PATH`, `AssistantPermanentDeletesRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/assistant-subagents` | `assistantSubagentsGrant`, `ASSISTANT_SUBAGENTS_PATH`, `AssistantCliGrant` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/browser-telemetry` | `parseBrowserTelemetry`, `toRouteTemplate`, `scrubTelemetryText` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/system/credential-copy` | `credentialCopyListRoute`, `credentialCopyGrantRoute`, `CredentialCopyPrincipal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/custom-credentials` | `customCredentialCreateRoute`, `customCredentialDeleteRoute`, `customCredentialListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/deployment-overview` | `deploymentOverviewRoute`, `DeploymentOwnerLookupFn`, `DeploymentOverviewSnapshotFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/dockerfile-source` | `dockerfileReadRoute`, `dockerfileWriteRoute`, `DockerfileSourceSnapshot` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/export-site` | `exportSiteTriggerRoute`, `exportSiteStatusRoute`, `ExportRunSnapshotView` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/mail-activity` | `mailUsesRoute`, `mailActivityListRoute`, `mailActivityGetRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/mail-dns` | `mailDnsStatusRoute`, `mailDnsVerifyRoute`, `MailDnsOperation` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/mail-providers` | `classifyMailProviderError`, `mailProviderRefusal`, `mailProvidersListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/mail-status` | `mailStatusRoute`, `MailStatusFn`, `MailStatusRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/mail-test-send` | `mailTestSendRoute`, `MailTestSendRouteDeps`, `MailTestSendInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/module-status` | `moduleStatusRoute`, `ModuleStatusSnapshot`, `AdminModuleStatusRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/observability-status` | `observabilityStatusRoute`, `observabilityTestErrorRoute`, `ObservabilityPrincipal` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/system/publish-credentials/create` | `publishCredentialCreateRoute`, `PublishCredentialCreateInput`, `PublishCredentialCreateRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-credentials/delete` | `publishCredentialDeleteRoute`, `PublishCredentialDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-credentials/list` | `registerPublishCredentialsListRoute`, `listPublishCredentialsReply`, `knownPublishCredentialListRefusal` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-credentials/shared` | `parsePublishCredential`, `authorizePublishCredentials`, `verifyIfConnectionChanged` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-credentials/update` | `publishCredentialUpdateRoute`, `PublishCredentialUpdateRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-credentials/verify` | `publishCredentialVerifyRoute`, `PublishCredentialVerifyRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-site/preview` | `publishPreviewRoute`, `PublishPreviewResult`, `PublishPreviewFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-site/status` | `publishStatusRoute`, `PublishRunSnapshotView`, `PublishStatusRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/publish-site/targets` | `publishTargetsRoute`, `PublishTargetView`, `PublishTargetsListFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/server-logs` | `serverLogsRoute`, `AdminServerLogsRouteDeps`, `ServerLogsPrincipal` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/system/site-backups` | `siteBackupPlanRoute`, `siteBackupPushRoute`, `PUSH_POLL_WAIT_MS` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/site-imports` | `parseSiteImportListQuery`, `parseOwnerSetupBody`, `createSiteImportUploadLane` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/site-share-password` | `createSiteSharePasswordHandler`, `savedKeysSameOrigin`, `savedShareRefusalStatus` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/site-shares` | `siteShareListRoute`, `siteShareCreateRoute`, `siteShareStaticOptionsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/sites` | `siteTokenSignInPluginsRoute`, `siteCreateRoute`, `siteActivateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/source-control-credentials` | `sourceControlProvidersRoute`, `sourceControlListRoute`, `sourceControlCreateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/system/tool-gaps` | `toolGapsRoute`, `ToolGapsPrincipal` | universal | Tovu, Jenzi |
| `@jini-ai/cms/admin-http/routes/taxonomy/assign-terms` | `taxonomyAssignTermsRoute`, `taxonomyUnassignTermsRoute`, `taxonomyAssignedTermsRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/create-taxonomy` | `taxonomyCreateRoute`, `TaxonomyCreateRouteDeps`, `TaxonomyCreateInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/create-term` | `taxonomyCreateTermRoute`, `TaxonomyCreateTermInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/delete-taxonomy` | `taxonomyDeleteRoute`, `TaxonomyDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/delete-term` | `taxonomyDeleteTermRoute`, `TaxonomyDeleteTermRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/list` | `taxonomyListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/merge-confirm` | `taxonomyMergeConfirmRoute`, `TaxonomyMergeConfirmRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/merge-execute` | `taxonomyMergeExecuteRoute`, `TaxonomyMergeExecuteRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/merge-plan` | `taxonomyMergePlanRoute`, `TaxonomyMergePlanRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/taxonomy/rename-term` | `taxonomyRenameTermRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/duplicate` | `themeDuplicateRoute`, `THEME_DUPLICATE_ERROR_STATUS`, `ThemeDuplicateRefusalCode` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-detail` | `themeDetailRoute`, `ExploreThemeDetailSource`, `ThemeExploreFileEntry` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-file-copy` | `themeFileCopyRoute`, `ThemeFileCopyRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-file-delete` | `themeFileDeleteRoute`, `ThemeFileIdentityLockRefusal`, `ThemeFileIdentityLockDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-file-get` | `themeFileGetRoute`, `ThemeFileGetRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-file-put` | `themeFilePutRoute`, `ThemeFileWriteDeps`, `ThemeFilePutRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-file-rename` | `validateRenameTargetName`, `themeFileRenameRoute`, `ThemeFileRenameRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-file-reset` | `themeFileResetRoute`, `ThemeFileResetRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-page-publish` | `themePagePublishRoute`, `ThemePagePublishRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-save-original` | `themeSaveOriginalRoute`, `ThemeSaveOriginalRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/explore-shared` | `themeIdParam`, `findExploreTheme`, `rejectThemeFileError` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/themes/held-back` | `heldBackListRoute`, `heldBackCheckRoute`, `heldBackApprovalRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/list` | `themesListRoute`, `ThemeListSource`, `ThemeListItem` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/themes/preview` | `themePreviewRoute`, `ThemePreviewRouteTheme`, `ThemePreviewCaptureQueue` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/trash/items` | `trashMoveRoute`, `TrashMoveFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/trash/list` | `trashListRoute`, `TrashUserLister`, `TrashPostDisplayKindsFn` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/trash/purge` | `trashPurgeRoute`, `TrashPurgeRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/trash/restore` | `trashRestoreRoute`, `TrashRestoreRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/trash/shared` | `readSelection`, `trashActorId`, `requireTrashEntry` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/agent-tools-create` | `widgetToolPlacementFailedBody`, `rejectWidgetToolPlacementFailure`, `widgetCreateToolRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/agent-tools-diagnose` | `widgetDiagnoseToolRoute`, `WidgetDiagnoseToolRouteDeps`, `WidgetDiagnoseToolResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/agent-tools-place` | `widgetPlaceToolRoute`, `WidgetPlaceToolRouteDeps`, `WidgetPlaceToolInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/agent-tools-remove` | `widgetRemoveToolRoute`, `WidgetRemoveToolRouteDeps`, `WidgetRemoveToolInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/create` | `widgetCreateRoute`, `WidgetCreateRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/embed-insert` | `widgetEmbedInsertRoute`, `WidgetEmbedInsertRouteDeps`, `WidgetEmbedInsertInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/embed-remove` | `widgetEmbedRemoveRoute`, `WidgetEmbedRemoveRouteDeps`, `WidgetEmbedRemoveInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/embed-reorder` | `widgetEmbedReorderRoute`, `WidgetEmbedReorderRouteDeps`, `WidgetEmbedReorderInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/get-by-id` | `widgetGetRoute`, `WidgetGetResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/list` | `widgetListRoute`, `WidgetListRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/preview` | `parseWidgetPreviewBody`, `widgetPreviewRoute`, `WIDGET_PREVIEW_RESPONSE_HEADERS` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/region-bind` | `widgetRegionBindRoute`, `WidgetRegionBindRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/region-get` | `widgetRegionGetRoute`, `WidgetRegionGetRouteDeps`, `WidgetRegionPlacement` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/region-mutate-placements` | `parseWidgetRegionPlacements`, `widgetRegionMutatePlacementsRoute`, `WidgetRegionMutatePlacementsRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/regions-list` | `widgetRegionsListRoute`, `WidgetRegionsListRouteDeps`, `WidgetRegionsListResponse` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/trash` | `widgetTrashRoute`, `WidgetTrashRouteDeps` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/widgets/update` | `widgetUpdateRoute`, `WidgetUpdateInput` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/workspace/create` | `parseWorkspaceCreateBody`, `workspaceCreateRoute`, `workspaceCreateFailure` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/workspace/delete` | `deleteWorkspaceFailure`, `deleteWorkspaceUnlessBound`, `workspaceDeleteRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/workspace/deps` | `authorizeWorkspaceManage`, `workspaceRefusal`, `workspaceClientFacingRefusal` | universal | none yet |
| `@jini-ai/cms/admin-http/routes/workspace/get` | `workspaceGetRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/workspace/list` | `workspaceListRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/routes/workspace/update` | `parseWorkspaceUpdateBody`, `workspaceUpdateFailure`, `workspaceUpdateRoute` | universal | Tovu |
| `@jini-ai/cms/admin-http/sea-runtime` | `seaApi`, `isSeaRuntime`, `SeaApi` | node | Tovu |
| `@jini-ai/cms/asset-transfer/asset-destinations` | `requireAssetDestination`, `prepareAssetWrites`, `writeAssetFiles` | node | Tovu |
| `@jini-ai/cms/asset-transfer/copy-tool` | `buildFilesCopyAgentToolCatalog`, `buildFilesCopyRegistrations`, `filesCopyDerivedRisk` | node | Tovu |
| `@jini-ai/cms/change-sets/agent-tools` | `getChangeSetsAgentToolCatalog`, `CHANGE_SET_READ_PERMISSION`, `CHANGE_SET_REVERT_PERMISSION` | universal | none yet |
| `@jini-ai/cms/change-sets/tool-registrations` | `buildChangeSetsRegistrations`, `changeSetsDerivedRisk`, `toChangeSetView` | universal | Tovu |
| `@jini-ai/cms/comments/express` | `createCommentSubmitHandler`, `CommentSubmitResult`, `CommentSubmitRequired` | node | Tovu |
| `@jini-ai/cms/comments/site/builtin-provider` | `createBuiltinCommentsProvider`, `BUILTIN_COMMENTS_DEFINITION`, `BuiltinCommentsDeps` | universal | none yet |
| `@jini-ai/cms/comments/site/comment-targets` | `createCommentTargetLookup` | universal | Tovu |
| `@jini-ai/cms/comments/site/data-module-install` | `installCommentsDataModule`, `CommentsDataModuleDecl`, `DeclareCommentsDataModule` | node | Tovu |
| `@jini-ai/cms/comments/site/ip-hash-salt` | `resolveCommentsIpHashSalt`, `COMMENTS_IP_SALT_ENV_VAR`, `DEV_COMMENTS_IP_SALT` | node | Tovu |
| `@jini-ai/cms/comments/site/provider-selection` | `createCommentsSelectionStore`, `createCommentsCapability`, `ensureCommentsProviderDefinition` | universal | Tovu |
| `@jini-ai/cms/comments/site/public-markers` | `renderCommentsMarkers` | universal | Tovu |
| `@jini-ai/cms/comments/site/settings` | `ensureCommentsSettingDefinitions`, `getCommentsSettings`, `setCommentsSettings` | universal | Tovu |
| `@jini-ai/cms/comments/site/types` | `commentsDataModule`, `CommentsDataModuleProvenance` | universal | Tovu |
| `@jini-ai/cms/comments/sql` | `commentRepoFor`, `toLogEntry`, `toLogRow` | node | Tovu |
| `@jini-ai/cms/comments` | `createCommentHookRegistry`, `createCommentIngressPolicy`, `createCommentWriteService` | universal | Tovu |
| `@jini-ai/cms/content-duplication/agent-tools` | `buildContentDuplicationAgentToolCatalog` | universal | Tovu |
| `@jini-ai/cms/content-duplication/derive-available-name` | `deriveDuplicateName`, `deriveAvailableName`, `MAX_SUFFIX_ATTEMPTS` | universal | Tovu |
| `@jini-ai/cms/content-duplication/tool-registrations` | `buildContentDuplicationRegistrations`, `contributeContentDuplicationTools`, `ContentDuplicationToolDeps` | universal | Tovu |
| `@jini-ai/cms/content-types/site/publish-content` | `contributeContentTypePublish` | universal | Tovu |
| `@jini-ai/cms/content-types/sql` | `SqlContentTypeRepo`, `ContentTypeRevisionTableRow`, `ContentTypeTableRow` | node | Tovu, Jenzi |
| `@jini-ai/cms/core/commands` | `createRevertRegistry`, `executeCommand`, `assertEntityLive` | universal | Tovu |
| `@jini-ai/cms/core/days-remaining` | `daysRemaining` | universal | none yet |
| `@jini-ai/cms/core/tools` | `requireToolPermission`, `adaptLegacyAuthorize` | universal | none yet |
| `@jini-ai/cms/core/value-readers` | `str`, `arr`, `isObject` | universal | none yet |
| `@jini-ai/cms/entries/publish-ports` | `EntryPublishPorts` | universal | Tovu |
| `@jini-ai/cms/entries/site/contracts` | `isCollectionListLayout`, `COLLECTION_LIST_LAYOUTS`, `COLLECTION_LIST_FAQ_PAGE` | universal | Tovu |
| `@jini-ai/cms/entries/site/public-list` | `parseCollectionListConfig`, `isCollectionListLayout`, `humanizeFieldName` | universal | Tovu |
| `@jini-ai/cms/entries/site/publish-content` | `contributeCollectionEntryPublish` | universal | Tovu |
| `@jini-ai/cms/entries/site/system-content-types` | `SYSTEM_CONTENT_TYPES` | universal | Tovu |
| `@jini-ai/cms/entries/site/tool-registrations` | `buildEntriesRegistrations`, `entriesDerivedRisk`, `contributeEntriesTools` | universal | Tovu |
| `@jini-ai/cms/entries/site/unreadable-owner-entries-repair` | `isMismatchedOwnerEnvelope`, `removeMismatchedOwnerEntries`, `OwnerEntryRemovalVia` | universal | Tovu |
| `@jini-ai/cms/entries/sql` | `SqlEntryRepo` | node | Tovu, Jenzi |
| `@jini-ai/cms/forms/capability-card` | `createFormsCapabilityCard`, `FormsCapabilityCardHost` | universal | Tovu |
| `@jini-ai/cms/forms/destinations/connection-port` | `createCustomCredentialConnectionPort` | universal | Tovu |
| `@jini-ai/cms/forms/destinations/deliver` | `createFormDestinationDeliverer`, `ResolveRequestTarget` | universal | Tovu |
| `@jini-ai/cms/forms/destinations/key-store` | `resolveReceiverKey`, `receiverKeyLabel`, `listReceiverKeys` | universal | Tovu |
| `@jini-ai/cms/forms/destinations/port` | `createFormDestinationPort`, `FormDestinationPortDeps` | universal | Tovu |
| `@jini-ai/cms/forms/destinations/pull` | `formDestinationKey`, `pullFromFormDestination`, `FORM_PULL_REQUEST_TIMEOUT_MS` | universal | Tovu |
| `@jini-ai/cms/forms/destinations/rewrite-actions` | `assertSubmitUrl`, `rewriteFormActions`, `FormActionFile` | node | Tovu |
| `@jini-ai/cms/forms/destinations/select` | `selectFormReceiver`, `FORM_RECEIVER_AUTO`, `FORM_RECEIVER_NONE` | universal | none yet |
| `@jini-ai/cms/forms/email-sender` | `createFormsEmailSender`, `FormEmailAction`, `FormEmailActionInput` | universal | none yet |
| `@jini-ai/cms/forms/express` | `createFormSubmitHandler`, `FormSubmissionRedirectResult`, `FormSubmitResultCodec` | node | Tovu |
| `@jini-ai/cms/forms/field-length-caps` | `fieldMaxChars`, `capSubmissionFieldLengths`, `FORM_TEXT_MAX_CHARS` | universal | Tovu |
| `@jini-ai/cms/forms/form-controls` | `renderFormSuccessSlot`, `renderFormErrorSlot`, `injectFormAttemptTokens` | universal | Tovu |
| `@jini-ai/cms/forms/html-render` | `escapeFormHtml`, `renderHtmlFormBody`, `renderHtmlForm` | universal | Tovu |
| `@jini-ai/cms/forms/html` | `createFormAuthoring`, `decodeFormFields`, `encodeFormFields` | node | Tovu |
| `@jini-ai/cms/forms/portable-validation` | `resolvePortableFormField`, `isValidFormEmail`, `isSafeFieldPattern` | universal | none yet |
| `@jini-ai/cms/forms/result-flash` | `encodeFormFlashCookieValue`, `decodeFormFlashCookieValue`, `mergeFormFlashIntoResult` | universal | Tovu |
| `@jini-ai/cms/forms/result-html` | `injectFormSubmissionResultIntoHtml` | universal | none yet |
| `@jini-ai/cms/forms/result-query` | `encodeFormSubmissionResultQuery`, `clearFormSubmissionResultQueryParams`, `decodeFormSubmissionResultFromQuery` | universal | Tovu |
| `@jini-ai/cms/forms/site/analytics-provenance` | `FormAnalyticsProvenance` | universal | Tovu |
| `@jini-ai/cms/forms/site/form-destination-manifest` | `buildFormDestinationManifest`, `buildFormDeliveryForm`, `FormDestinationManifestForm` | node | Tovu |
| `@jini-ai/cms/forms/site/form-file-storage` | `createFormFileStorage`, `FormFileMediaOps`, `FormFileStorage` | node | Tovu |
| `@jini-ai/cms/forms/site/import-remote-submissions` | `FormDestinationPullReport`, `FormPullCounts`, `FormSubmissionsPullResult` | universal | Tovu |
| `@jini-ai/cms/forms/site/mail-outbox-readiness` | `formsMailOutboxReady` | universal | Tovu |
| `@jini-ai/cms/forms/site/protect-existing-files` | `protectExistingFormFiles` | universal | Tovu |
| `@jini-ai/cms/forms/site/publish-content` | `contributeFormPublish` | universal | Tovu |
| `@jini-ai/cms/forms/site/rate-limit-profile` | `FORMS_SUBMIT_PROFILE` | universal | Tovu |
| `@jini-ai/cms/forms/site/submission-ip-expiry-sweep` | `startSubmissionIpExpirySweep`, `assertSubmissionIpSweepInterval`, `SUBMISSION_IP_SWEEP_INTERVAL_MS` | node | Tovu |
| `@jini-ai/cms/forms/sql` | `createSubmissionIpRetentionRepo`, `createFormsTables`, `formDefinitionRepoFor` | node | Tovu, OM |
| `@jini-ai/cms/forms/submission-attempts` | `createSubmissionAttempts`, `submissionAttemptKey`, `FORM_ATTEMPT_FIELD` | universal | none yet |
| `@jini-ai/cms/forms/validation-messages` | `formValidationMessages`, `formDocumentLocale`, `FormValidationCopy` | universal | Tovu |
| `@jini-ai/cms/fs-files/agent-tools` | `getFsFilesAgentToolCatalog`, `FS_FILES_READ_PERMISSION`, `FS_WRITE_LIMITS` | universal | Tovu |
| `@jini-ai/cms/fs-files/custom-root-permission` | `registerFsFilesCustomRootPermissionGrants`, `FS_FILES_CUSTOM_ROOT_MANAGE_PERMISSION`, `FsFilesPermissionGrantRegistry` | universal | Tovu |
| `@jini-ai/cms/fs-files/custom-root-store` | `getCustomFsRootStatus`, `getCustomFsRoot`, `setCustomFsRoot` | node | Tovu |
| `@jini-ai/cms/fs-files/native-folder-picker` | `createNativeFolderPicker`, `folderChooserCommand`, `chosenFolderPath` | node | Tovu, Jenzi |
| `@jini-ai/cms/fs-files/tool-registrations` | `resolvePickedFolder`, `buildFsFilesRegistrations`, `fsFilesDerivedRisk` | node | Tovu |
| `@jini-ai/cms/fs-files/write-files` | `requirePickedFolder`, `inspectWriteTarget`, `prepareFileWrites` | node | Tovu |
| `@jini-ai/cms/html/document-marks` | `renderMarks`, `MARK_RENDERERS` | universal | none yet |
| `@jini-ai/cms/html/site/export-html-policy` | `exportHtml` | node | Tovu |
| `@jini-ai/cms/html/site/safe-url` | `safeImageSrc`, `extractYoutubeVideoId` | universal | Tovu |
| `@jini-ai/cms/html/site/slug` | `toSlug` | universal | Tovu, Jenzi |
| `@jini-ai/cms/html/site/source-edits` | `elements`, `editedHtml`, `attribute` | node | Tovu |
| `@jini-ai/cms/html/style-values` | `safeTextAlign`, `safeAspectRatio`, `safeCssColor` | universal | none yet |
| `@jini-ai/cms/html/text-layout` | `headingAnchorId`, `dedupeHeadingIds`, `styleForAlign` | universal | none yet |
| `@jini-ai/cms/listing/request-state` | `createListingRequestState`, `ListingBatchNotFoundError`, `ListingBatchResponse` | universal | none yet |
| `@jini-ai/cms/listing` | `parseListingBatchSize`, `readListingBatch`, `parseListingBatchPath` | universal | Tovu |
| `@jini-ai/cms/media/cover-image` | `resolveCoverImage`, `collectCoverMediaRefs`, `projectPostBody` | node | Tovu |
| `@jini-ai/cms/media/node` | `createFfmpegVideoFrameExtractor`, `createFfmpegVideoCodecProbe`, `createVideoExtractionLock` | node | Tovu, OM |
| `@jini-ai/cms/media/plugins/document-text/mammoth` | `createMammothDocumentTextExtractor` | node | Tovu |
| `@jini-ai/cms/media/plugins/document-text/unpdf` | `createUnpdfDocumentTextExtractor` | node | Tovu, OM, Jenzi |
| `@jini-ai/cms/media/publish-ports` | `MediaPublishPorts` | universal | none yet |
| `@jini-ai/cms/media/site-generation/agent-tools` | `buildMediaGenerationAgentToolCatalog`, `AgentToolDefinition` | universal | none yet |
| `@jini-ai/cms/media/site-generation/generation-credentials` | `resolveCredentialForProvider`, `resolveDefaultImageModel` | universal | none yet |
| `@jini-ai/cms/media/site-generation/media-provider-registry` | `parseMediaProvidersFile`, `loadMediaProviderRegistry`, `MediaProviderContributionShape` | node | Tovu |
| `@jini-ai/cms/media/site-generation/provider-credential-save` | `saveMediaProviderKey` | universal | none yet |
| `@jini-ai/cms/media/site-generation/providers-tools` | `buildMediaProviderRegistrations`, `mediaProvidersAgentToolCatalog`, `mediaProvidersDerivedRisk` | universal | Tovu |
| `@jini-ai/cms/media/site-import/agent-tools` | `buildMediaImportAgentToolCatalog`, `AgentToolDefinition`, `MediaImportAgentToolCatalogArgs` | universal | none yet |
| `@jini-ai/cms/media/site-import/tool-registrations` | `buildMediaImportRegistrations`, `isImportShapeRejection`, `withCallerSafeEgressRefusal` | node | none yet |
| `@jini-ai/cms/media/site-transform/image-ops` | `normalizeOutputs`, `inspectImage`, `encodeIco` | node | none yet |
| `@jini-ai/cms/media/site-transform/tool` | `buildImageTransformAgentToolCatalog`, `buildImageTransformRegistrations`, `imageTransformDerivedRisk` | node | Tovu |
| `@jini-ai/cms/media/site/access-evidence` | `createMediaAccessEvidence`, `AssetReferenceScan`, `AssetReferenceIndex` | universal | Tovu |
| `@jini-ai/cms/media/site/analytics` | `captureMediaUploaded` | universal | Tovu |
| `@jini-ai/cms/media/site/blob-write-bindings` | `createProcessBlobFence`, `createHostBlobWriteBindings`, `HostBlobWriteBindings` | universal | Tovu |
| `@jini-ai/cms/media/site/bootstrap` | `ensureCoreMediaTransform`, `CORE_PUBLIC_TRANSFORM_NAME` | node | Tovu |
| `@jini-ai/cms/media/site/chat-preview` | `withChatPreview`, `MEDIA_CHAT_PREVIEW_MAX_EDGE_PX` | node | Tovu |
| `@jini-ai/cms/media/site/content-type-resolution` | `resolveContentTypes`, `readRecordedContentType`, `ContentTypeDeps` | node | Tovu |
| `@jini-ai/cms/media/site/content-type-store` | `InMemoryMediaContentTypeStore`, `MediaContentTypeStorePort` | node | Tovu |
| `@jini-ai/cms/media/site/contracts` | `RemoveMediaFn`, `MediaPublicUrlDeps` | universal | Tovu |
| `@jini-ai/cms/media/site/derived-media-link` | `createDerivedMediaLink` | universal | Tovu |
| `@jini-ai/cms/media/site/document-archive` | `createDocumentArchiveReader`, `DocumentZipEntry`, `DocumentZipFile` | node | Tovu, OM |
| `@jini-ai/cms/media/site/duplicate-asset` | `duplicateMediaAsset`, `contributeMediaDuplicateHandlers`, `DeriveDuplicateName` | node | Tovu |
| `@jini-ai/cms/media/site/hydrate-blob-store-from-seed` | `hydrateBlobStoreFromSeed`, `HydrateBlobStoreFromSeedFailure`, `HydrateBlobStoreFromSeedStatus` | node | Tovu |
| `@jini-ai/cms/media/site/import-media-entity` | `importMediaEntity`, `restoreImportedMedia`, `ImportMediaEntityDeps` | node | none yet |
| `@jini-ai/cms/media/site/large-upload-routing` | `withLargeUploadRouting` | universal | Tovu |
| `@jini-ai/cms/media/site/library-save-attachment` | `buildLibrarySaveAttachmentTool`, `saveLibraryDocument` | node | Tovu |
| `@jini-ai/cms/media/site/list-pending-chat-attachments` | `buildListPendingChatAttachmentsTool`, `CHAT_LIST_PENDING_ATTACHMENTS_TOOL_ID`, `PendingChatAttachmentLookup` | universal | Tovu |
| `@jini-ai/cms/media/site/original-bytes` | `readStoredBytes` | node | Tovu |
| `@jini-ai/cms/media/site/promote-chat-attachment` | `resolveChatAttachmentBytes`, `buildPromoteChatAttachmentTool`, `MEDIA_PROMOTE_CHAT_ATTACHMENT_TOOL_ID` | node | Tovu |
| `@jini-ai/cms/media/site/provider-credential-batch` | `applyMediaProviderChanges`, `ApplyMediaProviderChangesRequired` | universal | Tovu |
| `@jini-ai/cms/media/site/provider-credential-contracts` | `MediaProviderCredentialRecord`, `MediaProviderCredentialReplacePlan`, `MediaProviderCredentialReplacePlanner` | universal | Tovu |
| `@jini-ai/cms/media/site/provider-credential-store.memory` | `InMemoryMediaProviderCredentialRepo` | universal | Tovu |
| `@jini-ai/cms/media/site/provider-credential-store` | `buildProviderUpsertRow`, `resolveMediaProviderCredential`, `getMediaProviderCredentials` | universal | Tovu |
| `@jini-ai/cms/media/site/provider-credential-vault` | `resolveMediaCredentialIds`, `mediaVaultScope`, `mediaProviderVault` | universal | Tovu |
| `@jini-ai/cms/media/site/public-path` | `resolveMediaCaptionsTrack`, `mediaUrlKey`, `mediaPublicPath` | node | Tovu |
| `@jini-ai/cms/media/site/public-urls` | `resolveMediaPublicUrls` | node | Tovu |
| `@jini-ai/cms/media/site/purge-media` | `purgeMedia` | node | Tovu |
| `@jini-ai/cms/media/site/rendition-access` | `createRenditionAccess`, `RenditionAccess` | universal | none yet |
| `@jini-ai/cms/media/site/upload-content-type` | `resolveUploadContentType`, `assertAllowedSniffedContentType` | node | Tovu, OM |
| `@jini-ai/cms/media/site/verify-published-media` | `verifyPublishedMedia` | node | none yet |
| `@jini-ai/cms/media/site/view-image-tool` | `buildMediaViewImageAgentToolCatalog`, `buildMediaViewImageRegistrations`, `mediaViewImageDerivedRisk` | node | Tovu |
| `@jini-ai/cms/media/site/view-video-tool` | `createMediaViewVideoCatalog`, `buildMediaViewVideoRegistrations`, `mediaViewVideoDerivedRisk` | universal | Tovu |
| `@jini-ai/cms/media/site/where-used` | `findMediaWhereUsed` | node | Tovu |
| `@jini-ai/cms/media/slug` | `isValidMediaSlugFormat` | universal | none yet |
| `@jini-ai/cms/navigation/dropdown` | `renderMenuToggle`, `injectMenuDropdownScript`, `MENU_DROPDOWN_SCRIPT` | universal | Tovu |
| `@jini-ai/cms/navigation/href` | `isAllowedHref`, `toAllowedHref`, `ALLOWED_HREF_SHAPES_DESCRIPTION` | universal | Tovu |
| `@jini-ai/cms/navigation/menu-render` | `renderWidgetMenu`, `menuLinkRelAttr` | universal | Tovu |
| `@jini-ai/cms/navigation/node` | `createNavMenuReadModel`, `createMenu`, `validateAndCloneTree` | node | Tovu |
| `@jini-ai/cms/navigation/publish-ports` | `MenuPublishPorts` | universal | none yet |
| `@jini-ai/cms/navigation/site/import-menu` | `importMenuEntity`, `ImportMenuEntityDeps`, `ImportMenuEntityInput` | universal | none yet |
| `@jini-ai/cms/navigation/site/menu-html-permission` | `MENU_RAW_HTML_PERMISSION` | universal | Tovu |
| `@jini-ai/cms/navigation/site/menu-trash-follow-ups` | `buildMenuTrashFollowUpHooks`, `MenuTrashLookup`, `MenuTrashFollowUpDeps` | universal | Tovu |
| `@jini-ai/cms/navigation/site/publish-content` | `contributeMenusPublish` | universal | Tovu |
| `@jini-ai/cms/navigation/site/repoint-menu-refs` | `repointMenuItems`, `menuHoldersReferencing`, `MenuRepointReplacement` | universal | none yet |
| `@jini-ai/cms/navigation/site/reverters` | `createMenuReverters`, `registerMenuReverters`, `MenuReverterDeps` | universal | Tovu |
| `@jini-ai/cms/navigation/site/trash-aware-memory-menu-repo` | `TrashAwareInMemoryMenuRepo`, `TrashableMenuRecord` | universal | Tovu |
| `@jini-ai/cms/navigation/site/trash-menu` | `trashMenu`, `RemoveMenuFn`, `TrashMenuInput` | universal | Tovu |
| `@jini-ai/cms/navigation/sql` | `SqlNavLocationBindingRepo`, `SqlMenuRepo`, `MenuTableRow` | node | Tovu |
| `@jini-ai/cms/navigation/types` | `NAV_MENU_CONTENT_TYPE`, `NAV_DOC_TYPE`, `NavEntryTarget` | universal | none yet |
| `@jini-ai/cms/pages/agent-tools` | `createPagesAgentToolCatalog` | universal | Tovu |
| `@jini-ai/cms/pages/authoring-html` | `requirePageAuthoringHtml` | node | none yet |
| `@jini-ai/cms/pages/hidden-until-script` | `findScriptRevealedContent`, `describeScriptRevealedContent`, `MAX_REVEAL_FINDINGS` | universal | none yet |
| `@jini-ai/cms/pages/html-change-recording` | `recordAssistantPageHtmlWrite`, `PageHtmlRecordingDeps` | universal | Tovu |
| `@jini-ai/cms/pages/html-document-store.memory` | `InMemoryPagesHtmlDocumentStore` | universal | Tovu |
| `@jini-ai/cms/pages/html-document-store` | `readPageEmbedWarnings`, `withPageWidgetIds`, `replacePageEntryRefs` | universal | Tovu |
| `@jini-ai/cms/pages/html-inverse` | `parsePageHtmlInverse`, `pageHtmlInverseOf`, `restoredEntryRefs` | universal | Tovu |
| `@jini-ai/cms/pages/html-reverter` | `createPageHtmlReverter`, `registerPageHtmlReverter` | universal | Tovu |
| `@jini-ai/cms/pages/tool-registrations` | `buildPagesRegistrations`, `pagesDerivedRisk`, `contributePagesTools` | node | Tovu |
| `@jini-ai/cms/posts/agent-hold` | `withoutHeldAgentSchedule`, `AgentHoldReader` | universal | Tovu |
| `@jini-ai/cms/posts/agent-tools` | `createPostAgentToolCatalog` | universal | Tovu |
| `@jini-ai/cms/posts/capability-card` | `createContentCapabilityCard`, `ContentCapabilityCardHost` | universal | Tovu |
| `@jini-ai/cms/posts/content-stats-tool` | `buildContentStatsRegistrations`, `contentStatsAgentToolCatalog`, `contentStatsDerivedRisk` | node | Tovu |
| `@jini-ai/cms/posts/email-template-store` | `emailTemplateStore`, `EmailTemplateDeps` | node | Tovu |
| `@jini-ai/cms/posts/expected-version` | `parseExpectedVersion`, `versionConflictEnvelope`, `EXPECTED_VERSION_REJECTION` | universal | Tovu |
| `@jini-ai/cms/posts/featured-image` | `resolveFeaturedImageRef`, `resolveFeaturedMediaIdForWrite`, `FeaturedImageDeps` | universal | Tovu |
| `@jini-ai/cms/posts/go-live-sweep` | `startPostGoLiveSweep`, `POST_GO_LIVE_SWEEP_INTERVAL_MS`, `POST_GO_LIVE_LOOKBACK_MS` | universal | Tovu |
| `@jini-ai/cms/posts/post-before-save` | `runBeforeSaveHook`, `mergeExt`, `withCoverPresentation` | universal | Tovu |
| `@jini-ai/cms/posts/post-create` | `createPost`, `CreatePostInput`, `PostAuthorAccountPort` | universal | Tovu |
| `@jini-ai/cms/posts/post-import` | `importPostEntity`, `ImportPostEntityDeps`, `ImportPostEntityInput` | universal | none yet |
| `@jini-ai/cms/posts/post-publish-ports` | `PostPublishPorts` | universal | none yet |
| `@jini-ai/cms/posts/post-read` | `createPublicPostReader`, `listAdminPosts`, `listPublishedPosts` | universal | Tovu |
| `@jini-ai/cms/posts/post-retire` | `retirePostForReplacement`, `RetirePostForReplacementInput`, `RetirePostForReplacementRequired` | universal | none yet |
| `@jini-ai/cms/posts/post-slugs` | `resolveCreateSlug`, `assertValidExplicitSlug`, `trashedSlugHolderOrConflict` | universal | Tovu |
| `@jini-ai/cms/posts/post-tool-delete` | `loadDeletablePost`, `assertFreshVersion` | universal | none yet |
| `@jini-ai/cms/posts/post-tool-duplicate` | `contributePostDuplicateHandlers` | universal | Tovu |
| `@jini-ai/cms/posts/post-tool-errors` | `isPostShapeRejection`, `POST_MODEL_FACING_ERRORS` | universal | none yet |
| `@jini-ai/cms/posts/post-tool-input` | `resolveFeaturedImageInput`, `requirePostKind`, `requirePostStatus` | universal | none yet |
| `@jini-ai/cms/posts/post-tool-list` | `clampPostListLimit`, `optionalPostListFields`, `matchesPostListFilters` | universal | none yet |
| `@jini-ai/cms/posts/post-tool-policy` | `createPostFeaturedImageRefusals`, `postDerivedRisk`, `assistantPostAttribution` | universal | Tovu |
| `@jini-ai/cms/posts/post-tool-schemas` | `featuredImageSchema`, `postIdSchema`, `POST_KIND_SCHEMA` | universal | Tovu |
| `@jini-ai/cms/posts/post-tool-update` | `parseUpdatePatch`, `assertPatchNotEmpty`, `isPartialPatch` | universal | none yet |
| `@jini-ai/cms/posts/post-tool-views` | `resolvePublicUrl`, `resolveAdminUrl`, `scheduleView` | universal | Tovu |
| `@jini-ai/cms/posts/post-trash` | `deletePost`, `restorePostForward`, `RemovePostFn` | universal | Tovu |
| `@jini-ai/cms/posts/post-update` | `updatePost`, `UpdatePostInput`, `UpdatePostDeps` | universal | Tovu |
| `@jini-ai/cms/posts/post-write-effects` | `appendPostRevision`, `assertExpectedVersion`, `versionConflictMessage` | universal | none yet |
| `@jini-ai/cms/posts/post-write-fields` | `resolveBodyFields`, `resolveUpdateBodyFields`, `isValidPostStatus` | universal | Tovu |
| `@jini-ai/cms/posts/post` | `isPublicPost`, `PostNotFoundError`, `PostValidationError` | universal | Tovu |
| `@jini-ai/cms/posts/preview-tool` | `buildPostPreviewRegistrations`, `createPostPreviewAgentToolCatalog`, `bindPostPreviewTools` | universal | Tovu |
| `@jini-ai/cms/posts/publish-content` | `toPublishableState`, `packedStateOf`, `contributePostPublish` | universal | Tovu |
| `@jini-ai/cms/posts/repo.memory` | `bindInMemoryPostRepo` | universal | Tovu |
| `@jini-ai/cms/posts/reverters` | `createPostReverters`, `createPostRevertRegistry`, `PostReverterDeps` | universal | Tovu |
| `@jini-ai/cms/posts/revision-thinning` | `createRevisionThinning` | universal | none yet |
| `@jini-ai/cms/posts/search-index.memory` | `InMemoryPostSearchIndex`, `PostSearchScratch` | universal | Tovu |
| `@jini-ai/cms/posts/search` | `toSearchTerms`, `extractPostPlainText`, `extractPostBodyPlainText` | universal | Tovu |
| `@jini-ai/cms/posts/slug` | `derivePostSlugBase`, `isAutomaticPostSlug`, `MAX_SLUG_LENGTH` | universal | Tovu |
| `@jini-ai/cms/posts/sql/repo.rows` | `toRecord`, `toRow`, `updatableColumns` | node | Tovu |
| `@jini-ai/cms/posts/sql/repo` | `bindPostRepoFor`, `SqlPostRepo`, `SqlPostRepoRuntime` | node | Tovu |
| `@jini-ai/cms/posts/sql/revision-refs` | `postRevisionRefProbes` | node | Tovu |
| `@jini-ai/cms/posts/sql/revision-thinning` | `bindRevisionThinning`, `revisionThinningApprovalHandler`, `thinningCard` | node | Tovu |
| `@jini-ai/cms/posts/sql` | `toPostSearchHit`, `postSearchFor`, `postSearchIndexFor` | node | Tovu |
| `@jini-ai/cms/posts/tiptap-block-schema` | `tiptapBlockNodeSchema`, `BLOCK_NODE_REF` | universal | Tovu |
| `@jini-ai/cms/posts/tiptap-text-schema` | `TIPTAP_MARK_SCHEMA`, `TIPTAP_TEXT_NODE_SCHEMA` | universal | Tovu |
| `@jini-ai/cms/presentation/document-shell` | `renderBareDocument`, `renderDocumentShell`, `DocumentAssets` | universal | Tovu |
| `@jini-ai/cms/presentation/html` | `markOffSiteLinksOpenInNewTab`, `isFullHtmlDocument`, `injectExtraHeadIntoStaticPage` | universal | Tovu |
| `@jini-ai/cms/presentation/page-head` | `foldPageHead`, `serializeHeadElements` | universal | none yet |
| `@jini-ai/cms/presentation/site/active-theme-id` | `resolveActiveThemeId`, `ActiveThemeIdResolutionDeps` | universal | Tovu |
| `@jini-ai/cms/presentation/sql` | `SqlPresentationSettingsRepo`, `PresentationSettingsTableRow`, `PresentationSqlRequired` | node | Tovu |
| `@jini-ai/cms/public-http/http/content/posts` | `toContentPostResponse` | universal | none yet |
| `@jini-ai/cms/public-http/http/shared/post` | `toHeadlessPost`, `toHeadlessContentPost` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/bare-page` | `renderBareEntryDocument`, `RenderBareEntryDocumentRequired` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/form-label-inspection` | `inspectFormLabels` | node | Tovu |
| `@jini-ai/cms/public-http/http/site/form-presentation-assets` | `formBaselineStyle`, `formRangeReadoutJs`, `formRangeReadoutScript` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/form-validation-i18n` | `formValidationCopy`, `formTransportFailureCopy`, `FORM_VALIDATION_COPY` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/member-auth-script` | `memberAuthStyle`, `memberAuthScript`, `injectMemberAuthScript` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render-context` | `SiteProduct`, `SiteRenderContext` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render-site` | `renderSite`, `RenderSiteRequired` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/blocks` | `renderBlockSeam`, `renderBlock`, `BlockRenderPorts` | node | Tovu |
| `@jini-ai/cms/public-http/http/site/render/components/entry-lists` | `entryList`, `productEntryList`, `productEntryContent` | node | Tovu |
| `@jini-ai/cms/public-http/http/site/render/components/layout` | `siteHeader`, `siteFooter`, `siteNav` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/components/marketing` | `hero`, `announcement`, `ctaBand` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/contact-form-widget` | `renderWidgetContactForm` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/content-html` | `createContentHtmlRenderer` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/doc/doc-nodes` | `renderNodes`, `renderDocNodeWith`, `EMPTY_INLINE_RESOLVED` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/doc/doc-render-contract` | `DocRenderClasses`, `DocNodeHost`, `DocNodeRenderDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/doc/media-ref` | `mediaNodeStyleOverride`, `tryRenderRefImage` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/doc/nodes-media` | `renderDocImage`, `renderDocMedia`, `renderDocYoutube` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/media-placeholder` | `mediaPlaceholder`, `PlaceholderClasses` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/media-playback-copy` | `MEDIA_PLAYBACK_COPY` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/page-body` | `renderHtmlPageBody` | node | Tovu |
| `@jini-ai/cms/public-http/http/site/render/post-body` | `shortDate`, `renderAssignedTermsBlock`, `renderPostBody` | node | Tovu |
| `@jini-ai/cms/public-http/http/site/render/template-render-data` | `buildTemplateRenderData`, `formatProductMoney`, `featuredImageView` | node | Tovu |
| `@jini-ai/cms/public-http/http/site/render/value-readers` | `str`, `arr`, `obj` | universal | Tovu |
| `@jini-ai/cms/public-http/http/site/render/widgets/media` | `renderWidgetMediaImage`, `renderMediaWidget` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/widgets/placeholder` | `renderWidgetPlaceholder`, `WIDGET_PLACEHOLDER_IR` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/widgets/post-content` | `readMediaTransformVersions`, `readMediaAssetMetadata`, `renderWidgetPostContent` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/widgets/social-entries` | `renderWidgetSocialLinks`, `renderWidgetEntrySummary`, `renderWidgetRecentEntries` | universal | none yet |
| `@jini-ai/cms/public-http/http/site/render/widgets/widget-render-contract` | `WidgetMediaHost`, `WidgetEntriesClasses`, `WidgetEntriesHost` | universal | Tovu |
| `@jini-ai/cms/public-http/middleware/canonical-site-host` | `isCanonicalSiteHostCandidate`, `canonicalSiteHostRedirectLocation` | node | Tovu |
| `@jini-ai/cms/public-http/middleware/public-page-security-headers` | `createPublicPageSecurityHeaderSet` | universal | Tovu |
| `@jini-ai/cms/public-http/middleware/render-theme-override` | `resolveRenderThemeId`, `setRequestRenderTheme`, `hasRequestRenderTheme` | universal | Tovu |
| `@jini-ai/cms/public-http/middleware/theme-asset-dirs` | `resolveThemeDirs` | node | Tovu |
| `@jini-ai/cms/public-http/middleware/theme-content-security-headers` | `themeAssetSecurityHeaderSet` | node | Tovu |
| `@jini-ai/cms/public-http/middleware/theme-page-preview` | `staticThemePagePreview`, `staticThemePartialPreview`, `liquidTemplateContextRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/middleware/theme-preview-refresh` | `createPreviewRevisionCache`, `runThemePreviewReload`, `freshThemePreviewHtml` | universal | Tovu |
| `@jini-ai/cms/public-http/middleware/theme-static-assets` | `trustedPreviewRevision`, `isRewritableCssPath`, `previewCss` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/agent-plugin-surfaces/export-files` | `createPluginExportFilesRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/agent-plugin-surfaces/files` | `createAdminSurfaceFilesRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/api-connections/oauth-callback` | `apiConnectionOAuthCallbackRoute`, `OAuthCallbackLimiter`, `ApiConnectionOAuthCallbackRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/content/posts/get-by-slug` | `contentPostGetRoute`, `ContentPostGetRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/external-mcp/oauth-callback-url` | `externalMcpOAuthCallbackUrl`, `EXTERNAL_MCP_OAUTH_CALLBACK_PATH` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/external-mcp/oauth-callback` | `externalMcpOAuthCallbackRoute`, `ExternalMcpOAuthCallbackRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/complete-sign-in` | `memberCompletionCredential`, `memberCompleteSignInRoute`, `MemberCompleteSignInRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/forgot-password` | `memberForgotPasswordRoute`, `MemberForgotPasswordRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/login-providers` | `memberLoginProvidersRoute`, `MemberLoginProvidersRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/me` | `memberMeRoute`, `MemberMeRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/oidc-callback` | `bindMemberOidcCallbackRoute`, `memberOidcCallbackRoute`, `completeMemberOidcRouteOutcome` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/oidc-start` | `memberOidcStartRoute`, `MemberOidcStartRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/oidc-verify-email` | `bindMemberOidcVerifyEmailRoute`, `memberOidcVerifyEmailRoute`, `verifyMemberOidcRouteOutcome` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/password-sign-in` | `memberPasswordSignInRoute`, `MemberPasswordSignInRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/reset-password` | `memberResetPasswordRoute`, `MemberResetPasswordRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/set-password` | `memberSetPasswordRoute`, `MemberSetPasswordRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/shared` | `memberJsonResponse`, `refuseMemberAuthError`, `memberStringBody` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/sign-in` | `memberSignInRequestRoute`, `MemberSignInRequestRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/sign-out` | `memberSignOutRoute`, `MemberSignOutRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/members/unlink-identity` | `bindMemberUnlinkIdentityRoute`, `memberUnlinkIdentityRoute`, `MemberLoginRefusalFor` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/ops/health` | `livenessRoute`, `healthRoute`, `healthzRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/plugin-contributions` | `createPluginRouteAuthPorts`, `registerPluginContributionRoutes`, `isPluginActivated` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/publish-trust/handshake` | `asChallengeResponse`, `publishTrustIdentityRoute`, `publishTrustChallengeRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/comments-submit` | `registerCommentsSubmitRoute`, `commentFormReturnTo`, `isSameOriginCommentPost` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/feed` | `feedRoute`, `FeedRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/llms` | `llmsTxtRoute`, `LlmsTxtRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/media-rendition` | `createPublicMediaHandlers`, `mediaRenditionRoute`, `mediaOriginalVideoRoute` | node | none yet |
| `@jini-ai/cms/public-http/routes/site/member-pages` | `makeMemberPagePost`, `createMemberPages`, `memberPageRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/extra-head` | `buildExtraHead` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/handlers/home` | `serveHomePage` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/handlers/marketing` | `resolveMarketingPageOrOverride`, `resolvePostAfterMarketingCheck` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/handlers/post-not-found` | `postNotFoundPage`, `classifySlugFailure`, `handlePostNotFoundOnSlugRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/handlers/post` | `withPageShellChoice`, `renderTemplateBranchIfEligible`, `renderBarePostPage` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/handlers/slug-routes` | `nestedPageRoute`, `serveNestedPage`, `serveSlugPage` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/handlers/virtual-page` | `renderVirtualPage` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/listing/listing-state` | `listingState` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/redirect-phase` | `tryRedirectPhase`, `RedirectPhaseRouting` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/render-context/collection-lists` | `resolveCollectionListsForRender`, `CollectionListsCollaborators`, `CollectionListsWarning` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/render-context/media-metadata` | `resolveMediaTransformVersionsForRender`, `resolveMediaAssetMetadataForRender`, `resolveFeaturedImageForRender` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/render-context/post-previews` | `resolvePostPreviewsForRender`, `PostPreviewsResult` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/render-context/static-menus` | `resolveMenuContent`, `resolveStaticMenusForIds`, `findStaticMenu` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/render-context/taxonomy` | `resolveAssignedTermsForRender`, `placeAfterCurrentContent` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/response` | `resolveVisitorPagePolicy`, `publicPageCache`, `finalizePublicPageHtml` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/static-tier` | `finishStaticTierDocument`, `missingStaticMenuIds`, `hasStaticThemeIndex` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/pages/template-render` | `renderTemplateDocument` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/product-checkout` | `appendProductCheckout`, `productCheckoutWhenReady`, `ProductCheckoutReadiness` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/products` | `resolveStorefrontProducts`, `resolveStorefrontProduct`, `storefrontProductsRoute` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/robots` | `robotsRoute`, `RobotsSeoDeps`, `RobotsRouteDeps` | universal | Tovu |
| `@jini-ai/cms/public-http/routes/site/seo-route-shared` | `servingOriginOf`, `withServingOrigin`, `textDocument` | universal | none yet |
| `@jini-ai/cms/public-http/routes/site/sitemap` | `sitemapRoute`, `SitemapRouteDeps` | universal | Tovu |
| `@jini-ai/cms/publish/content/agent-tools` | `publishContentAgentToolCatalog`, `PUBLISH_CONTENT_PUBLISH_TOOL_ID`, `PUBLISH_CONTENT_STATUS_TOOL_ID` | universal | Tovu |
| `@jini-ai/cms/publish/content/apply-failure` | `withRefusedItem`, `downgradedRow`, `downgradeOrRethrow` | universal | none yet |
| `@jini-ai/cms/publish/content/apply-report` | `applyPublishContentReport`, `ApplyReportHost` | node | Tovu |
| `@jini-ai/cms/publish/content/apply-retire` | `applyRetiringRow`, `ApplyRetireTarget`, `ApplyRetireRow` | universal | none yet |
| `@jini-ai/cms/publish/content/apply-row` | `applyOrdinaryRow`, `applyRetiringRow`, `checkExistence` | node | none yet |
| `@jini-ai/cms/publish/content/apply-run` | `runItemStates`, `saveRunRecord`, `currentChangeSetIds` | universal | Tovu |
| `@jini-ai/cms/publish/content/backstop-preview` | `buildBackstopPreview`, `BackstopPreview` | node | Tovu |
| `@jini-ai/cms/publish/content/backstop-refusal` | `BackstopRefusal`, `RawBackstopPolicy`, `RawFilePolicy` | universal | Tovu |
| `@jini-ai/cms/publish/content/backstop-service` | `createBackstopService`, `mayUseBackstop`, `BACKSTOP_FORBIDDEN` | universal | Tovu |
| `@jini-ai/cms/publish/content/baseline-repo` | `InMemoryPublishContentBaselineRepo`, `PublishContentBaselineRecord`, `PublishContentBaselineRepoPort` | universal | Tovu |
| `@jini-ai/cms/publish/content/composite-blob-source` | `createCompositePeerBlobSource`, `FileBlobUnavailableError`, `PeerBlobSource` | node | Tovu |
| `@jini-ai/cms/publish/content/connect-destination` | `connectAndRecordDestination`, `disconnectAndForgetDestination`, `GrantWriteResult` | universal | Tovu |
| `@jini-ai/cms/publish/content/content-hash` | `canonicalize`, `contentHash`, `CONTENT_HASH_VERSION` | node | Tovu |
| `@jini-ai/cms/publish/content/content-references` | `collectBodyReferences`, `collectPlacementReferences` | universal | Tovu |
| `@jini-ai/cms/publish/content/destination-credential` | `resolvePublishDestinationCredential`, `DestinationPeerRecord`, `DestinationPeerRepo` | universal | Tovu |
| `@jini-ai/cms/publish/content/disconnect-tool` | `createPublishContentDisconnectTools`, `catalog`, `derivedRisk` | universal | Tovu |
| `@jini-ai/cms/publish/content/execute-import` | `executePublishContentImport`, `RestorePointUnavailableError` | universal | Tovu |
| `@jini-ai/cms/publish/content/export-bundle` | `applyPublishScope`, `buildExportBundle`, `packAuthorizedEntities` | node | Tovu |
| `@jini-ai/cms/publish/content/file-tree-policy` | `resolveTreeRelativePath`, `isIgnoredTreeFileName`, `credentialBaseName` | universal | Tovu, Jenzi |
| `@jini-ai/cms/publish/content/gated-hooks` | `buildPublishContentImportHooks`, `requireActivePublishContentBundle`, `PublishContentBundleNotFoundError` | node | Tovu |
| `@jini-ai/cms/publish/content/idempotency` | `publishContentItemIdempotencyKey` | node | none yet |
| `@jini-ai/cms/publish/content/live-site-policy` | `canPublishToLive`, `PUBLISH_FROM_LIVE_SITE_CODE`, `PUBLISH_FROM_LIVE_SITE_ERROR` | universal | Tovu |
| `@jini-ai/cms/publish/content/media-references` | `collectMediaUrlKeys`, `collectMediaConfigKeys`, `collectPlacedWidgetMediaKeys` | universal | none yet |
| `@jini-ai/cms/publish/content/peer-registry` | `createPublishContentPeer`, `resolvePeerCredential`, `maskApiKey` | universal | Tovu |
| `@jini-ai/cms/publish/content/peer-transport-error` | `PublishContentPeerTransportError`, `PeerTransportErrorCode` | universal | none yet |
| `@jini-ai/cms/publish/content/peer-transport` | `createPeerTransport`, `PEER_REQUEST_TIMEOUT_MS`, `PUBLISH_CONTENT_PULL_MAX_BLOBS` | node | Tovu |
| `@jini-ai/cms/publish/content/peer-url` | `normalizePeerBaseUrl`, `peerUrl`, `peerHostname` | universal | Tovu |
| `@jini-ai/cms/publish/content/peers` | `PublishContentPeerNotFoundError`, `PublishContentPeerValidationError`, `PublishContentPeerDuplicateLabelError` | universal | Tovu |
| `@jini-ai/cms/publish/content/permissions` | `registerPublishContentPermissionGrants`, `PUBLISH_CONTENT_READ_PERMISSION`, `PUBLISH_CONTENT_APPLY_PERMISSION` | universal | Tovu |
| `@jini-ai/cms/publish/content/plan-rows` | `entityKey`, `entityDisplayLabel`, `packedEntityLabel` | universal | Tovu |
| `@jini-ai/cms/publish/content/planner` | `planImport`, `PlanImportDeps` | node | none yet |
| `@jini-ai/cms/publish/content/precheck-reasons` | `notWired`, `addressHeldByOther`, `addressHeldInTrash` | universal | none yet |
| `@jini-ai/cms/publish/content/publish-backstop-file` | `createRawFileSitePort`, `BackstopFilesystem` | node | Tovu |
| `@jini-ai/cms/publish/content/publish-ports` | `CmsPublishPorts` | universal | Tovu |
| `@jini-ai/cms/publish/content/publish-readiness` | `siteLabelFor`, `describePublishReadiness`, `PublishReadinessVerdict` | universal | Tovu |
| `@jini-ai/cms/publish/content/publish-tool` | `createPublishContentFromTool`, `PublishToolDeps`, `PublishToolUi` | universal | Tovu |
| `@jini-ai/cms/publish/content/pull` | `createPullAndStageFromPeer`, `PublishContentPullDeps`, `PublishContentPullHost` | node | Tovu |
| `@jini-ai/cms/publish/content/push-plan` | `createPlanPublishToPeer`, `PlanPublishToPeerHost`, `PlanPublishToPeerDeps` | node | Tovu |
| `@jini-ai/cms/publish/content/raw-file-contributor` | `createRawFileContributor`, `RawFileContributorConfig` | node | Tovu |
| `@jini-ai/cms/publish/content/raw-row-contributor` | `createRawRowContributor`, `rawRowId`, `RawRowContributorConfig` | node | Tovu |
| `@jini-ai/cms/publish/content/repo-handler` | `createRepoPublishHandler`, `applyRunActor`, `gatewayDeps` | node | Tovu |
| `@jini-ai/cms/publish/content/report-labels` | `labelPeerPlanRows`, `appendSkippedRowsToPeerPlan`, `tagTrashingRows` | universal | none yet |
| `@jini-ai/cms/publish/content/run-repo` | `getPublishContentRunStatus`, `InMemoryPublishContentRunRepo`, `PublishContentRunItemPhase` | universal | Tovu |
| `@jini-ai/cms/publish/content/seed-hash` | `createPublishContentSeedHash`, `NO_PUBLISH_CONTENT_SEED_HASH`, `PublishContentSeedHashFn` | universal | Tovu |
| `@jini-ai/cms/publish/content/sql/baseline-repo` | `SqlPublishContentBaselineRepo`, `PublishContentBaselineTables`, `PublishContentBaselinesTable` | node | Tovu |
| `@jini-ai/cms/publish/content/sql/raw-row-sqlite` | `createRawRowSqlitePort` | node | Tovu |
| `@jini-ai/cms/publish/content/tool-bindings` | `bindPublishContentTools` | universal | Tovu |
| `@jini-ai/cms/publish/content/tool-helpers` | `publishContentDerivedRisk`, `plainSentence`, `acceptedPullReport` | universal | Tovu |
| `@jini-ai/cms/publish/content/tool-metadata` | `toolMetadata` | universal | Tovu |
| `@jini-ai/cms/publish/content/tool-registrations` | `buildPublishContentRegistrations`, `requirePublishTrustProvisioning`, `contributePublishContentTools` | universal | Tovu |
| `@jini-ai/cms/publish/content/type-registry` | `createPublishContentTypeRegistry`, `publishTypePermissions`, `PublishContentCatalogConfigurationError` | universal | Tovu |
| `@jini-ai/cms/publish/content/ui/PublishContentReportRow` | `PublishContentReportRow` | browser | none yet |
| `@jini-ai/cms/publish/content/ui` | `applyPublishCriteria`, `parsePublishContentToolInput`, `definePublishSection` | universal | Tovu |
| `@jini-ai/cms/publish/transfer/blob-staging` | `isValidSha256Hex`, `sha256Hex`, `bytesMatchSha256` | node | Tovu |
| `@jini-ai/cms/publish/transfer/sql/backstop-audit-repo` | `createBackstopAuditSqlPort`, `BackstopAuditTables`, `BackstopAuditSqlKernel` | node | Tovu |
| `@jini-ai/cms/publish/transfer/sql/bundle-repo` | `SqlPublishContentBundleRepo`, `PublishContentBundleTables`, `PublishContentBundlesTable` | node | Tovu |
| `@jini-ai/cms/publish/transfer` | `createFileBlobIndex`, `computeBundleExpiry`, `isBundleActive` | universal | Tovu |
| `@jini-ai/cms/publish/trust/challenge` | `buildChallengeMessage`, `issuePublishChallenge`, `verifyChallengeResponse` | node | Tovu |
| `@jini-ai/cms/publish/trust/connect` | `connectDestination`, `disconnectDestination`, `PublishTrustConnectError` | node | Tovu |
| `@jini-ai/cms/publish/trust/grant` | `parsePublishTrustGrant`, `backstopGrantAllows`, `isBackstopEntityType` | universal | Tovu |
| `@jini-ai/cms/publish/trust/handshake-client` | `openPublishSession`, `fetchDestinationIdentity`, `PUBLISH_TRUST_HANDSHAKE_BASE` | node | Tovu |
| `@jini-ai/cms/publish/trust/handshake-error` | `PublishTrustHandshakeError`, `PublishTrustHandshakeFailure` | universal | Tovu |
| `@jini-ai/cms/publish/trust/keys` | `deriveInstallationId`, `publishPrincipalIdFor`, `derivePublishSigningKey` | node | Tovu |
| `@jini-ai/cms/publish/trust/provisioning-status` | `describePublishTrustState`, `describeConnection` | universal | none yet |
| `@jini-ai/cms/publish/trust/provisioning.node-io` | `nodeProvisioningFileIo` | node | Tovu |
| `@jini-ai/cms/publish/trust/provisioning` | `parseGrantDocument`, `resolvePublishTrust`, `createFileProvisioning` | universal | Tovu |
| `@jini-ai/cms/publish/trust/revocations.sql` | `publishTrustRevocationStoreFor`, `SqlPublishTrustRevocationStore`, `PublishTrustRevocationDatabase` | node | Tovu |
| `@jini-ai/cms/publish/trust/revocations` | `parseRevocationDocument`, `createInMemoryRevocations`, `isRevoked` | universal | Tovu |
| `@jini-ai/cms/publish/trust/session` | `mintPublishSession`, `verifyPublishSession`, `SESSION_TTL_MS` | node | Tovu |
| `@jini-ai/cms/react/fs-files/fs-files-api` | `createFsFilesApi` | universal | Tovu |
| `@jini-ai/cms/react/media/ExternalProvidersPanel` | `ExternalProvidersPanel` | browser | Tovu |
| `@jini-ai/cms/react/media/MediaEditDialog/MediaEditDialog` | `MediaEditDialog`, `MediaEditDialogProps` | browser | Tovu |
| `@jini-ai/cms/react/media/MediaLoadMore` | `MediaLoadMore` | browser | Tovu |
| `@jini-ai/cms/react/media/MediaPickerDialog/MediaPickerDialog.hooks` | `useMediaPickerItems`, `useMediaPickerDialog`, `acceptedMediaItems` | browser | Tovu |
| `@jini-ai/cms/react/media/MediaPickerDialog/MediaPickerDialog` | `MediaPickerDialog`, `MediaPickerDialogProps` | browser | Tovu |
| `@jini-ai/cms/react/media/chrome-playback-note` | `showsChromePlaybackNote`, `ChromePlaybackNote` | browser | Tovu |
| `@jini-ai/cms/react/media/hooks/use-grid-pages.hooks` | `useGridPages`, `GRID_PAGE_SIZE`, `MediaGridView` | browser | Tovu |
| `@jini-ai/cms/react/media/hooks/use-media-writes.hooks` | `useMediaWrites`, `MediaWritesDeps`, `MediaWrites` | browser | Tovu |
| `@jini-ai/cms/react/media/media-icons` | `PlaceholderIcon`, `EyeIcon`, `ExpandIcon` | browser | Tovu |
| `@jini-ai/cms/react/media/use-media-provider-catalog.hooks` | `useMediaProviderCatalog` | browser | Tovu |
| `@jini-ai/cms/react/media` | `useRemoteImageImport`, `RemoteImageImport`, `MediaImportPort` | browser | Tovu |
| `@jini-ai/cms/react/pages/PageExternalChangeBanner` | `PageExternalChangeBanner` | browser | Tovu |
| `@jini-ai/cms/react/pages/hooks/page-editor-save` | `applySavedPage`, `applyPartialSave`, `applySaveFailure` | universal | Tovu |
| `@jini-ai/cms/react/pages/hooks/use-preview-embed-ids.hooks` | `createPreviewEmbedIdsLoader`, `usePreviewEmbedIds`, `previewEmbedIdsPath` | browser | Tovu |
| `@jini-ai/cms/react/pages/page-editor-rules` | `pageEditorSurface`, `PageEditorView`, `PageEditorSurface` | universal | Tovu |
| `@jini-ai/cms/react/posts/PostCoverImage` | `PostCoverImage`, `PostCoverImageBindings`, `PostCoverImageProps` | browser | Tovu |
| `@jini-ai/cms/react/posts/editor/header/PostEditorActions` | `PostEditorActions` | browser | Tovu |
| `@jini-ai/cms/react/posts/editor/header/PostEditorHeader` | `PostEditorHeader` | browser | Tovu |
| `@jini-ai/cms/react/posts/editor/notices/PostEditorNotices` | `PostEditorNotices` | browser | Tovu |
| `@jini-ai/cms/react/posts/editor/notices/PostEditorSlugCollisionWarning` | `PostEditorSlugCollisionWarning` | browser | Tovu |
| `@jini-ai/cms/react/posts/editor/preview/PostPreviewFrame` | `PostPreviewFrame` | browser | none yet |
| `@jini-ai/cms/react/posts/editor/preview/PostPreview` | `PostPreview` | browser | Tovu |
| `@jini-ai/cms/react/posts/editor/view-bar/PostEditorViewBar` | `PostEditorViewBar` | browser | Tovu |
| `@jini-ai/cms/react/posts/hooks/post-editor-messages` | `formatSaveSuccessMessage`, `formatOutsideChangeMessage`, `formatSaveErrorMessage` | universal | Tovu |
| `@jini-ai/cms/react/posts/hooks/post-editor-save.rules` | `buildPostUpdatePatch`, `scheduleFieldsPatch`, `authorFieldsPatch` | universal | Tovu |
| `@jini-ai/cms/react/posts/hooks/post-editor-state.rules` | `resolveActivePostTheme`, `resolveEditorSlug`, `savedHideCoverImageInBody` | universal | Tovu |
| `@jini-ai/cms/react/posts/hooks/use-post-featured-image.hooks` | `usePostFeaturedImage`, `PostFeaturedImageController` | browser | Tovu |
| `@jini-ai/cms/react/posts/hooks/use-post-url-dialog.hooks` | `usePostUrlDialog`, `PostUrlEditorPort`, `PostUrlDialogController` | browser | Tovu |
| `@jini-ai/cms/react/posts/post-editor-input.rules` | `readFileAsDataUrl`, `droppedUri`, `overridesThemePageFromSelectValue` | universal | Tovu |
| `@jini-ai/cms/react/posts/post-editor-rules` | `buildPostAutosaveDraft`, `resolvePostPreviewBranches`, `postVersionConflictMessage` | universal | Tovu |
| `@jini-ai/cms/react/posts/posts-list-rules` | `buildPostRowMenuHandleMap`, `postRowMenuItems`, `POSTS_RESOURCE` | universal | Tovu |
| `@jini-ai/cms/react/publish-content/PublishContentDialog` | `bindPublishContentDialog`, `PublishContentDialog`, `PublishContentDialogProps` | browser | Tovu |
| `@jini-ai/cms/react/publish-content/PublishSectionButton` | `PublishSectionButton`, `PublishSectionButtonProps` | browser | Tovu |
| `@jini-ai/cms/react/publish-content/api/publish-content-api` | `createPublishContentApi` | universal | Tovu |
| `@jini-ai/cms/react/publish-content/criteria-publish-result` | `buildCriteriaPublishResult` | universal | none yet |
| `@jini-ai/cms/react/publish-content/hooks/publish-content-confirm.rules` | `overwriteTooltipFor`, `reportRowNote`, `reportRowPillClass` | universal | none yet |
| `@jini-ai/cms/react/publish-content/hooks/publish-content-port.hooks` | `PublishContentPort` | universal | Tovu |
| `@jini-ai/cms/react/publish-content/hooks/use-publish-content-confirm.hooks` | `usePublishContentConfirm`, `bindPublishContentConfirm`, `liveGapLinesFor` | browser | Tovu |
| `@jini-ai/cms/react/publish-content/publish-criteria-deep-link` | `takePublishCriteriaFromQuery` | browser | Tovu |
| `@jini-ai/cms/react/widgets/EmbedInsertControl/EmbedInsertControl.hooks` | `useEmbedInsertControl`, `createEmbedInsertControlTranslator`, `WidgetShortcutType` | browser | Tovu |
| `@jini-ai/cms/react/widgets/EmbedInsertControl/EmbedInsertControl` | `EmbedInsertControl`, `EmbedInsertControlState`, `EmbedInsertControlProps` | browser | Tovu |
| `@jini-ai/cms/react/widgets/WidgetConfigFields/HtmlAttributeRows` | `HtmlAttributeRows`, `HtmlAttributeRow`, `HtmlAttributeRowsController` | browser | Tovu |
| `@jini-ai/cms/react/widgets/WidgetConfigFields/MediaContentEditor.hooks` | `useMediaContentEditor`, `MediaItemRow`, `MediaContentEditorController` | browser | Tovu |
| `@jini-ai/cms/react/widgets/WidgetConfigFields/media-content-rules` | `readMediaContent`, `mediaLayoutsFor`, `layoutUsesColumns` | universal | none yet |
| `@jini-ai/cms/react/widgets/WidgetPickerDialog/WidgetPickerDialog.hooks` | `useExistingInstances`, `useWidgetPickerDraft`, `useWidgetPickerDialog` | browser | Tovu |
| `@jini-ai/cms/react/widgets/WidgetPickerDialog/WidgetPickerDialog` | `WidgetPickerDialog`, `WidgetAddControl`, `WidgetSelectionDialog` | browser | Tovu |
| `@jini-ai/cms/redirects/express` | `createRedirectMiddleware`, `RedirectMiddlewareContextError`, `RedirectMiddlewareResult` | node | none yet |
| `@jini-ai/cms/redirects/host-config` | `toNetlifyRedirects`, `toVercelRedirects`, `HostRedirectRequired` | universal | none yet |
| `@jini-ai/cms/redirects/publish-ports` | `RedirectPublishPorts` | universal | none yet |
| `@jini-ai/cms/redirects/site/phase-handler` | `registerRedirectsPhaseHandlers`, `RegisterRedirectsResolvePhase`, `RegisterRedirectsPhaseHandlersDeps` | universal | Tovu |
| `@jini-ai/cms/redirects/site/publish-content` | `redirectNaturalKey`, `contributeRedirectPublish`, `RedirectPublishRow` | universal | Tovu |
| `@jini-ai/cms/redirects/site/tool-registrations` | `buildRedirectsRegistrations`, `contributeRedirectsTools`, `RedirectsToolHostPolicy` | universal | Tovu |
| `@jini-ai/cms/redirects/spa` | `createSpaRedirectGuard`, `SpaRedirectRequired`, `SpaRedirectResult` | universal | none yet |
| `@jini-ai/cms/redirects/sql` | `redirectRepoFor`, `toRecord`, `toRow` | node | Tovu |
| `@jini-ai/cms/redirects` | `validatePattern`, `createRedirectResolver`, `registerRedirectHitOutboxHandler` | universal | Tovu |
| `@jini-ai/cms/routing/public-path` | `postPublicPath` | universal | Tovu |
| `@jini-ai/cms/routing/site/reserved-paths` | `checkSitePathname`, `checkSiteRelativeTarget`, `RESERVED_SEGMENTS` | universal | Tovu |
| `@jini-ai/cms/routing` | `createRouting`, `RouteResolutionError`, `CreateRoutingRequired` | universal | Tovu |
| `@jini-ai/cms/seo/content-analysis` | `analyzeContent`, `countSyllables`, `analyzeContentWithSiteSlug` | universal | none yet |
| `@jini-ai/cms/seo/content-analyzer-plugin/plugin` | `readMetaDescription`, `buildContentAnalyzerPatch`, `readAnalyzerDraft` | node | Tovu |
| `@jini-ai/cms/seo/cover-image` | `resolveSeoCoverImage`, `readCoverSeoOverrides`, `withCoverSeoDefaults` | node | none yet |
| `@jini-ai/cms/seo/dom` | `applyHeadElements` | browser | none yet |
| `@jini-ai/cms/seo/site/capability-card` | `capabilityCard` | universal | Tovu |
| `@jini-ai/cms/seo/site/page-head-contributor` | `createSeoPageHeadHook` | node | Tovu |
| `@jini-ai/cms/seo/site/settings` | `ensureSeoSettingDefinitions`, `isDefaultRobotsNoindexExplicitlySet`, `getSeoSettings` | universal | Tovu |
| `@jini-ai/cms/seo/site/tool-registrations` | `buildSeoRegistrations`, `contributeSeoTools`, `SeoToolDeps` | universal | Tovu |
| `@jini-ai/cms/seo` | `buildSeoToolRegistrations`, `resolveWorkspaceOrigin`, `resolveSeoImageDetails` | universal | Tovu |
| `@jini-ai/cms/settings/publish-ports` | `SettingPublishPorts` | universal | none yet |
| `@jini-ai/cms/settings/site/admin-interface` | `ensureAdminInterfaceSettingDefinitions`, `ADMIN_INTERFACE_NAMESPACE`, `HIDE_CHAT_FAB_WHILE_OPEN_KEY` | universal | Tovu |
| `@jini-ai/cms/settings/site/chart-provider` | `ensureChartProviderSetting` | universal | Tovu |
| `@jini-ai/cms/settings/site/chat-execution-write` | `isChatExecutionSetting`, `prepareChatExecutionWrite`, `CHAT_EXECUTION_KEYS` | universal | Tovu |
| `@jini-ai/cms/settings/site/form-delivery-write` | `guardedBindingsRepo`, `writeFormDeliveryBindings`, `FormDeliveryBindingsConflictError` | universal | Tovu |
| `@jini-ai/cms/settings/site/form-delivery` | `readFormsAutoPull`, `readFormDeliveryBindings`, `parseFormDeliveryBindings` | universal | Tovu |
| `@jini-ai/cms/settings/site/form-destination` | `readFormDestinationSetting`, `ensureFormDestinationSetting` | universal | Tovu |
| `@jini-ai/cms/settings/site/mail-provider` | `parseMailProviderSetting`, `readMailProviderSetting`, `readMailProviderSelection` | universal | Tovu |
| `@jini-ai/cms/settings/site/mail-sender` | `readMailSenderSetting`, `ensureMailSenderSettings`, `MAIL_SENDER_NAMESPACE` | universal | Tovu |
| `@jini-ai/cms/settings/site/publish-content` | `pointsAtThisComputer`, `contributeSiteSettingPublish`, `SiteSettingRow` | universal | Tovu |
| `@jini-ai/cms/settings/site/settings-confirm-write` | `settingsConfirmWrite`, `SettingsConfirmWriteCopy`, `SettingsConfirmCard` | universal | Tovu |
| `@jini-ai/cms/settings/site/site-timezone-fallback` | `createSiteTimeZoneFallbackReporter` | universal | Tovu |
| `@jini-ai/cms/settings/site/site-timezone` | `resolveSiteTimeZone`, `createSiteTimeZonePort`, `ensureSiteTimeZoneSettingDefinition` | universal | Tovu |
| `@jini-ai/cms/settings/site/site-title-preservation` | `SqlSiteTitlePreservationStore`, `SiteTitlePreservationStorePort`, `SiteTitlePreexistingWorkspaceRow` | node | Tovu |
| `@jini-ai/cms/settings/site/site-title-reporter` | `createSiteTitleFailureReporter`, `createSiteTitlePreservationSummaryReporter` | universal | Tovu |
| `@jini-ai/cms/settings/site/site-title-write` | `enforceSiteTitleWriteBounds`, `set`, `dedicatedSettingsWriters` | universal | Tovu |
| `@jini-ai/cms/settings/site/site-title` | `resolveSiteTitle`, `ensureSiteTitleSettingDefinition`, `normalizeSiteTitle` | universal | Tovu |
| `@jini-ai/cms/settings/site/tool-deps` | `ChatAgentInventoryPort`, `ValidateRuntimeSelectionPort`, `SettingsToolDeps` | universal | Tovu |
| `@jini-ai/cms/settings/site/ui-locales-tool` | `buildUiLocalesRegistrations`, `uiLocalesAgentToolCatalog`, `uiLocalesDerivedRisk` | universal | Tovu |
| `@jini-ai/cms/settings/site/visitor-tools-configure` | `parseVisitorToolsConfigure`, `visitorToolsNeedsApproval` | universal | none yet |
| `@jini-ai/cms/settings/site/visitor-tools-contract` | `VisitorToolsHostContract` | universal | Tovu |
| `@jini-ai/cms/settings/site/visitor-tools-registrations` | `buildVisitorToolsRegistrations`, `visitorToolsDerivedRisk`, `contributeVisitorTools` | universal | Tovu |
| `@jini-ai/cms/settings/site/visitor-tools-service` | `createVisitorToolsManagement`, `VisitorToolsServiceDeps` | universal | Tovu |
| `@jini-ai/cms/settings/site/visitor-tools-write` | `readVisitorToolsRevision`, `readVisitorToolsSnapshot`, `guardVisitorToolsRevision` | universal | Tovu |
| `@jini-ai/cms/settings` | `validateDefinitionInput`, `validateValueAgainstSchema`, `resolveDefinitionRaw` | universal | none yet |
| `@jini-ai/cms/site-inspection/agent-tools` | `createFetchPublishedPageInputSchema`, `createSiteInspectionAgentToolCatalog`, `AgentToolSideEffect` | universal | Tovu |
| `@jini-ai/cms/site-inspection/section-collector` | `resolveRequestedSections`, `authorizeAndCollectSection`, `collectInspectionSections` | universal | Tovu |
| `@jini-ai/cms/site-inspection/site-capabilities` | `buildSiteCapabilities`, `summarizeToolDescription`, `SITE_CAPABILITIES_SECTION_NAMES` | universal | Tovu |
| `@jini-ai/cms/site-inspection/site-profile` | `buildSiteProfile`, `SITE_PROFILE_SECTION_NAMES`, `SITE_PROFILE_SECTION_PERMISSIONS` | universal | Tovu |
| `@jini-ai/cms/site-inspection/tool-bindings` | `bindSiteInspectionTools` | universal | Tovu |
| `@jini-ai/cms/site-inspection/tool-registrations` | `buildSiteInspectionRegistrations`, `siteInspectionDerivedRisk` | universal | none yet |
| `@jini-ai/cms/site/keep-off-content-store` | `contentStore` | node | Tovu |
| `@jini-ai/cms/taxonomy/publish-ports` | `TaxonomyPublishPorts` | universal | Tovu |
| `@jini-ai/cms/taxonomy/render-entry` | `renderHtmlTaxonomy`, `HtmlTaxonomyTerm` | universal | none yet |
| `@jini-ai/cms/taxonomy/site/content-targets` | `createLiveCollectionTermPolicy`, `createContentTargetPorts`, `contentEditPermission` | universal | Tovu |
| `@jini-ai/cms/taxonomy/site/publish-content` | `contributeTaxonomyPublish`, `contributeTermPublish` | universal | Tovu |
| `@jini-ai/cms/taxonomy/site/publish-term-ids` | `readTermIds`, `withTermIds`, `prepareTermSync` | universal | Tovu |
| `@jini-ai/cms/taxonomy/site/tool-metadata` | `toolMetadata` | universal | Tovu |
| `@jini-ai/cms/taxonomy/sql` | `SqlEntryTermRepo`, `SqlTaxonomyRepo`, `SqlTaxonomyRevisionRepo` | node | Tovu |
| `@jini-ai/cms/themes/files/atomic-write` | `readThemeFileVersion`, `writeFileAtomically`, `ThemeFileWritePorts` | node | Tovu |
| `@jini-ai/cms/themes/files/moves` | `copyThemeFile`, `nextAvailableFileName`, `renameThemeFile` | node | Tovu |
| `@jini-ai/cms/themes/files/original-source` | `resolveThemeOriginalSource`, `isPackageShippedTheme`, `hasThemeOriginalLayoutMismatch` | node | Tovu |
| `@jini-ai/cms/themes/files/originals` | `themeFileDiffersFromOriginal`, `resetThemeFileToOriginal`, `ThemeOriginalFilePorts` | node | Tovu |
| `@jini-ai/cms/themes/files/read-content` | `selectThemeReadContent`, `pageThemeReadContent`, `ThemeReadSelection` | node | Tovu |
| `@jini-ai/cms/themes/files/reviewed-write` | `runReviewedThemeFileWrite`, `reviewedWriteScope`, `ThemeFileAddress` | node | Tovu |
| `@jini-ai/cms/themes/files/trash` | `createThemeTrashAdapter`, `locateThemeFolder`, `ThemeTrashPorts` | node | Tovu |
| `@jini-ai/cms/themes/layout` | `resolveThemeLayout`, `isPageFilePath`, `isPartialFilePath` | universal | Tovu |
| `@jini-ai/cms/themes/manifest-v2` | `validateManifestV2`, `ThemeValidationIssue` | universal | Tovu |
| `@jini-ai/cms/themes/preview/refresh` | `validatePreviewPath`, `readThemePreviewRefresh`, `createThemePreviewFeed` | node | Tovu |
| `@jini-ai/cms/themes/preview/roster` | `themeRosterFingerprint`, `syncThemeRoster` | node | Tovu |
| `@jini-ai/cms/themes/preview/watcher` | `createThemeWatcher`, `ThemeWatchPort` | node | Tovu |
| `@jini-ai/cms/themes/template-applicability` | `parseTemplateFor`, `applicableThemeTemplates`, `rejectTemplateFor` | universal | Tovu |
| `@jini-ai/cms/themes/theme-slots` | `DEFAULT_THEME_SLOTS` | universal | Tovu |
| `@jini-ai/cms/themes/token-aliases` | `themeTokenAliasDeclarations` | universal | Tovu |
| `@jini-ai/cms/trash/adapters/directory` | `createDirectoryTrashAdapter`, `unhideIfRemoveThrows`, `DirectoryTrashLocation` | node | Tovu |
| `@jini-ai/cms/trash/permanent/agent-tools` | `createPermanentDeleteSpecs`, `createPermanentDeleteAgentToolCatalog`, `PermanentDeleteSpecsArgs` | universal | Tovu, Jenzi |
| `@jini-ai/cms/trash/site/adapters/marker-sql` | `readVersion`, `lazyKernel`, `flipMarker` | node | Tovu |
| `@jini-ai/cms/trash/site/adapters/media` | `createMediaTrashAdapter`, `MEDIA_ENTITY_TYPE`, `MediaTrashAdapterDeps` | node | Tovu |
| `@jini-ai/cms/trash/site/adapters/member-credential-sql` | `createMemberTrashAdapter` | node | Tovu |
| `@jini-ai/cms/trash/site/adapters/member` | `createMemberTrashAdapter` | universal | none yet |
| `@jini-ai/cms/trash/site/adapters/plugin` | `PLUGIN_ENTITY_TYPE` | universal | Tovu |
| `@jini-ai/cms/trash/site/adapters/post` | `createPostTrashAdapter`, `POST_ENTITY_TYPE` | node | Tovu |
| `@jini-ai/cms/trash/site/adapters/redirect` | `createRedirectTrashAdapter`, `REDIRECT_ENTITY_TYPE` | node | Tovu |
| `@jini-ai/cms/trash/site/adapters/theme` | `THEME_ENTITY_TYPE` | universal | Tovu |
| `@jini-ai/cms/trash/site/directory-rollback-log` | `createDirectoryRollbackReporter` | universal | Tovu |
| `@jini-ai/cms/trash/site/move-to-trash` | `moveToTrash` | universal | Tovu |
| `@jini-ai/cms/trash/site/ports` | `RemoveEntity`, `TransactionRunner` | universal | Tovu |
| `@jini-ai/cms/trash/site/remove-without-blocker` | `removeEntityWithoutBlocker` | universal | Tovu |
| `@jini-ai/cms/trash/site/scheduler.node` | `createTrashScheduler` | node | Tovu |
| `@jini-ai/cms/trash/site/widget-removal` | `bindWidgetRemoval` | universal | Tovu |
| `@jini-ai/cms/trash/sql` | `readLiveSnapshot`, `createTableTrashAdapter`, `entryWhere` | node | Tovu |
| `@jini-ai/cms/trash/visibility` | `bindTrashVisibility`, `trashPermissionFor`, `mayActOnEntityType` | universal | Tovu |
| `@jini-ai/cms/webmcp/settings` | `ensureSettingsUiTabDefinitions`, `isPublishedWebMcpEnabled`, `PUBLISHED_WEBMCP_NAMESPACE` | universal | Tovu |
| `@jini-ai/cms/webmcp/webmcp-i18n` | `PUBLISHED_WEBMCP_CONFIRMATION` | universal | Tovu |
| `@jini-ai/cms/widgets/capability-card` | `createWidgetsCapabilityCard` | universal | Tovu |
| `@jini-ai/cms/widgets/content-markers` | `resolveHtmlFormatContentMarkers`, `MAX_CONTENT_EMBED_DEPTH`, `MAX_CONTENT_EMBED_FETCHES` | universal | Tovu |
| `@jini-ai/cms/widgets/date-label` | `resolveSiteTimeZoneSafely`, `normalizeTimeZone`, `formatDateLabel` | universal | Tovu |
| `@jini-ai/cms/widgets/document-markers` | `renderDocWithManagedMarkers` | universal | none yet |
| `@jini-ai/cms/widgets/html/gallery-render` | `renderGallery`, `GalleryImageRenderer` | universal | Tovu |
| `@jini-ai/cms/widgets/html/html-embeds` | `scanHtmlEmbeds`, `substituteHtmlEmbeds`, `MAX_HTML_EMBEDS_PER_PAGE` | node | none yet |
| `@jini-ai/cms/widgets/html/media-html` | `sanitizePageHtml`, `renderMediaRawHtml`, `MediaHtmlEvent` | node | Tovu |
| `@jini-ai/cms/widgets/html` | `resolveGalleryWidgetMedia`, `resolveHtmlPageEmbeds`, `validateServerWidgetFragment` | node | Tovu |
| `@jini-ai/cms/widgets/markers` | `parseEmbedMarkerConfig`, `parseMarkerAttributes`, `parseEmbedHtmlAttributes` | universal | Tovu, Jenzi |
| `@jini-ai/cms/widgets/media-attributes` | `resolveEmbedHtmlAttributes`, `omitKey`, `formatHtmlAttributes` | universal | Tovu |
| `@jini-ai/cms/widgets/media-tags` | `renderImageTag`, `renderVideoTag` | universal | Tovu |
| `@jini-ai/cms/widgets/page-embed-types` | `isPageEmbedType`, `PAGE_EMBED_TYPES`, `PageEmbedType` | universal | Tovu |
| `@jini-ai/cms/widgets/publish-ports` | `WidgetPublishPorts` | universal | Tovu |
| `@jini-ai/cms/widgets/resolvers` | `createGalleryWidgetResolver`, `createRecentEntriesResolver`, `createMenuResolver` | universal | Tovu |
| `@jini-ai/cms/widgets/site/declared-content-type-owners` | `declaredOwnerFor`, `DECLARED_CONTENT_TYPE_OWNERS` | universal | Tovu |
| `@jini-ai/cms/widgets/site/preview-render` | `resolveWidgetPreviewIr` | universal | Tovu |
| `@jini-ai/cms/widgets/site/publish-content` | `contributeWidgetPublish`, `contributeWidgetAreaPublish` | universal | Tovu |
| `@jini-ai/cms/widgets/sql` | `widgetRegionBindingRepoFor`, `entryRefsRepoFor`, `SqlWidgetRegionBindingRepo` | node | Tovu |
| `@jini-ai/cms/widgets` | `validateWidgetConfig`, `validateWidgetEmbedMutation`, `buildWidgetInstanceFieldsJson` | universal | Tovu |
| `@jini-ai/cms/workspace/site/repo.sqlite` | `SqliteWorkspaceRepo`, `WORKSPACE_TABLES` | node | Tovu |
| `@jini-ai/cms/workspace/site/tool-registrations` | `contributeWorkspaceTools` | universal | Tovu |
| `@jini-ai/cms/workspace/sql` | `workspaceRepoFor`, `SqlWorkspaceRepo`, `WorkspacesTable` | node | none yet |

</details>

### `@jini-ai/cms-forms` (1 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/cms-forms` | `validateFieldDescriptors`, `validateSubmissionPayload`, `buildFormsRateLimitKey` | universal | none yet |

</details>

### `@jini-ai/commerce` (9 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/commerce/catalog/sql` | `readCommerceDrain`, `commerceStorefrontFor`, `commercePriceProviderRefRepoFor` | node | none yet |
| `@jini-ai/commerce/checkout-browser` | `installCommerceCheckout`, `COMMERCE_CHECKOUT_SCRIPT`, `CommerceCheckoutBrowserRequired` | universal | Tovu |
| `@jini-ai/commerce/http/purchase` | `createOrderRoute`, `readOrderRoute`, `admitPurchase` | universal | Tovu |
| `@jini-ai/commerce/money` | `isCurrencyCode`, `exponentOf`, `normalizeCurrency` | universal | Tovu |
| `@jini-ai/commerce/payments/client` | `openCheckout`, `OpenCheckoutResult`, `ClientActionHandler` | universal | none yet |
| `@jini-ai/commerce/payments/kernel` | `createKernelProviderRegistry`, `createProviderContexts`, `applyPaymentEvidence` | node | Tovu |
| `@jini-ai/commerce/payments/ledger/sql` | `constraintKindOf`, `sqlPaymentsLedger`, `migrateCommercePayments` | node | Tovu |
| `@jini-ai/commerce/payments/testkit` | `createLipayFake`, `providerConformanceCases`, `lipayFakeContext` | node | none yet |
| `@jini-ai/commerce/payments/tools` | `buildPaymentsToolRegistrations`, `buildCommerceResolutionRegistrations`, `paymentsToolCatalog` | universal | Tovu |

</details>

### `@jini-ai/cookie-consent` (29 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/cookie-consent/banner.css` | asset | browser | none yet |
| `@jini-ai/cookie-consent/client.min.js` | side-effect module | browser | none yet |
| `@jini-ai/cookie-consent/client` | `bindBanner`, `createCookieConsent`, `browserPorts` | browser | none yet |
| `@jini-ai/cookie-consent/contract` | `CONSENT_COOKIE`, `REGION_COOKIE`, `STATE_EVENT` | universal | Tovu |
| `@jini-ai/cookie-consent/extensions.min.js` | side-effect module | browser | none yet |
| `@jini-ai/cookie-consent/node` | `readConsentReceiptStorage`, `createNodeConsentFiles`, `createConsentFileRecords` | node | Tovu, OM |
| `@jini-ai/cookie-consent/plugins` | `createPluginRegistry`, `parseConsentContributions`, `consentBridgeContribution` | universal | none yet |
| `@jini-ai/cookie-consent/policy` | `parseStored`, `validateScripts`, `effective` | universal | Tovu |
| `@jini-ai/cookie-consent/react` | `consentPreviewScale`, `ConsentBannerFields`, `ConsentLookFields` | browser | Tovu |
| `@jini-ai/cookie-consent/render` | `resolveCopy`, `renderBanner`, `safeHref` | universal | Tovu, OM |
| `@jini-ai/cookie-consent/server` | `readConsent`, `resolveRegion`, `handleReceipt` | universal | OM |
| `@jini-ai/cookie-consent/site/config` | `withSiteConsentDefaultCss`, `siteConsentLinkProblem`, `SITE_CONSENT_NAMESPACE` | universal | Tovu |
| `@jini-ai/cookie-consent/site/cookie-consent` | `siteBannerMode`, `toSiteCookieConsent`, `renderSiteConsentPreview` | universal | none yet |
| `@jini-ai/cookie-consent/site/document-assets` | `scriptsDeliveredWhenConsentOff`, `siteConsentDocumentAssets`, `siteConsentExportAssets` | universal | none yet |
| `@jini-ai/cookie-consent/site/document-state` | `createSiteConsentDocumentOwner`, `documentPolicy`, `briefPendingRead` | universal | none yet |
| `@jini-ai/cookie-consent/site/ensure-privacy-defaults` | `ensureSitePrivacyDefaults`, `PrivacyPageRow`, `PrivacyPageCreateInput` | universal | Tovu |
| `@jini-ai/cookie-consent/site/http` | `createSiteConsentHttp`, `readVisitorConsent`, `matchConsentPluginHttp` | universal | none yet |
| `@jini-ai/cookie-consent/site/pre-consent-cache` | `hasConsentGatedScripts`, `preConsentCacheControl`, `CACHE_CONTROL_PRE_CONSENT_TRACKING` | universal | Tovu |
| `@jini-ai/cookie-consent/site/privacy-page-template` | `privacyPageTemplate` | universal | none yet |
| `@jini-ai/cookie-consent/site/readiness` | `consentDeclarationReadiness`, `ConsentWarning`, `ConsentDeclarationEvidence` | node | none yet |
| `@jini-ai/cookie-consent/site/region-plugins` | `parseConsentContributions`, `toRegionResolvers`, `loadSiteRegionResolvers` | universal | Tovu |
| `@jini-ai/cookie-consent/site/request` | `readConsentRequest`, `consentRevisionToken`, `consentPagePath` | universal | Tovu |
| `@jini-ai/cookie-consent/site/revisions.repo` | `createSiteConsentStore` | node | Tovu |
| `@jini-ai/cookie-consent/site/revisions` | `SiteConsentConflict`, `SiteConsentRevision`, `SiteConsentState` | universal | Tovu |
| `@jini-ai/cookie-consent/site/service` | `createSiteConsentService`, `ConsentDeploymentRefusal`, `ConsentServicePorts` | node | Tovu |
| `@jini-ai/cookie-consent/site/settings` | `createSiteConsentReadiness`, `resolveSiteConsentActivation`, `createSiteConsentConfig` | universal | Tovu |
| `@jini-ai/cookie-consent/site/tool-registrations` | `buildConsentRegistrations`, `consentAgentToolCatalog`, `consentDerivedRisk` | node | Tovu |
| `@jini-ai/cookie-consent/site/validation` | `parseConsentConfig`, `consentConfigProblems` | universal | Tovu |
| `@jini-ai/cookie-consent` | `CONSENT_COOKIE`, `REGION_COOKIE`, `STATE_EVENT` | universal | Tovu |

</details>

### `@jini-ai/core` (280 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/core/admin-runtime` | `createControllerStore`, `describeApiError`, `hasPermission` | universal | Tovu, OM, Jenzi; Jini: admin, agent-plugins, chat, cms, integrations, mcp, ui, user-management |
| `@jini-ai/core/agent-handles` | `buildAgentListHandles`, `buildAgentListHandleMap`, `resolveHandleSelector` | universal | Tovu, OM, DIFM, Jenzi; Jini: admin, agentic, chat, cms, commerce, db, devops, integrations, mcp, plugins, ui, ui-kit, user-management, vibecoding |
| `@jini-ai/core/config/env-schema` | `defineEnvSchema`, `readEnv`, `EnvConfigError` | universal | Tovu |
| `@jini-ai/core/contracts/admin-module` | `defineAdminModule`, `adminPort`, `AdminPortToken` | universal | Tovu, OM; Jini: admin, user-management |
| `@jini-ai/core/contracts/agents/inventory` | `AgentInventoryOption`, `AgentInventorySummary` | universal | Tovu, DIFM; Jini: agent-runtime |
| `@jini-ai/core/contracts/agents/proxy-provider-kit` | `parseCommon`, `parseToolsProxyRequest`, `isRecord` | universal | Jini: daemon, provider-plugins |
| `@jini-ai/core/contracts/agents/proxy-provider` | `ProxyRunSharedOptions`, `ProxyRunContext`, `ProxyProviderRegistration` | universal | Jini: daemon, provider-plugins, server |
| `@jini-ai/core/contracts/agents/reply-length` | `replyLengthGuidance`, `DEFAULT_REPLY_LENGTH`, `REPLY_LENGTH_OPTIONS` | universal | OM; Jini: admin, cms, daemon |
| `@jini-ai/core/contracts/agents` | `resolveLiveChatCapability`, `personalMcpExplicitlyOff`, `shortAgentVersion` | universal | Tovu, OM, DIFM, Jenzi; Jini: admin, agent-runtime, chat, cms, daemon, mcp, provider-plugins, server |
| `@jini-ai/core/contracts/ai-trace` | `createAiTraceRecorder`, `createRecordingAiTraceSink`, `createFanOutAiTraceSink` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: analytics, daemon, provider-plugins, server |
| `@jini-ai/core/contracts/blob-gc` | `BlobIdentity`, `BlobPurgeReason`, `BlobFence` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/blob` | `StorageError`, `BlobFileMeta`, `BlobStorage` | universal | Jini: capability-providers, platform |
| `@jini-ai/core/contracts/capabilities` | `findCapability`, `findCapabilityInputError`, `availableCapabilities` | universal | Tovu, OM, Jenzi; Jini: admin, agentic, chat |
| `@jini-ai/core/contracts/cards` | `SurfaceCardUri`, `SurfaceCardApp`, `SurfaceCardDetail` | universal | Tovu, DIFM, Jenzi; Jini: agent-plugins, cms, cookie-consent, devops, integrations, mcp, ui, user-management |
| `@jini-ai/core/contracts/charts` | `ChartKind`, `ChartValue`, `ChartSpec` | universal | OM; Jini: agentic, provider-plugins, ui |
| `@jini-ai/core/contracts/content-types` | `humanizeFieldName`, `COLLECTION_DISPLAYABLE_FIELD_KINDS`, `IndexableFieldKind` | universal | Jini: admin, cms, plugins |
| `@jini-ai/core/contracts/credentials` | `PluginCredentialField`, `PluginCredentialCard`, `CredentialSetTokenHint` | universal | Tovu, DIFM; Jini: agent-plugins, devops, integrations, ui, user-management |
| `@jini-ai/core/contracts/desktop-zoom` | `ZoomDirection` | universal | Jini: desktop-host, ui |
| `@jini-ai/core/contracts/env` | `EnvValueType`, `EnvKind`, `HostEnvironment` | universal | none yet |
| `@jini-ai/core/contracts/events` | `RECORDED_ACTOR_KINDS`, `MutationActor`, `RecordedActorKind` | universal | Tovu, Jenzi; Jini: agent-plugins, agentic, analytics, cms, cms-forms, cookie-consent, db, devops, diagnostics, http-kit, infra, integrations, mcp, platform, search, user-management |
| `@jini-ai/core/contracts/execution` | `ExecutionMode`, `ApiProtocol`, `ProviderPresetKind` | universal | Tovu, OM, DIFM, Jenzi; Jini: admin, chat, ui |
| `@jini-ai/core/contracts/find-in-page` | `FindInPageResult` | universal | Jini: desktop-host, ui |
| `@jini-ai/core/contracts/forms` | `FORM_COLLECTION_CONTRACT`, `FormProviderSelection`, `FormCollectionCapabilities` | universal | Tovu; Jini: admin, cms, provider-plugins |
| `@jini-ai/core/contracts/headless/chart-providers` | `AdminChartProviderSnapshot` | universal | Tovu; Jini: chat |
| `@jini-ai/core/contracts/headless/chat-attachment` | `CHAT_ATTACHMENT_REF_PATTERN`, `ChatAttachmentRefusal`, `ChatAttachmentReadResult` | universal | Tovu; Jini: cms, daemon, plugins |
| `@jini-ai/core/contracts/headless/contracts` | `HeadlessThemeId`, `HeadlessEntryKind`, `AdminPost` | universal | Tovu; Jini: admin, cms |
| `@jini-ai/core/contracts/headless/form-delivery-status` | `FormDeliveryStatusRow`, `FormDeliveryStatusPort` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/headless/member-login` | `MEMBER_OIDC_PATH` | universal | Tovu |
| `@jini-ai/core/contracts/headless/operator-locale` | `OperatorLocaleDeps`, `GetEffectiveSetting` | universal | none yet |
| `@jini-ai/core/contracts/headless/plugin-export-catalog` | `PluginExportCatalogRow`, `PluginExportCatalogPort` | universal | Tovu; Jini: agent-plugins |
| `@jini-ai/core/contracts/headless/plugin-host` | `PluginLookupPort`, `PluginProvider`, `AgentPluginWorkspaceLayout` | universal | Tovu; Jini: agent-plugins, cms, devops |
| `@jini-ai/core/contracts/headless/plugin-install-source` | `createPluginInstallSourceSchema`, `InstallAttachmentReader`, `PluginInstallRequest` | universal | Tovu; Jini: agent-plugins, plugins |
| `@jini-ai/core/contracts/headless/site-cookie-consent` | `SiteCookieConsentDeps`, `ConsentPluginHttp`, `ConsentPluginContribution` | universal | Tovu; Jini: cookie-consent, devops |
| `@jini-ai/core/contracts/hosted-mcp` | `readExternalMcpOAuthFields`, `ExternalMcpTransport`, `ExternalMcpOAuthGrant` | universal | Tovu, Jenzi; Jini: admin, agent-plugins, cms, integrations, mcp |
| `@jini-ai/core/contracts/mail` | `validateEmailSourceTemplate`, `EmailSenderError`, `MAIL_CAPTURE_CLEAR_PERMISSION` | universal | Tovu; Jini: admin, agent-plugins, cms, devops, platform, user-management |
| `@jini-ai/core/contracts/oauth` | `OAuthGrantKind`, `OAuthClientAuthMethod`, `OAuthProviderDescriptor` | universal | Tovu; Jini: integrations, oauth, user-management |
| `@jini-ai/core/contracts/observability` | `createNoopObservabilityPort`, `isNoopObservabilityPort`, `RequestTrackingInput` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: analytics, cms, commerce, daemon, desktop-host, devops, diagnostics, http-kit, infra, mcp, plugins, provider-plugins, server, sidecar, ui, user-management |
| `@jini-ai/core/contracts/plugin-sdk` | `pluginProviderStartupGuidance`, `hasProviderAuthHeader`, `PluginProviderStartupError` | universal | Tovu, OM, Jenzi, Sanaa; Jini: cms, integrations, plugin-fixture-provider, plugins, provider-plugins |
| `@jini-ai/core/contracts/run-attempt` | `DurableAttemptStatus` | universal | Jini: daemon |
| `@jini-ai/core/contracts/runtime/command` | `planCmdShimInvocation`, `planCommandInvocation`, `CommandInvocation` | universal | Jini: platform |
| `@jini-ai/core/contracts/runtime/process` | `collectProcessTreePids`, `ProcessSnapshot`, `StopProcessesResult` | universal | Jini: platform |
| `@jini-ai/core/contracts/runtime/startup-timing` | `createStartupTrace`, `timeStartupWork`, `StartupPhase` | universal | Jini: agent-runtime |
| `@jini-ai/core/contracts/runtime/testing` | `fakeFileLock`, `fakeAtomicWriter`, `fakeProcessControl` | universal | none yet |
| `@jini-ai/core/contracts/runtime` | `createStartupTrace`, `readDoorCapability`, `omitEnvironmentKeys` | universal | Tovu, OM, Jenzi; Jini: agent-plugins, agent-runtime, daemon, devops, integrations, mcp, node-adapters, platform, plugins, server, sidecar |
| `@jini-ai/core/contracts/server/conformance` | `serverConformance`, `ConformanceRunner`, `ConformanceTarget` | universal | none yet |
| `@jini-ai/core/contracts/server/security-headers` | `addDeclaredHostsToPolicy`, `withDeclaredHosts`, `isDeclaredOrigin` | universal | Tovu; Jini: agent-plugins, cms, devops |
| `@jini-ai/core/contracts/server/testing` | `createRecordingOriginPolicy`, `createTestRouteHost`, `createInMemoryServer` | universal | none yet |
| `@jini-ai/core/contracts/server/verified-origin` | `createVerifiedOrigin`, `resolveConfiguredOrigin`, `formatVerifiedOrigin` | universal | Tovu; Jini: cms, db, devops, diagnostics, integrations, platform, user-management |
| `@jini-ai/core/contracts/server` | `createLocalSameOriginPolicy`, `createRouteTable`, `readQuery` | universal | Tovu, DIFM, Jenzi; Jini: agent-runtime, analytics, chat, cms, commerce, daemon, devops, http-kit, mcp, platform, provider-plugins, search, server, sidecar, user-management |
| `@jini-ai/core/contracts/site/admin-sites` | `AdminSiteListEntry`, `AdminSiteBinding`, `AdminLocalSiteState` | universal | Tovu; Jini: admin |
| `@jini-ai/core/contracts/site/admin-surfaces-connections` | `AdminSurfaceCallbackFieldKey`, `AdminSurfaceDeclaredConnection`, `AdminSurfaceConnectionAccount` | universal | Tovu; Jini: agent-plugins, integrations |
| `@jini-ai/core/contracts/site/agent-plugins-admin-surfaces` | `AdminSurfaceActionSchema`, `AgentPluginToolEffect`, `AdminSurfaceBootstrap` | universal | Tovu; Jini: admin, agent-plugins, integrations |
| `@jini-ai/core/contracts/site/agent-plugins-lifecycle` | `PluginManifestAuthor`, `AgentPluginExportMetadata`, `InstalledAgentPluginSkill` | universal | Tovu, Jenzi; Jini: agent-plugins, devops |
| `@jini-ai/core/contracts/site/agent-plugins-manifest` | `AgentPluginExportConsent`, `AgentPluginExportStaticMode`, `AgentPluginExportExternalHosts` | universal | Jini: agent-plugins, cms |
| `@jini-ai/core/contracts/site/agent-runtime` | `AgentFixIntent`, `AgentDiagnosticReason`, `AgentDiagnosticSeverity` | universal | Jini: admin, agent-runtime, cms |
| `@jini-ai/core/contracts/site/agentic-core` | `PublishedPageAction`, `PublishedPageElement`, `PagePublication` | universal | Tovu, DIFM; Jini: agentic, cms, plugins, user-management |
| `@jini-ai/core/contracts/site/agentic-dom` | `MAX_PAGE_SCREENSHOT_BYTES`, `PageNavigationInput`, `PageSelectionAcknowledgement` | universal | Tovu, OM, DIFM; Jini: agentic, canvas |
| `@jini-ai/core/contracts/site/agentic` | `AgentEntityTarget`, `AgentNavigationScreen`, `ResolvedPageEntity` | universal | Tovu, OM, DIFM; Jini: admin, agentic |
| `@jini-ai/core/contracts/site/analytics` | `HitKind`, `DeviceClass`, `UtmParams` | universal | Tovu; Jini: analytics |
| `@jini-ai/core/contracts/site/api-ai-assistant-api-types` | `SiteAssistantCredential`, `SiteAssistantCredentialPatch`, `AdminExecutionCredential` | universal | Tovu; Jini: admin, ui |
| `@jini-ai/core/contracts/site/api-connections-hosted-mcp` | `DeviceAuthorizationStore`, `ExternalMcpOAuthDeps`, `ExternalMcpOAuthService` | universal | Tovu; Jini: cms, integrations |
| `@jini-ai/core/contracts/site/api-security-api-types` | `AdminPublishCredentialProviderId`, `AdminPublishCredentialSummary`, `AdminPublishCredentialVerification` | universal | Jini: admin, cms, devops, integrations |
| `@jini-ai/core/contracts/site/approval-i18n` | `approvalText`, `APPROVAL_COPY` | universal | Tovu, OM; Jini: ui |
| `@jini-ai/core/contracts/site/asset-transfer-tool-ports` | `AssetTheme`, `AssetFile`, `OverwritePolicy` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/assistant-host-ports` | `ToolGapReadPort`, `ToolGapsToolDeps` | universal | Tovu; Jini: cms, diagnostics |
| `@jini-ai/core/contracts/site/assistant-mcp-services` | `ConversationToolApprovalKey`, `ConversationToolApprovalStore` | universal | Tovu; Jini: mcp |
| `@jini-ai/core/contracts/site/assistant-tool-contributions` | `DuplicateResourceHandler`, `DuplicateResourceHandlerContributor` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/chat-core` | `ToolResultMediaBlock`, `ToolResultInlineImage`, `ToolResultImageReference` | universal | Tovu, DIFM, Jenzi; Jini: admin, agent-door, chat, daemon |
| `@jini-ai/core/contracts/site/client-directives` | `ToolConfirmationDirective`, `UiSurfaceDirective`, `ClientDirective` | universal | Tovu |
| `@jini-ai/core/contracts/site/cms-admin-media` | `AdminMedia`, `MediaGridTab`, `MediaGridOrder` | universal | Tovu; Jini: admin, cms |
| `@jini-ai/core/contracts/site/cms-agent-plugins` | `AdminAgentPluginLifecycleDto`, `AdminAgentPluginDto`, `AdminAgentPluginRow` | universal | Tovu; Jini: admin, cms |
| `@jini-ai/core/contracts/site/cms-assistant` | `AssistantIdLabelDto`, `AssistantAgentModelDto`, `AssistantExecutionTabAgentDto` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/cms-core` | `PublicPostKind` | universal | Jini: cms, search |
| `@jini-ai/core/contracts/site/cms-external-mcp` | `ExternalMcpServerSummaryDto`, `ExternalMcpOwnedServerDto`, `ExternalMcpListEnvelope` | universal | Tovu; Jini: admin, cms, mcp |
| `@jini-ai/core/contracts/site/cms-forms` | `FORM_DELIVERY_LEDGER_CODES`, `FormDeliveryBinding`, `FormDeliveryErrorCode` | universal | Tovu; Jini: agent-plugins, cms, devops, integrations |
| `@jini-ai/core/contracts/site/cms-integrations` | `AdminWebhookDeliverySummary`, `AdminWebhookSubscriptionResponse`, `AdminWebhookDeliveryResponse` | universal | Tovu; Jini: admin, cms, integrations |
| `@jini-ai/core/contracts/site/cms-mail` | `AdminMailStatusBlockDto`, `AdminMailStatusDto`, `AdminMailTestSendOutcomeDto` | universal | Jini: admin, cms, user-management |
| `@jini-ai/core/contracts/site/cms-media` | `MEDIA_UPLOAD_TOO_LARGE`, `MediaStatus`, `MediaKind` | universal | Tovu; Jini: admin, agent-plugins, cms, integrations, platform, search |
| `@jini-ai/core/contracts/site/cms-menus` | `AdminMenuEntryTargetDto`, `AdminMenuTermTargetDto`, `AdminMenuUrlTargetDto` | universal | Jini: admin, cms |
| `@jini-ai/core/contracts/site/cms-plugins` | `AdminPluginSource`, `AdminPluginTier`, `AdminPluginStatus` | universal | Tovu, Jenzi; Jini: admin, agentic, cms, plugins |
| `@jini-ai/core/contracts/site/cms-publish-content` | `PublishContentOutcomeKindDto`, `PublishContentRetireTargetDto`, `PublishContentReferenceHolderDto` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/cms-recovery` | `AdminRecoveryCostClass`, `AdminDegradedBannerKind`, `AdminDegradedBannerActionKind` | universal | Jini: cms, db |
| `@jini-ai/core/contracts/site/cms-seo` | `AdminSeoRobotsRuleDto`, `AdminSeoSettingsDto`, `AdminSeoSettingsEnvelope` | universal | Jini: cms |
| `@jini-ai/core/contracts/site/cms-settings` | `AdminSettingValueDto`, `AdminSettingClearedDto`, `AdminSettingsResetDto` | universal | Jini: admin, cms |
| `@jini-ai/core/contracts/site/cms-sites` | `SitesHomeSetResponse`, `SiteTokenSignInPluginsResponse`, `SiteCreateResponse` | universal | Jini: cms |
| `@jini-ai/core/contracts/site/cms-system-deploy` | `DeploymentEnvVarStatus`, `DeploymentOverviewSnapshot`, `DockerfileSourceSnapshot` | universal | Tovu; Jini: admin, cms, devops |
| `@jini-ai/core/contracts/site/cms-trash` | `TrashActor`, `AdminTrashItemDto`, `AdminTrashPageDto` | universal | Tovu, Jenzi; Jini: admin, cms, user-management |
| `@jini-ai/core/contracts/site/cms-workspace` | `AdminWorkspaceResponse` | universal | Tovu; Jini: admin, cms |
| `@jini-ai/core/contracts/site/comments-providers` | `CommentStatus`, `CommentsSettings`, `CommentThreadScript` | universal | Tovu; Jini: admin, capability-providers, cms |
| `@jini-ai/core/contracts/site/commerce` | `CommercePaymentConfirmation`, `CommercePaymentProviderCapabilities`, `CommercePaymentProvider` | universal | Jini: commerce |
| `@jini-ai/core/contracts/site/composition-provider-config-source` | `ProviderPluginConfig`, `ProviderSettingsView`, `ProviderConfigSource` | universal | Tovu; Jini: plugins |
| `@jini-ai/core/contracts/site/content-editor-ports` | `EditorDraftPort`, `PageEditorPort`, `PostEditorPort` | universal | Tovu; Jini: admin, cms |
| `@jini-ai/core/contracts/site/contracts-resources` | `MemoryMetric`, `ResourceProcess` | universal | Tovu, OM, DIFM, Jenzi; Jini: desktop-host |
| `@jini-ai/core/contracts/site/cookie-consent-react` | `ConsentAppearanceView`, `ConsentSettingsView`, `ConsentFieldProblem` | universal | Jini: admin, cookie-consent |
| `@jini-ai/core/contracts/site/cookie-consent` | `ConsentAppearanceTokens`, `Optional`, `Category` | universal | Tovu; Jini: analytics, cms, cookie-consent, provider-plugins |
| `@jini-ai/core/contracts/site/core-commands` | `EntityReverter`, `RevertRegistry` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/core-consent-refusal` | `ConsentProblem` | universal | Tovu; Jini: cookie-consent |
| `@jini-ai/core/contracts/site/core-custom-credential-categories` | `CUSTOM_CREDENTIAL_CATEGORIES`, `CustomCredentialCategoryId` | universal | Tovu; Jini: admin, devops |
| `@jini-ai/core/contracts/site/core-public-page-security-headers` | `PublicThemeResources` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/core-run-events` | `RunAgentPayload`, `RunProtocolEventWire`, `TerminalOutcome` | universal | Tovu; Jini: chat |
| `@jini-ai/core/contracts/site/core-runtime-mode` | `RuntimeMode` | universal | Tovu; Jini: cms, platform |
| `@jini-ai/core/contracts/site/core-theme-slots` | `ThemeSlotDescriptor` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/credential-project-half` | `CredentialScope`, `CredentialProjectHalf` | universal | Jini: devops, integrations |
| `@jini-ai/core/contracts/site/custom-credential-publish-compatibility` | `PublishCompatibilityPort` | universal | Tovu |
| `@jini-ai/core/contracts/site/daemon-core-rpc` | `DaemonToolConsentSnapshot`, `DaemonCliConsentTarget`, `DaemonCliConsentAllow` | universal | Tovu; Jini: daemon |
| `@jini-ai/core/contracts/site/daemon-http` | `StoredAttachment`, `PendingAttachmentSummary`, `AttachmentClaim` | universal | Tovu; Jini: admin, chat, cms, daemon |
| `@jini-ai/core/contracts/site/daemon-surface-exchanges` | `AssistantSurfaceDeps`, `ChatDeleteSurfaceDeps`, `HumanConfirmSurfaceDeps` | universal | Tovu, DIFM, Jenzi; Jini: agent-plugins, cms, cookie-consent, daemon, db, devops, integrations, mcp, user-management |
| `@jini-ai/core/contracts/site/daemon-tool-audit` | `ToolExecutionPhase`, `ToolExecutionStatus`, `ToolAttemptPhase` | universal | Tovu, DIFM, Jenzi; Jini: admin, cms, daemon, diagnostics |
| `@jini-ai/core/contracts/site/daemon-tool-recovery` | `ToolFailureDiagnostic` | universal | Jini: cms, daemon, devops, integrations, mcp, user-management |
| `@jini-ai/core/contracts/site/daemon` | `ToolAccessChange`, `PrepareToolGuidance`, `AgentPluginGuidanceAttempt` | universal | Tovu, DIFM; Jini: agent-plugins, daemon, mcp |
| `@jini-ai/core/contracts/site/database-introspection` | `SchemaSnapshot`, `DriftStatus`, `DatabaseHealthSummary` | universal | Tovu; Jini: db |
| `@jini-ai/core/contracts/site/db-data-modules` | `PluginProvenance`, `ColumnType`, `PluginTier` | universal | Tovu; Jini: cms, db, devops, plugins, user-management |
| `@jini-ai/core/contracts/site/deployment-admin` | `StaticDeploymentDestination`, `DeployRunDestination`, `DeploymentDestination` | universal | Tovu; Jini: admin, cms, devops, integrations |
| `@jini-ai/core/contracts/site/dev-supervisor-dev-restart` | `DevRestartDecision`, `DevRestartPort` | universal | Tovu; Jini: user-management |
| `@jini-ai/core/contracts/site/devops-deploy` | `SiteUpdateAvailability`, `SiteUpdateLastAttempt`, `SiteUpdateStatusReply` | universal | Tovu; Jini: devops, platform |
| `@jini-ai/core/contracts/site/diagnostics-domain-dns` | `TlsStatus` | universal | Jini: diagnostics |
| `@jini-ai/core/contracts/site/diagnostics-observability` | `CaptureEvent`, `TrackerErrorContext`, `TrackerSpan` | universal | Tovu, OM; Jini: analytics, cms, devops, diagnostics, infra, user-management |
| `@jini-ai/core/contracts/site/events-outbox` | `EventEnvelope`, `OutboxDrainer`, `OutboxRetryPolicy` | universal | Tovu; Jini: cms, infra |
| `@jini-ai/core/contracts/site/export-run` | `ExportRunStatus`, `ExportRunCounts`, `ExportRunSnapshot` | universal | Jini: admin, devops |
| `@jini-ai/core/contracts/site/external-mcp-tool-ports` | `ExternalMcpToolDeps` | universal | Tovu; Jini: mcp |
| `@jini-ai/core/contracts/site/fs-durable-json` | `JsonFileRead`, `QuarantineNotice`, `FileLockOptions` | universal | Tovu; Jini: daemon, desktop-host, devops, platform |
| `@jini-ai/core/contracts/site/gated-mutations-ports` | `RestoreCapability`, `DbOpsPort` | universal | Tovu; Jini: db, devops |
| `@jini-ai/core/contracts/site/gated-results` | `GatedPlanResult`, `GatedConfirmResult` | universal | Tovu; Jini: admin, cms |
| `@jini-ai/core/contracts/site/headless-assistant-permanent-deletes-policy` | `ChatPermanentDeleteToolId`, `AssistantPermanentDeletesPolicy` | universal | Tovu; Jini: admin, cms |
| `@jini-ai/core/contracts/site/host-node` | `PluginIdentityExtension`, `BrowserProviderDeclaration`, `PluginTier` | universal | Tovu; Jini: admin, cms, devops, plugins |
| `@jini-ai/core/contracts/site/html-region-ports` | `ParsedRegion`, `ScannedRegion`, `HtmlTopLevelElement` | universal | Jini: canvas, cms, vibecoding |
| `@jini-ai/core/contracts/site/http-kit-rate-limit` | `RateLimitProfile`, `ClientIpSource` | universal | Tovu; Jini: cms, http-kit, integrations |
| `@jini-ai/core/contracts/site/http-kit-settings` | `SettingsErrorMapping` | universal | Jini: cms, http-kit |
| `@jini-ai/core/contracts/site/human-confirm` | `HumanConfirmSpec`, `HumanConfirmAlternative`, `HumanConfirmToolSteps` | universal | Tovu, DIFM, Jenzi; Jini: agent-plugins, cms, daemon, db, devops, integrations, mcp, plugins, ui, user-management |
| `@jini-ai/core/contracts/site/installed-skill` | `InstalledSkill` | universal | Jini: admin, agentic, cms |
| `@jini-ai/core/contracts/site/integrations-api-connections` | `ApiConnectionConnectStatus`, `ClientNamespaceFor` | universal | Tovu; Jini: agent-plugins, integrations |
| `@jini-ai/core/contracts/site/integrations-credentialed-http` | `CredentialSchemeRule`, `CredentialSchemeRegistry` | universal | Tovu; Jini: agent-plugins, devops, integrations |
| `@jini-ai/core/contracts/site/legacy-owner-store` | `LegacyOwnerStoreDestination`, `LegacyOwnerStoreSnapshot` | universal | Jini: platform, server |
| `@jini-ai/core/contracts/site/lifecycle-boot-lifecycle` | `ModuleLifecycleStatus`, `BootCriticality`, `BootModuleResult` | universal | Tovu |
| `@jini-ai/core/contracts/site/lifecycle-host-tools` | `ProviderSettingFieldProjection`, `ProviderStatusRow`, `ProviderStatusPorts` | universal | Tovu; Jini: agent-plugins |
| `@jini-ai/core/contracts/site/media-provider-contribution` | `MEDIA_PROVIDER_CONTRACT_ID`, `MediaRenderContext`, `MediaWireRequestInit` | universal | Jini: integrations, provider-plugins |
| `@jini-ai/core/contracts/site/media-providers-catalog` | `MediaProvider`, `MediaModel` | universal | Jini: cms, integrations |
| `@jini-ai/core/contracts/site/media-tool-ports` | `MediaToolUploadInput`, `MediaToolSummary`, `ImportedMediaView` | universal | Jini: cms |
| `@jini-ai/core/contracts/site/media-upload-limits` | `MEDIA_MAX_UPLOAD_BYTES` | universal | Tovu, OM; Jini: admin, cms |
| `@jini-ai/core/contracts/site/nav` | `AdminNavLinkAttributes`, `AdminNavEntry`, `AdminNavGroup` | universal | Tovu, DIFM; Jini: admin |
| `@jini-ai/core/contracts/site/oauth-callback-page` | `oauthCallbackPageResponse`, `OAUTH_CALLBACK_FAILURE_REASONS`, `OAuthCallbackFailureReason` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/packaging-electron` | `AsarHeaderNode`, `AsarMismatch`, `AsarVerification` | universal | Tovu; Jini: devops |
| `@jini-ai/core/contracts/site/page-html-store` | `PluginEmbedDiagnostic`, `PagesHtmlDocumentStoreScope`, `PagesHtmlDocumentStorePort` | universal | Tovu; Jini: agent-plugins, cms |
| `@jini-ai/core/contracts/site/platform-mail` | `MailActivityOutcome`, `MailActivityUse`, `MailActivityRecord` | universal | Tovu; Jini: admin, platform, user-management |
| `@jini-ai/core/contracts/site/platform-process` | `ProcessUsage`, `ProcessPrivateMemory` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: desktop-host, platform |
| `@jini-ai/core/contracts/site/platform-server-logs` | `ServerLogLevel`, `ServerLogSource`, `ServerLogMetadata` | universal | Tovu, Jenzi; Jini: admin, cms, diagnostics |
| `@jini-ai/core/contracts/site/platform-site-dir` | `InitSiteResult`, `CreateSiteResult`, `SiteCreationAllocation` | universal | Tovu; Jini: devops |
| `@jini-ai/core/contracts/site/plugins-host` | `PluginActivationRecord`, `PluginActivationRepoPort`, `ProviderKeyUsage` | universal | Tovu; Jini: admin, agent-plugins, cms, integrations, plugins, user-management |
| `@jini-ai/core/contracts/site/post-author` | `postAuthorForDisplay` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/post-kind` | `PostKind` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/post-revision-lock` | `postRevisionLockKey` | universal | Tovu |
| `@jini-ai/core/contracts/site/project-key-attachments` | `ProjectKeyTransaction`, `KeyAttachments`, `SiteGrantedVault` | universal | Tovu; Jini: integrations, user-management |
| `@jini-ai/core/contracts/site/protocol-mcp-ui` | `UIResourceUri`, `UIResourceMimeType`, `UIResourceContent` | universal | Tovu; Jini: daemon, devops |
| `@jini-ai/core/contracts/site/public-origin` | `resolvePublicOrigin` | universal | Tovu |
| `@jini-ai/core/contracts/site/publish-ports` | `PublishPorts` | universal | Jini: cms |
| `@jini-ai/core/contracts/site/recovery-operation-lock` | `OperationLockHandle`, `OperationLockError`, `AcquireOperationLockResult` | universal | Jini: db |
| `@jini-ai/core/contracts/site/recovery-reconcile-interrupted-migration` | `SiteServeStatus`, `SiteStatusPort` | universal | Tovu; Jini: db |
| `@jini-ai/core/contracts/site/request-facts` | `readRequestFacts`, `JINI_REQUEST_FACTS`, `RequestFacts` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/routines` | `Weekday`, `RoutineSchedule`, `RoutineRunSummary` | universal | Tovu; Jini: admin, daemon |
| `@jini-ai/core/contracts/site/search` | `SearchDocumentKey`, `SearchVisibility`, `SearchFieldValue` | universal | Tovu; Jini: search |
| `@jini-ai/core/contracts/site/secrets-credential-sets` | `VaultPutInput`, `VaultCopyInput`, `VaultRotateOptions` | universal | Jini: cms, db, devops, integrations, platform, user-management |
| `@jini-ai/core/contracts/site/secrets-credential-token` | `CredentialTokenHint`, `CredentialConnection` | universal | Tovu; Jini: admin, cms, db, devops, integrations, mcp, platform |
| `@jini-ai/core/contracts/site/seo-content-analysis` | `HeadingLevel`, `ContentBlock` | universal | Jini: cms |
| `@jini-ai/core/contracts/site/site-assistant-visitor-tools-management` | `VisitorToolMode`, `VisitorToolLimits`, `VisitorToolChoice` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/site-import-history` | `SiteImportSource`, `SiteImportStatus`, `SiteImportRecord` | universal | Tovu; Jini: cms, devops |
| `@jini-ai/core/contracts/site/site-key` | `AdminSiteKeyRuntimeMode`, `AdminSiteKeyState`, `AdminSiteKeyStatus` | universal | Tovu; Jini: admin, integrations |
| `@jini-ai/core/contracts/site/skill-install` | `SkillInstallPayload` | universal | Tovu, OM, Jenzi; Jini: admin, agentic, cms |
| `@jini-ai/core/contracts/site/skills-install` | `SkillUploadFile`, `SkillInstallInput` | universal | Jini: agentic |
| `@jini-ai/core/contracts/site/soft-delete` | `isTrashed` | universal | Tovu; Jini: cms |
| `@jini-ai/core/contracts/site/source-control-credentials` | `SourceControlProviderId`, `SourceControlConnectionInput`, `SourceControlCredentialSetRecord` | universal | Tovu; Jini: devops, integrations |
| `@jini-ai/core/contracts/site/strict-base64` | `isWellFormedBase64`, `decodeStrictBase64` | node | Jini: cms, daemon, theming |
| `@jini-ai/core/contracts/site/tool-metadata-approval-policy` | `ToolApprovalClass`, `ToolApprovalPolicy` | universal | Tovu; Jini: chat, cms |
| `@jini-ai/core/contracts/site/user-management-react` | `PasskeyOptions`, `AdminUser`, `AdminIdentityUser` | universal | Tovu, Jenzi; Jini: admin, user-management |
| `@jini-ai/core/contracts/site/user-management-server` | `LoginProviderPreset`, `LoginProvider`, `SessionTokenPort` | universal | Tovu; Jini: agent-plugins, user-management |
| `@jini-ai/core/contracts/site/user-management` | `PrincipalKind`, `PrincipalStatus`, `PrincipalRecord` | universal | Tovu; Jini: cms, platform, user-management |
| `@jini-ai/core/contracts/site/vault-context` | `authorizeScopedVaultContext` | universal | Tovu; Jini: db |
| `@jini-ai/core/contracts/site/vendor-credentials` | `VendorCredentialSetRecord`, `VendorCredentialSetRepoPort`, `VendorCredentialProjectScope` | universal | Tovu; Jini: devops, integrations |
| `@jini-ai/core/contracts/site/web-evidence-capture-budget` | `CaptureBudgetLimits` | universal | Jini: diagnostics |
| `@jini-ai/core/contracts/site/web-evidence-playwright` | `RoutedRequest`, `AbortReason`, `RoutedMethod` | universal | Jini: diagnostics |
| `@jini-ai/core/contracts/site/web-screenshot` | `PageCaptureViewport`, `PageCaptureRequest`, `PageCapture` | universal | Jini: diagnostics, integrations |
| `@jini-ai/core/contracts/site/widgets-html` | `PluginExportConsentCategory`, `PluginExportTemplate`, `PluginExportsPort` | universal | Jini: agent-plugins, cms |
| `@jini-ai/core/contracts/standing-draft` | `StandingDraftAutosaveInput`, `StandingDraftAutosaveSnapshot`, `ReadDraftRecoveryBasis` | universal | Jini: admin, cms, ui |
| `@jini-ai/core/contracts/storage` | `parseJsonOrUndef`, `toBool`, `isUniqueViolation` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: agent-runtime, canvas, chat, cms, commerce, daemon, db, devops, diagnostics, infra, integrations, mcp, platform, plugins, registry, search, server, user-management |
| `@jini-ai/core/contracts/tool-result-block` | `ToolResultContentBlock` | universal | Jini: agent-runtime, agentic, daemon, mcp |
| `@jini-ai/core/contracts/vault` | `isInVaultQueryScope`, `vaultGroupKey`, `assertVaultReplacement` | universal | Tovu, OM, DIFM, Jenzi; Jini: agent-plugins, cms, db, devops, integrations, mcp, oauth, platform, server, user-management |
| `@jini-ai/core/env/describe-env-for-diagnostics` | `describeEnvForDiagnostics` | universal | none yet |
| `@jini-ai/core/env/format-env-issue` | `formatEnvIssue` | universal | none yet |
| `@jini-ai/core/env/parse-env` | `parseEnv` | universal | none yet |
| `@jini-ai/core/errors/approved-cause` | `approveCause`, `isApprovedCause`, `ApprovedCause` | universal | none yet |
| `@jini-ai/core/errors/bindings` | `defineErrorScope`, `ErrorClass`, `ErrorText` | universal | DIFM |
| `@jini-ai/core/errors/catalog` | `createErrorCatalog`, `ErrorMatch`, `ErrorCatalog` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: mcp, server |
| `@jini-ai/core/errors/disclosure` | `discloseIncident`, `INCIDENT_CAUSE_SENTENCE`, `ErrorAudience` | universal | none yet |
| `@jini-ai/core/errors/error-id` | `mintToolErrorId` | universal | Tovu, OM, DIFM, Jenzi; Jini: cms, http-kit, mcp, server |
| `@jini-ai/core/errors/idioms` | `readTrackerValue`, `startTrackedLifecycle`, `runInTracker` | universal | Tovu, OM, DIFM, Jenzi; Jini: admin, agent-plugins, agent-runtime, agentic, analytics, canvas, chat, cms, commerce, cookie-consent, daemon, db, desktop-host, devops, diagnostics, file-processor, http-kit, infra, integrations, mcp, oauth, platform, plugins, provider-plugins, registry, server, sidecar, theming, ui, user-management, voice |
| `@jini-ai/core/errors/reporter` | `createErrorReporter`, `startOperation`, `runTracedOperation` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: admin, agent-plugins, agent-runtime, agentic, capability-providers, chat, cms, commerce, daemon, desktop-host, devops, diagnostics, http-kit, mcp, plugins, server, sidecar, ui, user-management, voice |
| `@jini-ai/core/errors/route-refusal` | `rejectRoute`, `RouteRefusalError` | universal | Tovu, Jenzi; Jini: cms, http-kit, mcp, user-management |
| `@jini-ai/core/errors/sentences` | `defineErrorSentences`, `isErrorCodeToken`, `interpolateSentence` | universal | DIFM; Jini: server |
| `@jini-ai/core/errors/testing` | `createRecordingLogger`, `createRecordingObservability`, `createSequenceIds` | universal | none yet |
| `@jini-ai/core/host-read-vocabulary` | `resolveHostReadText`, `resolveHostReadRefs`, `hostReadRef` | universal | Jini: cms |
| `@jini-ai/core/keyset-cursor` | `encodeKeysetCursor`, `decodeKeysetCursor`, `KeysetPosition` | universal | Jini: cms, db |
| `@jini-ai/core/list-page` | `parseListPageRequest`, `encodeListCursor`, `decodeListCursor` | universal | Jini: chat, cms, daemon, rn-app-modules, user-management |
| `@jini-ai/core/native-approval-memory` | `createNativeApprovalMemory` | universal | Tovu |
| `@jini-ai/core/net/public-dns-vocabulary` | `DomainDnsInputError`, `DNS_TYPES`, `DnsRecordType` | universal | Jini: devops, diagnostics |
| `@jini-ai/core/net` | `expandIpv6`, `classifyAddressLiteral`, `isLoopbackApiHost` | universal | Tovu, OM; Jini: agent-runtime, cli, commerce, cookie-consent, daemon, devops, http-kit, integrations, mcp, platform, registry, ui, voice |
| `@jini-ai/core/operator-locale` | `resolveOperatorLocale` | universal | Tovu, Jenzi; Jini: cms, devops, mcp |
| `@jini-ai/core/optimistic-concurrency` | `parseExpectedVersion`, `applyInternalChange`, `requireExpectedVersion` | universal | Tovu, Jenzi; Jini: admin, agent-plugins, cms, integrations, mcp, platform, rn-app-modules, user-management |
| `@jini-ai/core/optional-peer` | `loadOptionalPeer` | universal | Jini: capability-providers, cms, integrations, server, ui, user-management |
| `@jini-ai/core/origin-validation` | `parseExactOrigin`, `parseHostHeader`, `httpOriginOf` | universal | Jini: agent-runtime, http-kit |
| `@jini-ai/core/plugin-directory` | `validatePluginIdentity`, `readPluginIdentity`, `createPluginLookupFacade` | universal | Tovu; Jini: agent-plugins, plugin-catalog, plugins |
| `@jini-ai/core/primitives/trim-chars` | `trimCharsEnd`, `trimCharsStart`, `trimChars` | universal | Jini: cms |
| `@jini-ai/core/records` | `parseSchemaV1Document`, `isRecord`, `isNonArrayRecord` | universal | Tovu, OM; Jini: admin, agent-runtime, agentic, analytics, canvas, chat, cms, daemon, devops, infra, integrations, mcp, platform, plugins, registry, search, ui, user-management |
| `@jini-ai/core/redaction` | `redactSecrets`, `redactSecretsWithCounts`, `redactValue` | universal | OM, Sanaa; Jini: agent-runtime, diagnostics, provider-plugins |
| `@jini-ai/core/registration-kit` | `readToolLimit`, `buildDomainRegistrations`, `isRecord` | universal | Jenzi; Jini: cms, daemon, vibecoding |
| `@jini-ai/core/scheduled-publish` | `currentIso`, `isScheduledAt`, `postDisplayDateIso` | universal | Tovu; Jini: cms |
| `@jini-ai/core/settings` | `validateDefinitionInput`, `validateValueAgainstSchema`, `resolveDefinitionRaw` | universal | Tovu, Jenzi; Jini: admin, agent-plugins, agent-runtime, analytics, cms, commerce, cookie-consent, db, devops, diagnostics, http-kit, platform, rn-app-modules, search, user-management |
| `@jini-ai/core/tool-access-change` | `ToolAccessLoweringError`, `NotifyToolAccessChanged` | universal | Tovu, Jenzi; Jini: agent-plugins, mcp, plugins |
| `@jini-ai/core/tool-catalog-memory` | `createMemoryCatalog`, `createSearchEnricher`, `SearchEnricher` | universal | Tovu, OM, DIFM, Jenzi; Jini: mcp, registry |
| `@jini-ai/core/tool-command-validation` | `createCommandValidation`, `buildCommandRecovery`, `scopeNestedSchemaRefs` | universal | OM, Jenzi; Jini: agent-plugins, cms, daemon, mcp |
| `@jini-ai/core/tool-exposure` | `createToolNameMap`, `createToolExposure`, `ToolExposureError` | universal | Jini: agent-runtime, daemon, mcp |
| `@jini-ai/core/tool-input-errors` | `ToolInputError`, `ToolInputNormalizationError` | universal | Jini: cms, integrations |
| `@jini-ai/core/tool-metadata/agent-pause` | `createResumeAgentWorkMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/agent-plugins` | `createAgentPluginsToolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/analytics` | `toolMetadata` | universal | Tovu; Jini: analytics |
| `@jini-ai/core/tool-metadata/change-sets` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/comments` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/commerce` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/consent` | `toolMetadata` | universal | Tovu; Jini: cookie-consent |
| `@jini-ai/core/tool-metadata/content-duplication` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/content-types` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/custom-credentials` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/database-transfer` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/database` | `toolMetadata` | universal | Tovu; Jini: db |
| `@jini-ai/core/tool-metadata/deploy-ops` | `createDeployOpsToolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/deployments` | `toolMetadata` | universal | Tovu; Jini: devops |
| `@jini-ai/core/tool-metadata/domain-dns` | `toolMetadata` | universal | Tovu; Jini: devops |
| `@jini-ai/core/tool-metadata/email-templates` | `toolMetadata` | universal | Tovu; Jini: platform |
| `@jini-ai/core/tool-metadata/entries` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/external-mcp` | `toolMetadata` | universal | Tovu; Jini: mcp |
| `@jini-ai/core/tool-metadata/files-copy` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/forms` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/frontend-control` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/fs-files` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/identity` | `toolMetadata` | universal | Tovu; Jini: user-management |
| `@jini-ai/core/tool-metadata/image-transform` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/mail-status` | `toolMetadata` | universal | Tovu; Jini: user-management |
| `@jini-ai/core/tool-metadata/media-generation` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/media-import` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/media-video-conversion` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/media` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/members` | `toolMetadata` | universal | Tovu; Jini: user-management |
| `@jini-ai/core/tool-metadata/navigation` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/newsletter` | `toolMetadata` | universal | Tovu; Jini: user-management |
| `@jini-ai/core/tool-metadata/observability` | `toolMetadata` | universal | Tovu; Jini: diagnostics |
| `@jini-ai/core/tool-metadata/pages` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/permanent-delete` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/plugin-runtime` | `createPluginRuntimeToolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/post` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/recovery` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/redirects` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/routines` | `toolMetadata`, `ROUTINE_TOOL_IDS` | universal | Tovu |
| `@jini-ai/core/tool-metadata/search` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/seo` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/server-logs` | `toolMetadata` | universal | Tovu; Jini: diagnostics |
| `@jini-ai/core/tool-metadata/settings` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/site-backup` | `createSiteBackupToolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/site-evidence` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/site-guide` | `createSiteGuideToolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/site-inspection` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-metadata/site-update` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/sites` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/skills` | `toolMetadata` | universal | Tovu; Jini: agentic |
| `@jini-ai/core/tool-metadata/source-control` | `toolMetadata` | universal | Tovu; Jini: devops |
| `@jini-ai/core/tool-metadata/trash` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/visitor-tools` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/web-screenshot` | `toolMetadata` | universal | Tovu; Jini: diagnostics |
| `@jini-ai/core/tool-metadata/web` | `toolMetadata` | universal | Tovu; Jini: platform |
| `@jini-ai/core/tool-metadata/webhooks` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/widgets` | `toolMetadata` | universal | Tovu |
| `@jini-ai/core/tool-metadata/workspace` | `toolMetadata` | universal | Tovu; Jini: cms |
| `@jini-ai/core/tool-permissions` | `requireToolPermission`, `adaptLegacyAuthorize`, `ForbiddenError` | universal | Jini: cms |

</details>

### `@jini-ai/daemon` (23 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/daemon/byok-meta-tool-result` | `resolveDelegatedInput`, `err`, `ok` | universal | Tovu, Jenzi |
| `@jini-ai/daemon/chat-settings` | `createChatSettingsSnapshot`, `createChatSettingsGetRegistration`, `ChatSettingsSnapshot` | node | Tovu |
| `@jini-ai/daemon/conversation-references` | `createConversationReferences`, `createInMemoryReferenceGrantStore`, `buildConversationReferenceTools` | universal | none yet |
| `@jini-ai/daemon/core-rpc-schema` | `createDaemonCoreRequestSchema`, `daemonToolConsentSnapshot`, `DaemonCoreParseIssue` | universal | Tovu |
| `@jini-ai/daemon/daemon-call-context` | `parseDaemonCallContext`, `runWithDaemonCallContext`, `readDaemonCallContext` | node | Tovu |
| `@jini-ai/daemon/exclusive-run-lease` | `createExclusiveRunLease`, `ExclusiveRunLeaseAcquisition`, `ExclusiveRunLease` | universal | Tovu |
| `@jini-ai/daemon/host/store/json` | `createJsonConversationStore`, `JsonConversationFilePort`, `ConversationIdPort` | node | Tovu, Jenzi |
| `@jini-ai/daemon/host/store/sql` | `createSqliteConversationStore`, `SQLITE_CONVERSATION_LEDGER_TABLE`, `SQLITE_CONVERSATION_MIGRATIONS` | node | none yet |
| `@jini-ai/daemon/host/store/sqlite` | `createSqliteConversationStore`, `SQLITE_CONVERSATION_LEDGER_TABLE`, `SQLITE_CONVERSATION_MIGRATIONS` | node | none yet |
| `@jini-ai/daemon/host` | `createRunToolViews`, `createAssistantHost`, `buildReviewQueueTools` | node | Tovu, DIFM, Jenzi; Jini: agent-door |
| `@jini-ai/daemon/live-chat/node` | `openMailbox`, `createMailboxInbox`, `createSqlitePeerTurnStore` | node | Jini: mcp, server |
| `@jini-ai/daemon/ports/agent-runtime` | `AgentStreamHandler`, `AgentStreamSink`, `RunHomeSeams` | node | Tovu; Jini: server |
| `@jini-ai/daemon/ports/process` | `ProcessSpawnPort` | node | none yet |
| `@jini-ai/daemon/ports/runtime` | `AgentExecutorRuntimePorts` | node | Tovu, OM; Jini: server |
| `@jini-ai/daemon/routines/sql` | `createSqliteRoutineStore`, `migrateJiniRoutines`, `pinnedChecksum` | node | none yet |
| `@jini-ai/daemon/routines/sqlite` | `createSqliteRoutineStore`, `migrateJiniRoutines`, `pinnedChecksum` | node | Tovu |
| `@jini-ai/daemon/run-start-decisions` | `resolveStoredSessionId`, `agentReceivesImageAttachments`, `durableAttemptOwnsAnswer` | universal | Tovu, Jenzi, Sanaa |
| `@jini-ai/daemon/store/agent-sessions/sql` | `createAgentSessionStoreForKernel`, `AgentSessionDatabase` | node | none yet |
| `@jini-ai/daemon/store/event-log/sql` | `createKernelSqliteEventLog`, `createSqliteEventLog`, `openSqliteEventLog` | node | none yet |
| `@jini-ai/daemon/surface-exchanges/chat-delete-grant` | `requireChatDeleteGrant` | universal | Tovu |
| `@jini-ai/daemon/surface-exchanges/human-confirm` | `requireHumanConfirm`, `requireAccessApprover`, `notConfirmedResult` | universal | Tovu, DIFM, Jenzi |
| `@jini-ai/daemon/surface-exchanges/site-assistant-confirm` | `siteAssistantConfirmRoute`, `SITE_ASSISTANT_CONFIRM_PATH`, `SiteAssistantConfirmDeps` | universal | Tovu |
| `@jini-ai/daemon/tool-recovery` | `readToolErrorId`, `createAssistantToolExecutor`, `issueToolFailureDiagnostic` | node | Tovu |

</details>

### `@jini-ai/db` (17 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/db/data-modules` | `declareDataModule`, `isIncompletePhase`, `ensureMigrationJournal` | node | Tovu |
| `@jini-ai/db/events` | `outboxEventValues`, `SqlChangeSetRepo`, `SqlOutboxAdapter` | node | Tovu, Jenzi |
| `@jini-ai/db/gated-mutations` | `SqlTokenStore`, `TokenStoreSqlRequired`, `TokenStoreTables` | node | Tovu |
| `@jini-ai/db/owner-store` | `ownerStoreMigrations`, `ownerStoreDdl`, `ownerStoreMigration` | node | Tovu |
| `@jini-ai/db/postgres` | `parseInt8`, `pgTypesFor`, `PG_OID` | node | none yet |
| `@jini-ai/db/react/recovery/Recovery` | `Recovery`, `RecoveryProps` | browser | Tovu |
| `@jini-ai/db/recovery/*` | files under this path | node | Tovu |
| `@jini-ai/db/recovery` | `resolveDeepLinkContext`, `createRestorePoint`, `resolveDegradedBanner` | node | Tovu |
| `@jini-ai/db/secrets-vault` | `SqlSecretsVaultRepo`, `SecretsVaultTable`, `SecretsVaultDatabase` | node | Tovu, DIFM, Jenzi |
| `@jini-ai/db/settings` | `SqlSettingsRepo`, `SettingsTables`, `SettingsSqlRequired` | node | Tovu, Jenzi |
| `@jini-ai/db/site/repo.memory` | `InMemoryDatabaseLedgerRepo`, `InMemoryRestorePointsRepo`, `InMemorySiteStatusRepo` | node | Tovu |
| `@jini-ai/db/site/tool-registrations` | `buildDatabaseRegistrations`, `databaseDerivedRisk`, `contributeDatabaseTools` | node | Tovu |
| `@jini-ai/db/testing/pg-fixture` | `createPgFixture`, `PsqlResult`, `PgFixtureOptions` | node | none yet |
| `@jini-ai/db/transfer/confirmation-ui` | `formatSnapshotTime`, `describeTransferApproval`, `DATABASE_TRANSFER_RUN_TOOL_ID` | node | Tovu |
| `@jini-ai/db/transfer/destination-store` | `authorizeDestinationVaultContext`, `DestinationUnreadableError`, `SealedDatabaseDestinationStore` | node | Tovu |
| `@jini-ai/db/verified-origin` | `registerConfiguredOrigin`, `SqlOriginSettingRepo`, `OriginSqlOptional` | node | Tovu |
| `@jini-ai/db/watermark/kernel` | `readKernelWatermark`, `kernelStampWatermark`, `reconcileMirror` | node | Tovu |

</details>

### `@jini-ai/desktop-host` (26 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/desktop-host/app-version` | `createAppVersionLoader`, `createUpdateCheck`, `AppVersionBridge` | universal | Tovu |
| `@jini-ai/desktop-host/bridge-testing` | `createMockJiniHost`, `installMockJiniHost` | universal | none yet |
| `@jini-ai/desktop-host/bridge` | `openHostExternalUrl`, `openHostPath`, `isJiniHostBridge` | universal | none yet |
| `@jini-ai/desktop-host/electron/handoff` | `registerHandoffForwarding`, `HandoffWindow`, `HandoffChannels` | desktop | Tovu |
| `@jini-ai/desktop-host/electron/memory-sampler` | `readDesktopMemory`, `groupMemoryMetric`, `PrivateMemorySampler` | desktop | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/desktop-host/electron/partitions` | `readClaimsStrict`, `createHolderRegistry`, `readHoldersStrict` | desktop | Tovu |
| `@jini-ai/desktop-host/electron/preferences` | `readPreferenceSettings`, `readPreferenceValue`, `registerPreferenceIpc` | desktop | Tovu |
| `@jini-ai/desktop-host/electron/preload` | `createPreloadSubscriber`, `PreloadIpcHandler`, `PreloadIpcListenerPort` | desktop | Tovu |
| `@jini-ai/desktop-host/electron/selftest` | `createSelftestTracker`, `SelftestCallbacks`, `SelftestTracker` | desktop | Tovu |
| `@jini-ai/desktop-host/electron/session-bootstrap` | `exchangeSessionJson`, `exchangeSessionRequest`, `hasSessionCookie` | desktop | Tovu |
| `@jini-ai/desktop-host/electron/webview` | `WebviewDidFailLoadDetail`, `WebviewDidNavigateDetail`, `WebviewDidNavigateInPageDetail` | desktop | Tovu |
| `@jini-ai/desktop-host/electron/windows` | `createAppWindowRecovery`, `createAppWindow`, `applyDockIcon` | desktop | Tovu, DIFM, Jenzi, Sanaa |
| `@jini-ai/desktop-host/render-bridge` | `startRenderBridge`, `renderBridgeFromEnv`, `RENDER_BRIDGE_URL_ENV` | node | Tovu |
| `@jini-ai/desktop-host/shell/auto-update-controller` | `createAutoUpdateController`, `AutoUpdateController`, `AutoUpdateControllerDeps` | node | Tovu |
| `@jini-ai/desktop-host/shell/copied-site-databases` | `commitWithCopiedDatabases`, `CopiedDatabaseFilesystem`, `CopiedDatabaseSource` | node | Tovu |
| `@jini-ai/desktop-host/shell/find-in-page-verify` | `parseCount`, `nextOrdinal`, `previousOrdinal` | universal | Tovu |
| `@jini-ai/desktop-host/shell/find-menu` | `sendNativeFindToggle`, `nativeFindMenu`, `NativeFindCommandWindow` | desktop | Tovu |
| `@jini-ai/desktop-host/shell/guest-navigation` | `installWebviewGuestPolicy` | desktop | Tovu |
| `@jini-ai/desktop-host/shell/instance-presence` | `createInstancePresence`, `isPidAlive`, `presenceDirPath` | node | Tovu |
| `@jini-ai/desktop-host/shell/js-backslide-guard` | `jsBackslideOffenders` | universal | Tovu |
| `@jini-ai/desktop-host/shell/node-toolchain` | `bindNodeToolchain`, `NodeToolchainNames`, `BuildNodeToolchainShimsInput` | node | Tovu |
| `@jini-ai/desktop-host/shell/pty-helpers` | `ptyHelperPaths`, `lacksExecuteBits`, `packagedPtyHelperFailures` | node | Tovu |
| `@jini-ai/desktop-host/shell/site-presence` | `createSitePresence`, `PresenceSender`, `SitePresence` | universal | Tovu |
| `@jini-ai/desktop-host/shell/spellcheck-menu` | `buildSpellCheckMenuTemplate`, `registerSpellCheckContextMenu`, `SpellCheckWebContents` | desktop | Tovu |
| `@jini-ai/desktop-host/shell/supervised-site-url` | `isSupervisedSiteUrl` | universal | Tovu |
| `@jini-ai/desktop-host/tauri` | `createTauriSingleInstanceLockPort`, `createTauriWindowLifecyclePort`, `createTauriProtocolHandlerPort` | desktop | none yet |

</details>

### `@jini-ai/devops` (147 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/devops/backup/plan-store` | `SiteBackupPlanStore`, `DEFAULT_PLAN_TTL_MS`, `DEFAULT_MAX_PLANS` | node | Tovu, Jenzi |
| `@jini-ai/devops/backup/push-jobs` | `SiteBackupPushJobs`, `FINISHED_JOB_TTL_MS`, `SiteBackupPushProgress` | universal | Jenzi |
| `@jini-ai/devops/backup/site/archive-extensions` | `prepareArchiveExtensions`, `InstalledAgentPluginRecord`, `ArchiveExtensionsLifecycle` | node | Tovu |
| `@jini-ai/devops/backup/site/archive-manifest` | `createArchiveManifestCodec`, `requireArchiveFileRecord`, `ARCHIVE_MANIFEST_PATH` | node | Tovu |
| `@jini-ai/devops/backup/site/archive-media` | `bufferArchiveMedia`, `ArchiveMediaTransformParams`, `ArchiveMediaSource` | universal | Tovu |
| `@jini-ai/devops/backup/site/backup-service` | `createSiteBackupService`, `planSiteBackup`, `pushSiteBackup` | universal | Tovu |
| `@jini-ai/devops/backup/site/bundled-export-file-policy` | `createBundledExportFilePolicy`, `BundledExportFileDisposition`, `ReadBundledExportFile` | node | Tovu |
| `@jini-ai/devops/backup/site/credential-warnings` | `warnCredentialContent`, `addCredentialWarning`, `CredentialWarning` | universal | Tovu |
| `@jini-ai/devops/backup/site/import-backend-steps` | `parseImportInput`, `startImportedSite`, `refusal` | node | none yet |
| `@jini-ai/devops/backup/site/import-backend` | `parseSiteImportInput`, `createSiteImportBackend`, `SiteImportBackend` | node | Tovu |
| `@jini-ai/devops/backup/site/import-database` | `createImportDatabase`, `importWorkerLaunch`, `rebuildImportDatabase` | node | Tovu |
| `@jini-ai/devops/backup/site/import-index/admission` | `lookupFence`, `sameFence`, `admitImport` | node | none yet |
| `@jini-ai/devops/backup/site/import-index/backfill` | `validateLegacyRow`, `scanLegacy`, `pickFenceOwners` | node | Tovu |
| `@jini-ai/devops/backup/site/import-index/errors` | `mapSqliteError`, `importHistoryMissing`, `ImportHistoryUnavailable` | universal | Tovu |
| `@jini-ai/devops/backup/site/import-index/mode` | `parseIndexState`, `readIndexState`, `resolveMode` | node | Tovu |
| `@jini-ai/devops/backup/site/import-index/open` | `createImportIndexIntegrityMemo`, `openImportIndex`, `ImportIndexIntegrityKey` | node | Tovu |
| `@jini-ai/devops/backup/site/import-index/paging` | `encodeCursor`, `decodeCursor`, `listPage` | node | none yet |
| `@jini-ai/devops/backup/site/import-index/payload-namespace` | `payloadPaths`, `ensurePayloadNamespace`, `expirePayloads` | universal | Tovu |
| `@jini-ai/devops/backup/site/import-index/rows` | `isTerminal`, `assertTransition`, `toRowParams` | node | none yet |
| `@jini-ai/devops/backup/site/import-index/store` | `createImportIndexStore`, `ImportIndexStore` | node | none yet |
| `@jini-ai/devops/backup/site/import-index/sweep` | `sweepExpired` | node | Tovu |
| `@jini-ai/devops/backup/site/import-keep-off` | `unrecognisedThemes`, `pageBodyMayRunScript`, `keepImportedCodeOff` | node | Tovu |
| `@jini-ai/devops/backup/site/import-plugin-state` | `restoreImportedPluginState`, `ImportedArchivePlugin`, `InstalledImportPlugin` | node | Tovu |
| `@jini-ai/devops/backup/site/import-registry` | `withoutQuery`, `importSourceDigest`, `SiteImportRegistry` | node | Tovu |
| `@jini-ai/devops/backup/site/import-restore-placement` | `inspectThemeManifests`, `liveThemeTrees`, `explainThemeTree` | node | Tovu |
| `@jini-ai/devops/backup/site/import-restore` | `createImportRestore`, `ImportRestoreArchivePaths`, `ImportKeepOffRequest` | node | Tovu |
| `@jini-ai/devops/backup/site/import-verifier-inventory` | `parseShareManifest`, `buildManifestInventory`, `readListedFiles` | node | Tovu |
| `@jini-ai/devops/backup/site/import-verifier-projection` | `applyShareProjection`, `admitProjectedDocuments`, `ProjectionManifest` | universal | Tovu |
| `@jini-ai/devops/backup/site/import-verifier` | `verifySiteImport`, `SiteImportProjection`, `SiteImportManifest` | node | Tovu |
| `@jini-ai/devops/backup/site/owned-temp-root` | `OwnedTempRootScope` | node | Tovu |
| `@jini-ai/devops/backup/site/package-file-inventory` | `readBundledPackageFiles`, `readBundledImportPluginIds`, `PackBundledSourceDirectory` | node | Tovu |
| `@jini-ai/devops/backup/site/push-content` | `initialPushProgress`, `uploadBackupPlan`, `commitBackupPlan` | universal | Tovu, Jenzi |
| `@jini-ai/devops/backup/site/react/ShowMoreImports` | `ShowMoreImports`, `ShowMoreImportsButton` | browser | Tovu |
| `@jini-ai/devops/backup/site/saved-keys-port` | `SAVED_KEYS_PATH`, `ENCRYPTED_KEYS_DESCRIPTOR`, `SiteSavedKeysPort` | universal | Tovu |
| `@jini-ai/devops/backup/site/saved-keys` | `createSiteSavedKeys`, `leaveSavedKeysOut`, `SiteSavedKeysDeps` | universal | Tovu |
| `@jini-ai/devops/backup/site/share-backend` | `createSiteShareBackend`, `SiteShareRegistryLike`, `SiteShareContent` | node | Tovu |
| `@jini-ai/devops/backup/site/share-database/projection` | `createShareDatabaseProjection`, `prepareSharePluginTables`, `refuseUnknownShareTables` | node | Tovu |
| `@jini-ai/devops/backup/site/share-expiry` | `isShareExpiryChoice`, `requireOwnFolder`, `shareExpiresAt` | node | Tovu |
| `@jini-ai/devops/backup/site/share-export-failure` | `SiteShareExportFailure`, `SiteShareExportStep` | universal | Tovu |
| `@jini-ai/devops/backup/site/share-file-policy` | `createShareFilePolicy`, `sharePathAlias`, `SHARED_PLUGIN_MEMORY` | node | Tovu, Jenzi |
| `@jini-ai/devops/backup/site/share-hosting` | `createShareHosting`, `ShareDelivery`, `ShareHostingRegistry` | node | Tovu |
| `@jini-ai/devops/backup/site/share-preparation-steps` | `createShareSteps`, `ShareBlobStore`, `ShareLedger` | node | Tovu |
| `@jini-ai/devops/backup/site/share-preparation` | `prepareShareContent`, `SharePreparationDeps`, `SharePreparationPorts` | node | Tovu |
| `@jini-ai/devops/backup/site/share-refusal` | `archiveRefusalName`, `SiteShareRefusal` | universal | Tovu |
| `@jini-ai/devops/backup/site/share-registry` | `newShareIdentity`, `SiteShareRegistry`, `SHARE_TOKEN_ALPHABET` | node | Tovu |
| `@jini-ai/devops/backup/site/share-retention` | `createShareMutex`, `createShareRetention`, `ShareRetentionFs` | universal | Tovu |
| `@jini-ai/devops/backup/site/share-service` | `createSiteShare`, `createSiteShareService`, `receiveSiteShareArtifact` | node | Tovu |
| `@jini-ai/devops/backup/site/share-zip` | `buildShareZip`, `buildStaticSiteZip`, `claimArchivePaths` | node | Tovu |
| `@jini-ai/devops/backup/site/sources` | `readPlannedFile`, `buildSiteBackupManifest`, `collectSiteBackupFiles` | node | Tovu, Jenzi |
| `@jini-ai/devops/backup/site/static-copy` | `isStaticSitePath`, `readmeText`, `prepareStaticReport` | node | Tovu |
| `@jini-ai/devops/backup/site/static-download-html` | `downloadForms`, `downloadDocumentBase`, `SourceRange` | universal | Tovu |
| `@jini-ai/devops/backup/site/static-download-landing` | `landingPages`, `staticLandingPage`, `LANDING_FILE` | universal | Tovu |
| `@jini-ai/devops/backup/site/static-download-layout` | `staticDownloadLayout`, `StaticUrlLocation`, `StaticUrlParsing` | node | Tovu |
| `@jini-ai/devops/backup/site/static-export-selection` | `parseStaticExportInput`, `allocateStaticExportThemes`, `StaticExportInput` | universal | Tovu |
| `@jini-ai/devops/backup/site/static-site-packager` | `createStaticSitePackager`, `StaticSitePackagerDeps` | node | Tovu |
| `@jini-ai/devops/backup/upload` | `uploadPlannedContent`, `SITE_BACKUP_UPLOAD_CONCURRENCY`, `PushFailure` | node | Tovu, Jenzi |
| `@jini-ai/devops/checks/complexity-debt` | `violationKey`, `diffAgainstBaseline`, `evaluateRun` | universal | Tovu |
| `@jini-ai/devops/checks/env-access` | `readDeclaredEnvKey`, `createEnvAccessInspector`, `ENV_ACCESS_RULES` | universal | none yet |
| `@jini-ai/devops/checks/live-verify-checks` | `createCheckLog` | universal | Tovu |
| `@jini-ai/devops/checks/memory-soak` | `evaluateMemoryFloors`, `MemoryCheckpoint`, `MemoryFloorVerdict` | universal | Tovu |
| `@jini-ai/devops/checks/quality-gates` | `validateManifest`, `asGateEntryArray`, `detectGateDrift` | universal | Tovu |
| `@jini-ai/devops/deploy/admin-http/site-update-status` | `siteUpdateStatusRoute`, `SiteUpdateStatusRouteDeps` | universal | Tovu |
| `@jini-ai/devops/deploy/react/Deployment` | `Deployment`, `DeploymentProps` | browser | Tovu |
| `@jini-ai/devops/deploy/react/DockerfileTab` | `DockerfileTab`, `DockerfileTabProps` | browser | none yet |
| `@jini-ai/devops/deploy/react/OverviewTab` | `OverviewTab`, `OverviewTabProps` | browser | none yet |
| `@jini-ai/devops/deploy/react/deployment-visuals` | `OverviewIcon`, `StaticSiteIcon`, `FullSiteIcon` | browser | Tovu |
| `@jini-ai/devops/deploy/react/download-dockerfile` | `downloadDockerfile` | browser | Tovu |
| `@jini-ai/devops/deploy/react/hooks/use-dockerfile-source.hooks` | `useDockerfileSource`, `DockerfileSourceController` | browser | Tovu |
| `@jini-ai/devops/deploy/react/hooks/use-publish-credentials.hooks` | `usePublishCredentials`, `bindPublishCredentials`, `PublishCredentialRowState` | browser | none yet |
| `@jini-ai/devops/deploy/react/hooks/use-static-export.hooks` | `useStaticExport`, `bindStaticExport`, `StaticExportController` | browser | none yet |
| `@jini-ai/devops/deploy/react/hooks/use-static-publish.hooks` | `useStaticPublish`, `bindStaticPublish`, `AdminStaticPublishConfig` | browser | none yet |
| `@jini-ai/devops/deploy/react/rules` | `buildStaticPublishConfig`, `buildCredentialConnectionInput`, `runStatusTone` | universal | Tovu, Jenzi |
| `@jini-ai/devops/deploy/react/site-update-notice` | `SiteUpdateNotice`, `SiteUpdateNoticeProps` | browser | Tovu |
| `@jini-ai/devops/deploy/react` | `useDeploymentOverview`, `bindStaticSiteTab`, `createStaticSiteTabProps` | browser | Tovu |
| `@jini-ai/devops/deploy/site/agent-tools` | `deploymentsAgentToolCatalog` | universal | none yet |
| `@jini-ai/devops/deploy/site/deploy-config-registry` | `readDeployConfigTargetIdsFromSource`, `readBundledDeployConfigDescriptors`, `createDeployConfigGeneratorSource` | node | Tovu |
| `@jini-ai/devops/deploy/site/deploy-config` | `createDeployConfigKit`, `buildDeploymentDescriptor`, `appendHostDeployNotes` | node | Tovu |
| `@jini-ai/devops/deploy/site/deploy-ops/agent-tools` | `getDeployOpsAgentToolCatalog`, `BundledDescriptorReader` | universal | Tovu |
| `@jini-ai/devops/deploy/site/deploy-ops/registry` | `readBundledDeployOpsDescriptors`, `loadDeployOpsRegistryFromSource`, `loadBundledDeployOpsRegistry` | node | Tovu |
| `@jini-ai/devops/deploy/site/deploy-ops/run-ops` | `bindDeployOpsRuntime`, `secretFingerprint` | node | Tovu |
| `@jini-ai/devops/deploy/site/deploy-ops/secret-confirm` | `secretConfirm` | universal | Tovu |
| `@jini-ai/devops/deploy/site/deploy-targets/host-kit` | `createDeployHostKit`, `DEPLOY_FETCH_TIMEOUTS` | node | Tovu, Jenzi |
| `@jini-ai/devops/deploy/site/deploy-targets/registry` | `loadDeployTargetRegistry`, `loadInstalledDeployTargets`, `loadDeployTargetRegistryFromSource` | node | Tovu, Jenzi |
| `@jini-ai/devops/deploy/site/deploy-targets/types` | `DeployCredentialCheck`, `DeployFetchTimeouts`, `SigV4Client` | universal | Tovu, Jenzi |
| `@jini-ai/devops/deploy/site/dockerfile` | `readDockerfileSource`, `writeDockerfileSource`, `writeDockerfileSourceWithIfMatch` | node | Tovu |
| `@jini-ai/devops/deploy/site/export-run` | `createExportRunner`, `ExportRunCounts`, `ExportRunSnapshot` | node | Tovu |
| `@jini-ai/devops/deploy/site/publish-agent-tools` | `buildPublishHostCredentialHandler`, `buildStaticPublishRegistrations`, `staticPublishDerivedRisk` | node | Tovu |
| `@jini-ai/devops/deploy/site/publish-candidate` | `findCandidateDestination` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-credentials/account-label-heal-scheduler` | `createAccountLabelHealScheduler`, `idsNeedingAccountLabelHeal` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-credentials/compatibility-port` | `bindPublishCompatibility`, `PublishCompatibilitySource` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-credentials/execution-mode` | `executionModeFromEnv`, `PublishExecutionMode` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-credentials/store-resolution` | `resolveForPublish`, `resolveDefaultForPublish`, `findPublishCredentialRecord` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-credentials/store-validation` | `validateLabel`, `validateConnection`, `validatedWorksFor` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-credentials/store` | `createPublishCredential`, `publishHostsForCredential`, `selectPublishCredential` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-credentials/types` | `PublishProviderId`, `PublishConnectionInput`, `PublishCredentialSummary` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-tool-deps` | `optionalPublishPorts`, `HostGatewayDeps`, `StaticPublishToolDeps` | universal | Tovu |
| `@jini-ai/devops/deploy/site/publish-tool-schema` | `EXECUTE_STATIC_PUBLISH_SCHEMA` | universal | Tovu |
| `@jini-ai/devops/deploy/site/static-publish/adapter` | `readStaticPublishConfig`, `planStaticPublish`, `missingRequiredFieldMessage` | node | Tovu, Jenzi |
| `@jini-ai/devops/deploy/site/static-publish/credentials` | `createEnvPublishCredentialSource`, `createDbPublishCredentialSource`, `redactDeployTargetMessage` | universal | Tovu |
| `@jini-ai/devops/deploy/site/static-publish/domain-publish-rows` | `domainPublishRows` | universal | none yet |
| `@jini-ai/devops/deploy/site/static-publish/domain-publish-tool` | `domainPublishTool` | node | none yet |
| `@jini-ai/devops/deploy/site/static-publish/inspection` | `inspectStaticPublish`, `StaticPublishInspectionInput`, `StaticPublishInspection` | node | Tovu |
| `@jini-ai/devops/deploy/site/static-publish/publish-history` | `publicPublishConfigFields`, `listStaticPublishDestinations`, `listPublishDestinations` | universal | Tovu |
| `@jini-ai/devops/deploy/site/static-publish/types` | `PublishExportReport`, `StaticPublishTargetId`, `StaticPublishConfig` | universal | Tovu, Jenzi |
| `@jini-ai/devops/deploy/site/static-publish/verify` | `canYieldAccountLabel`, `verifyPublishCredential`, `verifyPublishCredentialById` | node | Tovu |
| `@jini-ai/devops/deploy/site/tool-registrations` | `buildDeploymentsRegistrations`, `deploymentsDerivedRisk`, `pickExportSiteOptions` | node | Tovu |
| `@jini-ai/devops/dns/node` | `createNodeAuthoritativeDnsResolver`, `createUdpDnsExchange`, `encodeNsQuery` | node | Tovu |
| `@jini-ai/devops/dns/site/binding.repo` | `createDomainBindingStore`, `DomainBindingStatus`, `DomainBinding` | universal | Tovu |
| `@jini-ai/devops/dns/site/dns-changes` | `planDomainDns`, `domainDnsInstructions`, `inspectDomainDns` | universal | Tovu |
| `@jini-ai/devops/dns/site/dns-tools` | `readDnsChangeInput`, `buildDnsChangeRegistrations`, `dnsChangeAgentToolCatalog` | universal | Tovu |
| `@jini-ai/devops/dns/site/mail-dns-status` | `readMailDnsStatus`, `mailDnsRecordStatus`, `verifyMailDnsStatus` | universal | Tovu |
| `@jini-ai/devops/dns/site/mail-dns-tools` | `buildMailDnsRegistrations`, `mailDnsAgentToolCatalog`, `mailDnsDerivedRisk` | universal | Tovu |
| `@jini-ai/devops/dns/site/mail-requirements` | `withMailRequirements`, `DMARC_HINT_PROVIDER_ID`, `DMARC_HINT_VALUE` | universal | none yet |
| `@jini-ai/devops/dns/site/tool-deps` | `DnsChangeToolDeps` | universal | Tovu |
| `@jini-ai/devops/dns/site/tools` | `buildDomainDnsRegistrations`, `domainDnsAgentToolCatalog`, `domainDnsDerivedRisk` | universal | Tovu |
| `@jini-ai/devops/dns` | `parseMxText`, `parseCaaText`, `parseAnswerValue` | node | Tovu |
| `@jini-ai/devops/local-dev/dev-proxy-upstream` | `installUpstreamCloseHandling`, `UpstreamResponsePort`, `ClientResponsePort` | node | Tovu |
| `@jini-ai/devops/packaging/electron/move-to-applications` | `readBundleVersion`, `readDeclinedVersion`, `runMoveToApplicationsPrompt` | node | none yet |
| `@jini-ai/devops/react/site-share-expiry` | `ShareExpiryControls` | browser | Tovu, OM |
| `@jini-ai/devops/source-control/react/ProvidersTab` | `ProvidersTab`, `ProvidersTabProps` | browser | Tovu |
| `@jini-ai/devops/source-control/react/hooks/use-source-control-credentials.hooks` | `useSourceControlCredentials`, `SourceControlCredentialRowState`, `SourceControlCredentialsController` | browser | Tovu, Jenzi |
| `@jini-ai/devops/source-control/react/rules` | `buildSourceControlConnectionInput`, `sourceControlProviderInfoFromDescriptor`, `sourceControlProviders` | universal | Tovu, Jenzi |
| `@jini-ai/devops/source-control/react/source-control-visuals` | `SourceControlIcon`, `ConnectedMarkIcon`, `DisclosureChevronIcon` | browser | Tovu |
| `@jini-ai/devops/source-control/react` | `SourceControl`, `SourceControlTabBarProps`, `SourceControlProps` | browser | Tovu |
| `@jini-ai/devops/source-control/site/agent-tools` | `createSourceControlAgentToolCatalog` | universal | Tovu |
| `@jini-ai/devops/source-control/site/bundled-provider-registry` | `collectBundledSourceControlProviders`, `BundledProviderRefusalCopy` | universal | Tovu |
| `@jini-ai/devops/source-control/site/commit-schema` | `executeCommitSchema` | universal | none yet |
| `@jini-ai/devops/source-control/site/commit-target` | `validateCommitTarget` | universal | Tovu |
| `@jini-ai/devops/source-control/site/credential-bindings` | `bindSourceControlCredentialStore`, `bindSourceControlCredentials`, `SourceControlCredentialHost` | universal | Tovu |
| `@jini-ai/devops/source-control/site/credential-form` | `parseSourceControlCredentialForm`, `SourceControlCredentialField`, `SourceControlCredentialForm` | universal | Tovu |
| `@jini-ai/devops/source-control/site/credential-setup` | `proposeSourceControlCredential`, `abortGuardedSourceControlRepo`, `PROPOSE_CREDENTIAL_CANCELLED` | universal | none yet |
| `@jini-ai/devops/source-control/site/provider-kit` | `createSourceControlProviderKit`, `SourceControlKitHost` | universal | Tovu, Jenzi |
| `@jini-ai/devops/source-control/site/provider-module` | `CommitFile`, `SourceControlCommitResult`, `SourceControlHostFacts` | universal | Tovu, Jenzi |
| `@jini-ai/devops/source-control/site/saved-key-bindings` | `sourceControlSavedApiKeyLabels` | universal | Tovu |
| `@jini-ai/devops/source-control/site/static-site-packager-port` | `StaticSiteIdentity`, `StaticSitePackage`, `StaticSitePackagerPort` | universal | Tovu |
| `@jini-ai/devops/source-control/site/store.validation` | `validateLabel`, `validateConnection`, `optionalBoolean` | universal | Tovu |
| `@jini-ai/devops/source-control/site/store` | `createSourceControlCredential`, `resolveDefaultForSourceControl`, `describeCredential` | universal | Tovu |
| `@jini-ai/devops/source-control/site/tool-registrations` | `buildSourceControlCredentialHandler`, `buildSourceControlRegistrations`, `bindSourceControlTools` | universal | Tovu |
| `@jini-ai/devops/static-export/failure-summary` | `firstExportFailure`, `ExportFailureSummary` | universal | Tovu, Jenzi |
| `@jini-ai/devops/static-export/site/export-preflight` | `createExportPreflight`, `findContactEmailPlaceholder`, `findThirdPartyScriptHosts` | node | Tovu |
| `@jini-ai/devops/static-export/site/media-original-urls` | `rewriteMediaOriginalUrls`, `rewriteExportMediaResponse`, `ExportMediaUrlDeps` | universal | Tovu |
| `@jini-ai/devops/static-export/site/ports` | `ManifestRouteKind`, `ManifestRoute`, `ManifestActiveTheme` | universal | Tovu |
| `@jini-ai/devops/static-export/site/public-origin-policy` | `exportPublicOrigin`, `rewriteRenderOrigins`, `rewriteExportOriginResponse` | universal | none yet |
| `@jini-ai/devops/static-export/site/route-manifest` | `buildRouteManifest`, `RouteManifestSources`, `RouteManifestPolicy` | universal | Tovu |
| `@jini-ai/devops/static-export/site/site-exporter` | `selectDeclaredThemeScripts`, `exportHostSite`, `ExportSiteRouteDeps` | node | Tovu |
| `@jini-ai/devops/static-export/site/static-security-headers` | `renderHeadersFile`, `withSecurityMeta` | universal | none yet |
| `@jini-ai/devops/static-export/site/theme-preview-manifest` | `buildPreviewExportManifest`, `PreviewExportManifestPorts` | universal | Tovu |

</details>

### `@jini-ai/diagnostics` (21 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/diagnostics/browser-diagnostics` | `browserDiagnosticsEnabled`, `receiveBrowserDiagnostics`, `siteBrowserDiagnosticsBridge` | node | Tovu |
| `@jini-ai/diagnostics/observability/tool-registrations` | `createObservabilityAgentToolCatalog`, `buildObservabilityRegistrations`, `observabilityDerivedRisk` | universal | Tovu |
| `@jini-ai/diagnostics/redaction/repo-secret-scan.node` | `createRepoSecretCheck`, `scanRepoForSecrets`, `scanGitHistoryForSecrets` | node | Tovu |
| `@jini-ai/diagnostics/redaction/repo-secret-scan` | `scanTrackedRepo`, `scanRepoHistory`, `SecretScanViolation` | universal | none yet |
| `@jini-ai/diagnostics/server-logs/agent-tools` | `serverLogsAgentToolCatalog` | universal | Jenzi |
| `@jini-ai/diagnostics/server-logs/read-server-logs` | `parseServerLogFilters`, `readServerLogs`, `ServerLogFilterError` | universal | Tovu, Jenzi |
| `@jini-ai/diagnostics/server-logs/tool-registrations` | `buildServerLogsRegistrations`, `serverLogsDerivedRisk`, `contributeServerLogsTools` | universal | Tovu, Jenzi |
| `@jini-ai/diagnostics/tool-audit/repo.memory` | `createInMemoryToolAttemptAuditSink`, `InMemoryToolAttemptAuditSink` | universal | Tovu |
| `@jini-ai/diagnostics/tool-audit/repo` | `SqlToolAttemptAuditSink`, `MAX_ROWS_PER_WORKSPACE`, `MAX_VISITOR_ROWS_PER_WORKSPACE` | node | Tovu |
| `@jini-ai/diagnostics/tool-audit/tool-gaps.repo` | `createToolGapReader`, `ToolGapReaderRequired` | node | Tovu |
| `@jini-ai/diagnostics/web-evidence/agent-tools` | `siteEvidenceAgentToolCatalog`, `SITE_EVIDENCE_TOOL_ID` | universal | Tovu |
| `@jini-ai/diagnostics/web-evidence/capture-budget` | `captureBudget`, `CaptureRequest`, `CaptureBudget` | universal | none yet |
| `@jini-ai/diagnostics/web-evidence/capture-clock` | `REAL_CAPTURE_CLOCK`, `CaptureClock` | universal | none yet |
| `@jini-ai/diagnostics/web-evidence/live-url` | `listKnownLiveOrigins`, `fetchLiveUrl`, `LivePeerRow` | node | Tovu |
| `@jini-ai/diagnostics/web-evidence/page-body` | `readPageBodyOptions`, `shapePageBody`, `DEFAULT_MAX_BODY_BYTES` | node | Tovu |
| `@jini-ai/diagnostics/web-evidence/playwright-page-capture` | `createPlaywrightPageCapture`, `IDLE_CLOSE_MS`, `CapturePage` | node | Tovu |
| `@jini-ai/diagnostics/web-evidence/published-page` | `openLoopbackSiteServer`, `fetchPublishedPage`, `DEFAULT_FETCH_TIMEOUT_MS` | node | Tovu |
| `@jini-ai/diagnostics/web-evidence/site-path-policy` | `resolveSitePath` | universal | Tovu |
| `@jini-ai/diagnostics/web-evidence/testing` | `FakeCaptureClock` | universal | none yet |
| `@jini-ai/diagnostics/web-evidence/web-screenshot/agent-tools` | `createWebScreenshotCatalog`, `AgentToolDefinition` | universal | Tovu |
| `@jini-ai/diagnostics/web-evidence/web-screenshot/tool-registrations` | `buildWebScreenshotRegistrations`, `webScreenshotDerivedRisk`, `contributeWebScreenshotTools` | universal | Tovu |

</details>

### `@jini-ai/http-kit` (7 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/http-kit/dev-proxy` | `resolveDevProxyPath`, `createDevProxyRequestHandler`, `createDevProxyUpgradeListener` | node | Tovu |
| `@jini-ai/http-kit/health` | `defineLivenessRoute`, `defineReadinessRoute`, `defineVersionRoute` | node | Jini: daemon |
| `@jini-ai/http-kit/html-response` | `captureHtmlResponse` | node | Tovu |
| `@jini-ai/http-kit/node-bridge` | `readBoundedBody`, `validateRequestMetadata`, `createNodeDispatcher` | node | Tovu, OM, Jenzi, Sanaa; Jini: server |
| `@jini-ai/http-kit/node-listener` | `createNodeListener`, `NodeListenerLimits`, `NodeListener` | node | OM |
| `@jini-ai/http-kit/range` | `parseRangeHeader`, `ParsedRange`, `ParseRangeHeaderRequired` | universal | Tovu, OM |
| `@jini-ai/http-kit/request-id` | `resolveRequestId`, `resolveTraceIds`, `REQUEST_ID_HEADER` | node | Tovu, OM |

</details>

### `@jini-ai/infra` (4 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/infra/events/domain-outbox` | `toJiniOutbox`, `toCmsOutbox`, `outboxWorkerArgs` | node | Tovu |
| `@jini-ai/infra/events/memory-bus` | `InMemoryEventBus`, `InMemoryOutbox` | node | Tovu |
| `@jini-ai/infra/events/outbox-trace-parent` | `readOutboxTraceParent`, `admitTraceparent`, `captureOutboxTraceParent` | node | Tovu |
| `@jini-ai/infra/events/outbox/sql` | `createSqlFencedOutboxMigration`, `createSqlFencedOutboxUncertaintyMigration`, `createSqlFencedOutbox` | node | DIFM |

</details>

### `@jini-ai/integrations` (60 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/integrations/api-connections/bundled-client-namespace` | `createBundledClientNamespaceReader` | universal | Tovu |
| `@jini-ai/integrations/api-connections/contribution` | `loadDeclaredApiConnections`, `API_CONNECTIONS_FILENAME` | universal | Tovu |
| `@jini-ai/integrations/api-connections/form-delivery-connection` | `createOAuthFormDeliveryConnectionPort`, `OAuthFormDeliveryCredential`, `OAuthFormDeliveryConnectionPort` | node | Tovu |
| `@jini-ai/integrations/api-connections/hosted-mcp` | `createHostedMcpSignInService`, `createDeviceAuthorizationStore`, `createSharedExternalMcpOAuth` | node | Tovu |
| `@jini-ai/integrations/api-connections/shared-api` | `createSharedApiConnections`, `SharedApiSiteBindings`, `SharedApiTransaction` | node | Tovu |
| `@jini-ai/integrations/api-connections/shared-oauth-disconnect` | `createNodeSharedOAuthDisconnect`, `inspectSharedOAuthDisconnect`, `disconnectSharedOAuth` | node | Tovu |
| `@jini-ai/integrations/api-connections/shared-owner` | `readSharedOAuthContext`, `createSharedOAuthOwnerStorage`, `createSharedOAuthLabels` | universal | Tovu |
| `@jini-ai/integrations/api-connections/vault-stores` | `createApiConnectionVaultRecordStore`, `createApiConnectionVaultTokenStore`, `rebindApiConnectionArchive` | node | Tovu |
| `@jini-ai/integrations/api-connections` | `parseApiConnectionDescriptor`, `createApiConnectionService`, `createApiConnectionGenerationReader` | node | Tovu |
| `@jini-ai/integrations/credentialed-http/sets` | `createCredentialSet`, `resolveCredentialSetByLabel`, `credentialSetVaultScope` | node | Tovu |
| `@jini-ai/integrations/credentialed-http/tools` | `createCredentialSaveHandlers`, `createCredentialToolRegistrations`, `createCredentialCopyRegistrations` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/agent-tools` | `buildCustomCredentialsAgentToolCatalog`, `CustomCredentialsAgentToolIds`, `CustomCredentialsAgentToolCopy` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/card-token` | `cleanCardToken`, `TOKEN_PASTE_AGAIN_MESSAGE` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/credential-ports` | `bindCredentialedRequestPort`, `classifyCredentialedRequestError`, `EgressRefusedErrorClass` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/credential-recovery` | `withCustomCredentialSetup` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/credentialed-request` | `bindCustomCredentialRequestOperations` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/custom-credential-create-ui` | `buildCreateForm`, `buildCreateOutcome` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/custom-credential-set-token-ui` | `setTokenForm`, `setTokenOutcome` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/delete-request-confirmation-ui` | `describeDeleteRequestApproval` | universal | Tovu |
| `@jini-ai/integrations/custom-credentials/provider-settings-card` | `buildProviderSettingsForm`, `readProviderSettingsValues`, `buildProviderSettingsCredentialHandler` | node | Tovu |
| `@jini-ai/integrations/custom-credentials/write-files-validation` | `validateRepositoryTarget`, `validateBranch`, `validateCommitMessage` | node | Tovu |
| `@jini-ai/integrations/media-providers/catalog-projection` | `projectMediaProviderCatalog` | universal | Tovu |
| `@jini-ai/integrations/media-providers/node` | `createNodeMediaHttpClient`, `nodeMediaGuardedFetch`, `NodeMediaHttpClientOptions` | node | Tovu, OM |
| `@jini-ai/integrations/react/admin-credentials/AdminByokKeyPanel` | `resolveByokSettingsStatusLine`, `AdminByokMigrationPrompt`, `AdminByokKeyFooter` | browser | Tovu |
| `@jini-ai/integrations/react/admin-credentials/byok-footer-status` | `resolveByokFooterStatusLine`, `AdminByokSaveState` | universal | Tovu, Jenzi |
| `@jini-ai/integrations/react/credentials/OtherCredentialsSection.hooks` | `useOtherCredentialRemoveDialog`, `rowHandleBase`, `OtherCredentialRowState` | browser | Tovu |
| `@jini-ai/integrations/react/credentials/access-token-forms` | `buildAccessTokenConnectionInput`, `buildAccessTokenUpdatePatch`, `accessTokenRowReadyToSave` | universal | Tovu |
| `@jini-ai/integrations/react/credentials/credential-copy` | `storedCredentialHint` | browser | Tovu |
| `@jini-ai/integrations/react/credentials/other-credential-stores` | `otherCredentialStoreInfo`, `otherCredentialMatchesQuery`, `mediaProviderLabel` | universal | Tovu |
| `@jini-ai/integrations/react/site-key/SiteKeyRecoveryCard` | `SiteKeyRecoveryCard` | browser | none yet |
| `@jini-ai/integrations/react/site-key/SiteKeyTab` | `SiteKeyTab`, `SiteKeyGenerateAction`, `SiteKeyTabProps` | browser | Tovu |
| `@jini-ai/integrations/react/site-key/hooks/use-site-key-recovery.hooks` | `useSiteKeyRecovery`, `isSiteKeyLocked`, `siteKeyLockedNote` | browser | Tovu |
| `@jini-ai/integrations/react/site-key/hooks/use-site-key.hooks` | `useSiteKey`, `classifySiteKeyGenerateError`, `SiteKeyController` | browser | Tovu |
| `@jini-ai/integrations/react/webhooks/IntegrationDeliveries` | `IntegrationDeliveries`, `IntegrationDeliveriesProps` | browser | Tovu |
| `@jini-ai/integrations/react/webhooks/Integrations` | `Integrations`, `IntegrationsProps` | browser | Tovu |
| `@jini-ai/integrations/react/webhooks/hooks/use-integration-deliveries.hooks` | `useIntegrationDeliveries`, `IntegrationDeliveriesPort`, `IntegrationDeliveriesController` | browser | Tovu |
| `@jini-ai/integrations/react/webhooks/hooks/use-integrations.hooks` | `useIntegrations`, `IntegrationsPort`, `IntegrationsController` | browser | Tovu |
| `@jini-ai/integrations/react/webhooks/rules` | `parseTopics`, `integrationRowMenuItems`, `displayTimestamp` | browser | Tovu |
| `@jini-ai/integrations/saved-requests` | `parseSavedRequestDefinition`, `executeSavedRequest`, `SavedRequestError` | node | none yet |
| `@jini-ai/integrations/secrets` | `KeyringPort`, `RootKeyHandle`, `SealedSecret` | node | Tovu |
| `@jini-ai/integrations/vendor-credentials/abort-guarded-repo` | `abortGuardedCredentialRepo` | node | Tovu |
| `@jini-ai/integrations/vendor-credentials/project-scope` | `credentialScopes`, `credentialCreateTarget`, `CredentialScope` | node | Tovu |
| `@jini-ai/integrations/vendor-credentials/vault-adapter` | `createCredentialVaultBinding`, `bindCredentialVaultAdapters`, `toVendorCredentialRecord` | universal | Tovu |
| `@jini-ai/integrations/web-screenshot/capture-files` | `createCaptureFileWriter`, `captureRootFor`, `CAPTURES_DIR_NAME` | node | Tovu |
| `@jini-ai/integrations/web-screenshot/capture-retention` | `createCaptureRetention`, `createCaptureFilePorts`, `bindCaptureRetention` | node | Tovu |
| `@jini-ai/integrations/web-screenshot/capture-root-file-lock` | `createCaptureRootFileLock`, `CAPTURE_LOCK_NAME`, `CaptureFileLockRunner` | node | Tovu |
| `@jini-ai/integrations/web-screenshot/desktop-page-capture` | `createDesktopPageCapture`, `createPageCaptureForHost`, `NativeUrlCapture` | node | Tovu |
| `@jini-ai/integrations/web-screenshot/own-site-opener` | `createOwnSiteOpener`, `RenderableTheme`, `OpenLoopbackSite` | node | Tovu |
| `@jini-ai/integrations/web-screenshot/screenshot-image` | `createScreenshotTileEncoder` | node | Tovu |
| `@jini-ai/integrations/web-screenshot/web-screenshot` | `readWebScreenshotInput`, `createWebScreenshotService`, `captureRelativePaths` | node | Tovu |
| `@jini-ai/integrations/webhooks/site/delivery` | `enqueueDelivery`, `adaptWebhookHttpClient`, `processDueDeliveries` | node | Tovu |
| `@jini-ai/integrations/webhooks/site/http.memory` | `RecordingHttpClient`, `RecordedHttpCall`, `ScriptedHttpResponse` | node | none yet |
| `@jini-ai/integrations/webhooks/site/repo.memory` | `InMemoryWebhookSubscriptionRepo`, `InMemoryWebhookDeliveryRepo`, `InMemoryDeliveryEnvelopeStore` | node | Tovu |
| `@jini-ai/integrations/webhooks/site/seal-aad-invariant.node` | `createNonSecretSealCallPredicate`, `runSealAadCheck`, `findSealCallsWithoutAad` | node | Tovu |
| `@jini-ai/integrations/webhooks/site/seal-aad-invariant` | `findSealCallsInSource`, `SealViolation` | universal | none yet |
| `@jini-ai/integrations/webhooks/site/signing.keyring` | `createKeyringBackedSigner` | node | Tovu |
| `@jini-ai/integrations/webhooks/site/signing` | `createFixedSecretSigner`, `signPayload`, `verifySignature` | node | Tovu |
| `@jini-ai/integrations/webhooks/site/subscriptions` | `createSubscription`, `updateSubscription`, `pauseSubscription` | node | Tovu |
| `@jini-ai/integrations/webhooks/sql` | `SqlWebhookDeliveryRepo`, `SqlWebhookSubscriptionRepo`, `WebhookSqlRequired` | node | Tovu |
| `@jini-ai/integrations/webhooks/tools` | `buildWebhooksToolRegistrations`, `getWebhooksAgentToolCatalog`, `webhooksDerivedRisk` | node | Tovu |

</details>

### `@jini-ai/mcp` (16 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/mcp/external/agent-tools` | `createExternalMcpAgentToolCatalog`, `EXTERNAL_MCP_MANAGE_PERMISSION`, `AgentToolSideEffect` | universal | Tovu, Jenzi |
| `@jini-ai/mcp/external/built-in-connections` | `readBuiltInExternalMcpServerIds`, `isBuiltInExternalMcpServer`, `describeExternalMcpOwnership` | universal | Tovu, Jenzi |
| `@jini-ai/mcp/external/external-mcp-host-copy` | `ExternalMcpHostCopy` | universal | Tovu |
| `@jini-ai/mcp/external/operations-tools` | `createExternalMcpOperationsToolCatalog`, `buildExternalMcpOperationsRegistrations`, `externalMcpOperationsDerivedRisk` | universal | Tovu, Jenzi |
| `@jini-ai/mcp/external/save-form` | `buildExternalMcpSaveFormFields`, `buildExternalMcpSaveForm`, `mergeExternalMcpSavePrefill` | universal | none yet |
| `@jini-ai/mcp/external/tool-registrations` | `buildExternalMcpRegistrations`, `externalMcpDerivedRisk`, `contributeExternalMcpTools` | node | Tovu, Jenzi |
| `@jini-ai/mcp/federation/external-mcp-admissions` | `createServerAdmissionsReader` | universal | Tovu, Jenzi |
| `@jini-ai/mcp/federation/external-mcp-probe` | `createExternalMcpProbe`, `ExternalMcpProbeBaseDeps`, `ExternalMcpProbeHost` | node | Tovu, Jenzi |
| `@jini-ai/mcp/federation/hosted/external-mcp-repo` | `SqlExternalMcpServerRepo`, `ExternalMcpServersTable` | node | Tovu, Jenzi |
| `@jini-ai/mcp/federation/hosted` | `resolveExternalMcpAuthMode`, `resolveExternalMcpOAuthStatus`, `parseExternalMcpJsonArray` | node | Tovu, Jenzi |
| `@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel` | `bindExternalMcpSettingsPanel`, `ExternalMcpSettingsPanel`, `ExternalMcpSettingsPanelProps` | browser | Tovu, Jenzi |
| `@jini-ai/mcp/react/external-mcp/hooks/external-mcp-source-actions` | `checkSavedServer`, `fetchSources`, `addSource` | browser | none yet |
| `@jini-ai/mcp/react/external-mcp/hooks/use-external-mcp-admissions.hooks` | `useExternalMcpAdmissions`, `bindExternalMcpAdmissions`, `isAssistantStartingError` | browser | Tovu, Jenzi |
| `@jini-ai/mcp/react/external-mcp/hooks/use-external-mcp.hooks` | `useExternalMcp`, `bindExternalMcp`, `describeStoredCredentials` | browser | Tovu, Jenzi |
| `@jini-ai/mcp/testing` | `createCommandSurfaceFixture`, `scoreCommandSearch`, `assertCommandSurface` | node | Sanaa |
| `@jini-ai/mcp/zod` | `defineCommand`, `createCommandSurface`, `CommandDefinition` | node | DIFM, Jenzi, Sanaa |

</details>

### `@jini-ai/oauth` (1 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/oauth/callback-page` | `renderOAuthCallbackPage`, `OAuthCallbackPageCopy`, `OAuthCallbackPageInput` | node | Tovu |

</details>

### `@jini-ai/platform` (39 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/platform/asset-cache` | `createValidatingLookup`, `createAssetCacheDispatcher`, `createAssetCache` | node | none yet |
| `@jini-ai/platform/child-environment` | `readLoginShellEnvironment`, `nodeLoginShellPorts`, `LoginShellCommandRunner` | node | Tovu, OM, DIFM, Sanaa |
| `@jini-ai/platform/command` | `createCommandInvocation`, `createPackageManagerInvocation` | node | Tovu; Jini: daemon |
| `@jini-ai/platform/http/multipart` | `parseFormMultipart` | node | Tovu |
| `@jini-ai/platform/image/png-encode` | `renderSolidColorPng`, `RgbColor`, `RenderSolidColorPngOptions` | node | Tovu |
| `@jini-ai/platform/mail/email-template-agent-tools` | `createEmailTemplatesAgentToolCatalog`, `EmailTemplatesHostCopy` | universal | Tovu |
| `@jini-ai/platform/mail/email-template-operations` | `readFieldValues`, `createEmailTemplate`, `requireText` | node | Tovu |
| `@jini-ai/platform/mail/email-template-tool-registrations` | `buildEmailTemplatesRegistrations`, `emailTemplatesDerivedRisk`, `contributeEmailTemplatesTools` | node | Tovu |
| `@jini-ai/platform/mail/email-template` | `parseFieldDeclarations`, `readTemplateDeclarations`, `placeholdersIn` | node | Tovu |
| `@jini-ai/platform/mail/feedback-setup` | `readMailFeedbackSetup`, `MailFeedbackSetupDeps` | node | Tovu |
| `@jini-ai/platform/mail/senders` | `createEmailSenderRegistry`, `listEmailSources`, `prepareSenderEmail` | universal | none yet |
| `@jini-ai/platform/mail/sql` | `createMailSendLedgerRepo`, `createMailSuppressionRepo`, `createMailSuppressionAdminRepo` | node | Tovu |
| `@jini-ai/platform/mail/test-send` | `readTestRecipient`, `runMailTestSend`, `createMailTestSendLimiter` | node | Tovu |
| `@jini-ai/platform/mail/use-readiness` | `readMailUseReadiness`, `mailUseReadinessDepsFrom`, `MailUseReadinessHostDeps` | node | Tovu |
| `@jini-ai/platform/object-store/site/artifact-provider` | `selectArtifactStoreProvider`, `artifactStoreTarget`, `artifactStoreBinding` | universal | Tovu |
| `@jini-ai/platform/object-store/site/registry` | `readBundledObjectStoreEnvDeclarations`, `loadObjectStoreRegistry`, `loadBundledObjectStoreRegistry` | node | Tovu |
| `@jini-ai/platform/object-store/site/setting` | `readMediaObjectStoreSetting`, `ensureMediaObjectStoreSetting`, `STORAGE_SETTINGS_NAMESPACE` | node | Tovu |
| `@jini-ai/platform/object-store` | `createLocalFsObjectStore`, `createLocalFsObjectStoreProvider`, `parseObjectStoresFile` | node | Tovu, OM |
| `@jini-ai/platform/process` | `readFlagValue`, `createProcessStampArgs`, `readProcessStamp` | node | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/platform/proxy-env` | `parseMacosScutilProxyOutput`, `parseWindowsInternetSettingsProxyOutput`, `resolveSystemProxyEnv` | node | Jini: agent-runtime |
| `@jini-ai/platform/retention/routes` | `createStorageRoutes` | node | Tovu |
| `@jini-ai/platform/retention` | `createRetentionRunner`, `createCleanupPreviewStore`, `measureStorageTree` | node | Tovu |
| `@jini-ai/platform/secrets/credential-sets/contracts` | `suggestCredentialWorksFor` | universal | Tovu |
| `@jini-ai/platform/secrets/credential-token` | `assertCredentialToken`, `normalizeCredentialToken`, `credentialTokenHint` | universal | Tovu, Jenzi |
| `@jini-ai/platform/secrets/legacy-codecs` | `buildSiteAssistantCredentialAad`, `buildExecutionCredentialAad`, `buildExternalMcpEnvAad` | node | Tovu |
| `@jini-ai/platform/secrets/legacy-owner` | `openLegacyOwnerVault`, `readLegacyOwnerEntry`, `readLegacyOwnerBackup` | node | Tovu |
| `@jini-ai/platform/secrets/root-key/decide` | `planSiteKeyEnsure`, `decideLocalSiteKeyEnsure`, `verdictOfCheck` | node | none yet |
| `@jini-ai/platform/secrets/root-key/ensure` | `createSiteKeyEnsurer`, `InstallSiteKeyResult`, `EnsureSiteKeyInput` | node | Tovu |
| `@jini-ai/platform/secrets/root-key/files` | `moveSiteKeyFileAside`, `atomicCreateSiteKeyFile`, `installSiteKey` | node | none yet |
| `@jini-ai/platform/secrets/root-key/material` | `readSiteMetaJson`, `readSiteKeySourceMaterial`, `readSiteMetaId` | node | Tovu |
| `@jini-ai/platform/secrets/root-key/ordered-keyring` | `createOrderedSiteKeyring`, `bindSiteKeyrings`, `isNoSiteKeyError` | node | Tovu |
| `@jini-ai/platform/secrets/root-key/reconcile` | `reconcileRootKey`, `RootKeyMaterialRead`, `RootKeyStampRead` | node | none yet |
| `@jini-ai/platform/secrets/root-key/sources` | `createSiteKeySources`, `isSafeSiteKeyId`, `isSiteIdToken` | node | Tovu |
| `@jini-ai/platform/secrets/root-key` | `planSiteKeyEnsure`, `decideLocalSiteKeyEnsure`, `verdictOfCheck` | node | none yet |
| `@jini-ai/platform/shell` | `execFileBuffered`, `execCommandViaLoginShell`, `BufferedCommandResult` | node | Tovu, Jenzi |
| `@jini-ai/platform/system` | `createRandomUuidGenerator`, `createSystemClock` | universal | Tovu, DIFM, Jenzi |
| `@jini-ai/platform/toolchain` | `wellKnownUserToolchainBins`, `WellKnownUserToolchainOptions` | node | Jini: agent-runtime |
| `@jini-ai/platform/web/tool-registrations` | `buildWebRegistrations`, `webDerivedRisk`, `contributeWebTools` | universal | Tovu |
| `@jini-ai/platform/web` | `readWebFetchInput`, `readHtmlDocument`, `isAllowedContentType` | node | Tovu |

</details>

### `@jini-ai/plugins` (28 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/plugins/host/hook-refusals` | `pluginHookRefusalText`, `toModelFacingPluginHookError`, `withPluginHookRefusals` | universal | Tovu |
| `@jini-ai/plugins/host/node` | `readPluginPackageFiles`, `createPluginModuleSnapshotLifecycle`, `createPluginModuleImporter` | node | Tovu, OM, DIFM, Jenzi; Jini: plugin-catalog, provider-plugins |
| `@jini-ai/plugins/host/sql` | `pluginActivationRepoFor`, `toActivationRecord`, `toActivationRow` | node | Tovu, Jenzi |
| `@jini-ai/plugins/host/tools` | `buildPluginManagementRegistrations`, `buildPluginInstallRegistrations`, `buildPluginSourceRegistrations` | node | Tovu |
| `@jini-ai/plugins/host/worker` | `registerTier2ImportPolicy`, `createTier2ImportSeam`, `runTier2Call` | node | Tovu |
| `@jini-ai/plugins/host` | `validatePluginIdFormat`, `validateManifest`, `createHookRegistry` | universal | Tovu, OM, DIFM, Jenzi, Sanaa; Jini: provider-plugins |
| `@jini-ai/plugins/react/PluginProviderSettingsDialog` | `useProviderSettingsFocus`, `PluginProviderSettingsDialog`, `ProviderSettingsButtonProps` | browser | Tovu |
| `@jini-ai/plugins/react/plugin-install-port` | `createPluginInstallPort` | browser | Tovu |
| `@jini-ai/plugins/runtime/agent-tools` | `createPluginAgentToolCatalog`, `PLUGINS_SET_ENABLED_TOOL_ID`, `AgentToolDefinition` | universal | Tovu |
| `@jini-ai/plugins/runtime/built-ins/word-count/count-words` | `countWords` | universal | none yet |
| `@jini-ai/plugins/runtime/built-ins/word-count/plugin` | `createWordCountPlugin` | universal | Tovu |
| `@jini-ai/plugins/runtime/capability-card` | `createCapabilityCard` | universal | Tovu |
| `@jini-ai/plugins/runtime/enable-confirmation-ui` | `describeEnableApproval`, `EnableConfirmationSubject` | universal | Tovu |
| `@jini-ai/plugins/runtime/install-consent` | `pluginInstallRiskSentence`, `pluginInstallConsent`, `PLUGIN_INSTALL_STAYS_OFF` | universal | Tovu |
| `@jini-ai/plugins/runtime/install-source` | `readPluginInstallRequest`, `readPluginInstallArchive` | universal | Tovu |
| `@jini-ai/plugins/runtime/install-tool-catalog` | `createInstallToolCatalog`, `PLUGINS_INSTALL_TOOL_ID` | universal | Tovu |
| `@jini-ai/plugins/runtime/lower-tool-access` | `lowerPluginToolAccess`, `LowerToolAccessProviderFaces` | universal | Tovu |
| `@jini-ai/plugins/runtime/plugin-export` | `readDefinedPlugin` | universal | Tovu, Sanaa |
| `@jini-ai/plugins/runtime/plugin-host-copy` | `PluginHostCopy` | universal | Tovu |
| `@jini-ai/plugins/runtime/plugin-tool-ids` | `pluginManagementToolIds`, `pluginSourceToolIds` | universal | Tovu |
| `@jini-ai/plugins/runtime/plugin-tool-messages` | `createPluginToolMessages`, `createPluginInstallMessages`, `familyRequired` | universal | Tovu |
| `@jini-ai/plugins/runtime/sdk-resolver` | `registerPluginSdkResolver`, `sdkModuleUrl`, `PluginSdkResolverAlreadyRegisteredError` | node | Tovu |
| `@jini-ai/plugins/runtime/service-ports` | `PluginPostReadPort`, `PluginProviderFacesPort` | universal | Tovu |
| `@jini-ai/plugins/runtime/source-tool-catalog` | `createPluginSourceAgentToolCatalog` | universal | Tovu |
| `@jini-ai/plugins/runtime/uninstall-confirmation-ui` | `describeUninstallApproval`, `PLUGINS_UNINSTALL_TOOL_ID` | universal | Tovu |
| `@jini-ai/plugins/runtime/widget-partials` | `renderPluginWidgetPartials` | universal | Tovu |
| `@jini-ai/plugins/site/lipay/manifest` | `createLipayManifest` | universal | Tovu |
| `@jini-ai/plugins/site/store/manifest` | `createStoreManifest` | universal | Tovu |

</details>

### `@jini-ai/protocol` (1 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/protocol/mcp-ui` | `createJsonRpcRequest`, `createJsonRpcNotification`, `createJsonRpcResult` | universal | Tovu, DIFM; Jini: chat, ui |

</details>

### `@jini-ai/provider-plugins` (28 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/provider-plugins/ai-trace-langfuse/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/ai-trace-langfuse` | asset | node | none yet |
| `@jini-ai/provider-plugins/analytics-posthog/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/analytics-posthog` | asset | node | none yet |
| `@jini-ai/provider-plugins/catalog` | asset | node | none yet |
| `@jini-ai/provider-plugins/charts-echarts/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/charts-recharts/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/formspree/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/formspree` | asset | node | none yet |
| `@jini-ai/provider-plugins/google-forms/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/google-forms` | asset | node | none yet |
| `@jini-ai/provider-plugins/model-proxy-*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/observability-opentelemetry/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/observability-opentelemetry/port` | `createOtelObservabilityPort`, `redactRequestTarget`, `outboundTargetAttributes` | node | none yet |
| `@jini-ai/provider-plugins/observability-opentelemetry` | asset | node | none yet |
| `@jini-ai/provider-plugins/observability-sentry/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/observability-sentry` | asset | node | none yet |
| `@jini-ai/provider-plugins/observability-sqlite-trace/*` | files under this path | node | DIFM |
| `@jini-ai/provider-plugins/observability-sqlite-trace` | asset | node | none yet |
| `@jini-ai/provider-plugins/payments-stripe/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/payments-stripe` | asset | node | none yet |
| `@jini-ai/provider-plugins/plugins/*` | files under this path | node | none yet |
| `@jini-ai/provider-plugins/xai/*` | files under this path | node | Tovu |
| `@jini-ai/provider-plugins/xai/media` | `createXaiMediaContribution`, `XAI_MEDIA_PROVIDER_ID`, `XAI_MEDIA_PROVIDER_ALIASES` | node | Tovu |
| `@jini-ai/provider-plugins/xai/oauth-port` | `OAuthPkceProviderConfig`, `OAuthTokenResponse`, `StoredOAuthToken` | node | none yet |
| `@jini-ai/provider-plugins/xai/preset` | `XAI_OAUTH_PROVIDER_ID`, `XAI_OAUTH_REDIRECT_HOST`, `XAI_OAUTH_REDIRECT_PORT` | node | none yet |
| `@jini-ai/provider-plugins/xai/routes` | `toStoredOAuthToken`, `xaiOauthStartRoute`, `xaiOauthCompleteRoute` | node | none yet |
| `@jini-ai/provider-plugins/xai` | asset | node | none yet |

</details>

### `@jini-ai/registry` (1 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/registry` | `parseRegistrySpecifier`, `resolveRegistryEntryVersion`, `ensureRegistryTables` | node | none yet |

</details>

### `@jini-ai/sandbox` (3 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/sandbox/core` | `SandboxOperationError`, `SandboxErrorCategory`, `BootOptions` | universal | none yet |
| `@jini-ai/sandbox/e2b` | `createE2bSandboxProvider`, `mapE2bFileChangeKind`, `wrapE2bSandbox` | node | none yet |
| `@jini-ai/sandbox/node-worker/per-call-runner` | `resolvePerCallWorkerTimeoutMs`, `createPerCallWorkerRunner`, `perCallWorkerEnv` | node | Tovu |

</details>

### `@jini-ai/search` (7 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/search/http-query` | `parseSearchRequest`, `SearchQueryIssue` | universal | none yet |
| `@jini-ai/search/public-http/routes/site/search` | `siteSearchRoute`, `SiteSearchRouteRuntime`, `SiteSearchRouteDeps` | universal | Tovu |
| `@jini-ai/search/site/access` | `createCmsSearchAccessPort`, `memberSearchAudiences` | universal | Tovu |
| `@jini-ai/search/site/cms-document-source` | `createCmsSearchDocumentSources`, `cmsSearchVisibility`, `isRowLive` | universal | Tovu |
| `@jini-ai/search/site/index-state-store` | `createSqlSearchIndexStore`, `SearchIndexDatabase`, `SearchIndexTables` | node | Tovu |
| `@jini-ai/search/site/media-search-source` | `createMediaSearchSource`, `createMediaSearchAccessPort`, `createMediaSearchChangeSink` | universal | Tovu |
| `@jini-ai/search/site/settings` | `readSearchProviderSetting`, `isSearchProviderId`, `ensureSearchProviderSetting` | universal | Tovu |

</details>

### `@jini-ai/server` (6 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/server/adapters/node-pty` | `loadRealSpawnPty` | node | Jenzi |
| `@jini-ai/server/owner-store` | `readLegacyOwnerStore`, `countLegacyOwnerStore`, `LegacyOwnerCounts` | node | Tovu |
| `@jini-ai/server/shutdown/boot-work` | `awaitBootWorkWithinBound` | node | Tovu |
| `@jini-ai/server/shutdown/idle-park` | `createIdlePark` | node | Tovu |
| `@jini-ai/server/shutdown` | `closeWithinBound`, `closeStoreOnShutdown`, `stopServingWithinGrace` | node | Tovu |
| `@jini-ai/server/storage/legacy/sqlite` | `createLegacySqliteStorage`, `openDatabase`, `migrate` | node | none yet |

</details>

### `@jini-ai/sidecar` (3 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/sidecar/daemon-connection` | `createDaemonConnectionRegistry`, `DaemonConnectionRecord`, `DaemonConnectionRegistry` | universal | Tovu |
| `@jini-ai/sidecar/daemon-origin` | `createAgentDaemonOriginResolver`, `allocateFreePort`, `AgentDaemonOriginResolver` | node | Tovu |
| `@jini-ai/sidecar/daemon-park-recovery` | `fetchWithDaemonParkRecovery`, `DaemonParkHeaders`, `DaemonParkRecoveryRequired` | universal | Tovu |

</details>

### `@jini-ai/ui` (24 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/ui/app-shell` | `useExpandedMode`, `useDeleteConfirmation`, `readStoredPreference` | browser | Tovu, DIFM |
| `@jini-ai/ui/app-version` | `useAppVersion`, `useUpdateCheck`, `AppVersionLoaderPort` | browser | Tovu |
| `@jini-ai/ui/browser` | `useDismissOnOutsideOrEscape`, `resolveGlobalKeydownTarget`, `useGlobalKeydown` | browser | Tovu, Jenzi |
| `@jini-ai/ui/canvas-support` | `useGlobalKeydown`, `useI18n`, `useRendererT` | browser | Jini: canvas |
| `@jini-ai/ui/charts/browser` | `applyChartTheme`, `mountChart`, `loadChartProvider` | browser | Tovu, OM |
| `@jini-ai/ui/charts/react` | `createChartInteractiveRegistry`, `ChartHost`, `ChartHostProps` | browser | Tovu, OM |
| `@jini-ai/ui/charts` | `createChartProviderRegistry`, `chartCatalogManifests`, `chartSpecSchema` | universal | Tovu, OM |
| `@jini-ai/ui/fetch-query/tanstack` | `useFetchQuery`, `useFetchMutation`, `useCachedLoader` | browser | Tovu |
| `@jini-ai/ui/find-bar` | `FindBar`, `FindBarLabels` | browser | Tovu, OM |
| `@jini-ai/ui/find` | `createFindQueryScheduler`, `resolveFindTarget`, `runFind` | browser | Tovu |
| `@jini-ai/ui/import-handoff` | `useImportHandoff`, `handoffAddress`, `ImportHandoffBridge` | browser | Tovu |
| `@jini-ai/ui/live-views` | `useLiveViews`, `useSiteViewPreference`, `useWebviewLoadFailure` | browser | Tovu |
| `@jini-ai/ui/mcp-ui/cards` | `mcpUiCards` | universal | Tovu |
| `@jini-ai/ui/mcp-ui/credential-card` | `buildPluginCredentialForm`, `applyPluginCredentialCard` | universal | Tovu, DIFM |
| `@jini-ai/ui/mcp-ui/sign-in-card` | `buildSignInCard`, `waitAtSignInCard`, `SignInCardState` | universal | none yet |
| `@jini-ai/ui/number-stepper` | `useNumberStepper`, `useOptimisticNumberSetting`, `acceptedSavedValue` | browser | Tovu |
| `@jini-ai/ui/preview-modal-shell` | `resolveInitialViewId`, `usePreviewModalShell`, `computeScalerStyle` | browser | Tovu, OM, DIFM, Jenzi |
| `@jini-ai/ui/react-kit` | `useUiKit`, `useOverlayContainer`, `useSecretReveal` | browser | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/ui/react/testing` | `fakeUiKit` | browser | none yet |
| `@jini-ai/ui/resource-monitor` | `useResourceReadings`, `createResourceStop`, `ResourceTable` | browser | Tovu, OM, DIFM, Jenzi, Sanaa |
| `@jini-ai/ui/site-card.css` | asset | browser | Tovu, Jenzi |
| `@jini-ai/ui/site-card` | `useSiteListView`, `parseSiteListPrefs`, `useSiteListPrefs` | browser | Tovu, Jenzi |
| `@jini-ai/ui/visible-interval` | `startVisibleInterval`, `VisibilitySource`, `IntervalTimers` | universal | Tovu, OM |
| `@jini-ai/ui/zoom` | `resolveZoomTarget`, `readStoredZoom`, `applyStoredZoom` | browser | Tovu |

</details>

### `@jini-ai/ui-kit` (2 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/ui-kit/react/testing` | `runKitConformance`, `kitConformanceScenarios`, `reactConformanceDriver` | browser | none yet |
| `@jini-ai/ui-kit/react/ui-binding` | `uiKit` | browser | Sanaa |

</details>

### `@jini-ai/user-management` (138 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/user-management/admin-http/auth` | `createPasswordStatusRoute`, `passwordLoginRoute`, `mfaLoginRoute` | node | Tovu, Jenzi |
| `@jini-ai/user-management/admin-http/http/api-keys` | `toApiKeyPrincipalResponse`, `toApiKeyIssueResponse`, `AdminApiKeyPrincipalResponse` | universal | none yet |
| `@jini-ai/user-management/admin-http/http/users` | `toAdminUserResponse`, `toAdminRoleResponse`, `toAdminPolicyResponse` | universal | none yet |
| `@jini-ai/user-management/admin-http/owner/mfa-deps` | `composeOwnerMfaDeps`, `OwnerMfaSource`, `OwnerAuthServiceDepsFn` | universal | Tovu |
| `@jini-ai/user-management/admin-http/owner/mfa-routes` | `ownerMfaEnrollRoute`, `ownerMfaConfirmRoute`, `ownerMfaRemoveRoute` | universal | Tovu |
| `@jini-ai/user-management/admin-http/owner/passkey-route-deps` | `resolveOwnerPasskeyRouteDeps`, `ownerPasskeySite`, `answerOwnerPasskeyFailure` | universal | Tovu |
| `@jini-ai/user-management/admin-http/owner/recovery-routes` | `createOwnerRecoveryRoutes`, `OwnerRecoveryRouteDeps`, `OwnerRecoveryRoute` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/api-keys/create-principal` | `apiKeyPrincipalCreateRoute`, `ApiKeyPrincipalCreateRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/api-keys/issue` | `apiKeyIssueRoute`, `ApiKeyIssueRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/api-keys/revoke` | `apiKeyRevokeRoute`, `ApiKeyRevokeRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/api-keys/shared` | `apiKeyBody`, `API_KEY_SESSION_CREDENTIAL_GATE`, `API_KEY_ERRORS` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/assign-role` | `userAssignRoleRoute`, `UserAssignRoleRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/attach-policy` | `userAttachPolicyRoute`, `UserAttachPolicyRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/create-policy` | `policyCreateRoute`, `PolicyCreateRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/create-role` | `roleCreateRoute`, `RoleCreateRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/create` | `userCreateRoute`, `UserCreateRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/delete-policy` | `policyDeleteRoute`, `PolicyDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/delete-role` | `roleDeleteRoute`, `RoleDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/delete` | `userDeleteRoute`, `UserDeleteRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/disable` | `userDisableRoute`, `UserDisableRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/enable` | `userEnableRoute`, `UserEnableRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/list-policies` | `policyListRoute`, `PolicyListRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/list-policy-permissions` | `policyPermissionListRoute`, `PolicyPermissionListRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/list-roles` | `roleListRoute`, `RoleListRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/list` | `userListRoute`, `UserListRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/remove-policy-permission` | `policyPermissionRemoveRoute`, `PolicyPermissionRemoveRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/reset-password` | `userResetPasswordRoute`, `UserResetPasswordRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/update-policy` | `policyUpdateRoute`, `PolicyUpdateRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/update-role` | `roleUpdateRoute`, `RoleUpdateRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/update` | `userUpdateRoute`, `UserUpdateRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin-http/routes/users/write-policy-permission` | `policyPermissionWriteRoute`, `PolicyPermissionWriteRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/admin/adapters/http` | `createHttpRolesApi`, `createHttpUsersApi`, `createHttpMembersApi` | universal | none yet |
| `@jini-ai/user-management/admin/adapters/memory` | `createMemoryRolesApi`, `createMemoryUsersSafety`, `createMemoryUsersApi` | universal | none yet |
| `@jini-ai/user-management/admin/conformance` | `runRolesApiConformance`, `runUsersApiConformance`, `runMembersApiConformance` | universal | none yet |
| `@jini-ai/user-management/admin/react` | `rolesKitNeeds`, `roles`, `usersKitNeeds` | browser | none yet |
| `@jini-ai/user-management/admin` | `createRolesController`, `createUsersController`, `createMembersController` | universal | none yet |
| `@jini-ai/user-management/identity/api-key-secret` | `createApiKeySecret`, `decoyKeyHash`, `ScryptApiKeySecretHasher` | node | Tovu |
| `@jini-ai/user-management/identity/api-key-service` | `createApiKeyPrincipal`, `createApiKeyService`, `issueApiKey` | node | Tovu |
| `@jini-ai/user-management/identity/api-key-types` | `ApiKeyRecord`, `ApiKeyRepoPort`, `ApiKeySecretHasherPort` | universal | Tovu |
| `@jini-ai/user-management/identity/boot-session-token` | `createBootSessionTokenStore`, `BootSessionTokenStore` | node | Tovu |
| `@jini-ai/user-management/identity/builtin-role-grants` | `createBuiltinRoleGrantRegistry`, `applyBuiltinRoleGrants`, `BuiltinRoleGrant` | universal | Tovu |
| `@jini-ai/user-management/identity/delete-user-service` | `createTrashUserService`, `principalHoldsOwnerWildcard`, `principalHoldsBuiltinAdminRole` | universal | Tovu |
| `@jini-ai/user-management/identity/owner-reset-env` | `applyOwnerPasswordReset` | universal | Tovu |
| `@jini-ai/user-management/identity/permission-grants` | `createPermissionGrantRegistry`, `PermissionGrantRegistry` | universal | Tovu |
| `@jini-ai/user-management/identity/permission-list-tool` | `buildRegistrations`, `derivedRisk`, `contributeIdentityPolicyListPermissionsTools` | universal | Tovu |
| `@jini-ai/user-management/identity/repo.authentication` | `SqlSessionRepo`, `SqlApiKeyRepo` | node | Tovu, Jenzi |
| `@jini-ai/user-management/identity/repo.authorization` | `SqlRoleRepo`, `SqlPolicyRepo`, `SqlPolicyPermissionRepo` | node | Tovu, Jenzi |
| `@jini-ai/user-management/identity/repo.memory` | `InMemoryApiKeyRepo` | universal | Tovu |
| `@jini-ai/user-management/identity/repo` | `createIdentityTransactions`, `SqlPrincipalRepo`, `SqlUserRepo` | node | Tovu, Jenzi |
| `@jini-ai/user-management/identity/role-manage-permission` | `registerRoleManagePermissionGrants`, `ROLE_MANAGE_PERMISSION` | universal | Tovu |
| `@jini-ai/user-management/identity/site-key-permission` | `registerSiteKeyPermissionGrants`, `SITE_KEY_MANAGE_PERMISSION` | universal | Tovu |
| `@jini-ai/user-management/identity/sql/kernel-user-purge` | `createKernelUserPurgePorts`, `KernelUserPurge`, `KernelUserPurgeRequired` | universal | Tovu |
| `@jini-ai/user-management/identity/sql/kernel-user-trash-store` | `bindKernelUserTrashAdapter` | universal | none yet |
| `@jini-ai/user-management/identity/sql/user-trash-adapter` | `createUserTrashAdapter`, `UserTrashAdapterDeps` | universal | none yet |
| `@jini-ai/user-management/identity/tool-registrations` | `buildGatedIdentityRegistrations`, `withoutPassword`, `contributeIdentityTools` | node | Tovu |
| `@jini-ai/user-management/identity/user-manage-permission` | `registerUserManagePermissionGrants` | universal | Tovu |
| `@jini-ai/user-management/identity/user-purge-types` | `UserDeleteUnsupportedError`, `InMemoryUserPurge`, `PurgeCounts` | universal | Tovu |
| `@jini-ai/user-management/identity/user-purge` | `SqlUserPurge`, `UserPurgeSqlPorts` | universal | none yet |
| `@jini-ai/user-management/identity/username-change-ports` | `createUsernameChangePort` | universal | Tovu |
| `@jini-ai/user-management/mail/site/capture-clear` | `planMailCaptureClear`, `MailCaptureClearDeps`, `MailCaptureClearBinding` | universal | Tovu |
| `@jini-ai/user-management/mail/status/agent-tools` | `mailStatusAgentToolCatalog` | universal | none yet |
| `@jini-ai/user-management/mail/status/delivery-agent-tools` | `mailDeliveryAgentToolCatalog` | universal | none yet |
| `@jini-ai/user-management/mail/status/domain-deps` | `mailDomainDepsFrom`, `MailHostActivityDeps` | universal | Tovu |
| `@jini-ai/user-management/mail/status/permissions` | `registerMailPermissionGrants`, `MAIL_ACTIVITY_READ_PERMISSION`, `MAIL_SUPPRESSIONS_MANAGE_PERMISSION` | universal | Tovu |
| `@jini-ai/user-management/mail/status/provider-agent-tools` | `mailProviderAgentToolCatalog` | universal | none yet |
| `@jini-ai/user-management/member-login/credentials` | `resolveLoginCredentials`, `hasLoginCredentials` | universal | Tovu |
| `@jini-ai/user-management/member-login/link-service` | `resolveFederatedIdentity`, `requestLoginEmailProof`, `MemberLoginLinkDeps` | node | Tovu |
| `@jini-ai/user-management/member-login/oidc-login` | `openLoginEmailContinuation`, `memberLoginCallbackUrl`, `beginOidcLogin` | node | Tovu |
| `@jini-ai/user-management/member-login/providers` | `fingerprint`, `loadBundledLoginProviders`, `loadLoginProviders` | universal | Tovu |
| `@jini-ai/user-management/member-login/ready-providers` | `createReadyLoginProviderList` | universal | Tovu |
| `@jini-ai/user-management/members/access-resolver` | `resolvePostMemberAccess`, `resolveMemberSession`, `createMemberAccessResolver` | node | Tovu, Jenzi |
| `@jini-ai/user-management/members/agent-tools` | `membersAgentToolCatalog`, `AgentToolSideEffect`, `AgentToolDefinition` | universal | Tovu |
| `@jini-ai/user-management/members/auth-mail` | `renderMemberAuthMail`, `RenderEmailForSend` | universal | none yet |
| `@jini-ai/user-management/members/capability-card` | `capabilityCard` | universal | Tovu |
| `@jini-ai/user-management/members/consent-service` | `requestConsent`, `confirmConsent`, `revokeConsent` | universal | none yet |
| `@jini-ai/user-management/members/member-admin-writes` | `updateProfile`, `disableMember`, `compSubscription` | universal | Tovu |
| `@jini-ai/user-management/members/member-challenge-request` | `prepareMemberChallenge`, `requestMemberChallenge`, `requestSignInLink` | node | Tovu |
| `@jini-ai/user-management/members/member-challenge` | `memberChallengeStore`, `saveMemberChallenge`, `consumeMemberChallenge` | node | none yet |
| `@jini-ai/user-management/members/member-credentials` | `memberSessionTokens`, `memberPasswordHasher`, `dummyPasswordHash` | node | Tovu |
| `@jini-ai/user-management/members/member-sign-in` | `createMember`, `completeSignIn`, `notifyMemberCreated` | node | Tovu, Jenzi |
| `@jini-ai/user-management/members/member-validation` | `assertValidEmail` | universal | none yet |
| `@jini-ai/user-management/members/password-auth` | `signInWithPassword`, `resetPassword`, `setMemberPassword` | node | Tovu, Jenzi |
| `@jini-ai/user-management/members/ports` | `buildMembersWriteServiceDeps`, `MemberRepoPort`, `MemberExternalIdentityRepoPort` | universal | Tovu |
| `@jini-ai/user-management/members/public-member-auth-response` | `memberCookieExpiry`, `memberAuthRefusal`, `memberSignInRefusal` | universal | Tovu |
| `@jini-ai/user-management/members/public-member-response` | `toPublicMemberResponse`, `PublicMemberResponse` | universal | Tovu |
| `@jini-ai/user-management/members/repo.memory` | `createInMemoryCredentialLifecycle`, `InMemoryMemberExternalIdentityRepo`, `InMemoryMemberRepo` | universal | Tovu |
| `@jini-ai/user-management/members/repo.sessions` | `SqlMemberSessionRepo`, `SqlMagicLinkTokenRepo` | universal | Tovu, Jenzi |
| `@jini-ai/user-management/members/repo` | `SqlMemberExternalIdentityRepo`, `SqlMemberRepo`, `SqlMemberTierRepo` | universal | Tovu, Jenzi |
| `@jini-ai/user-management/members/subscriber-directory` | `MembersSubscriberDirectory`, `MembersSubscriberDirectoryDeps` | universal | Tovu |
| `@jini-ai/user-management/members/trash-member` | `trashMember` | universal | Tovu |
| `@jini-ai/user-management/members/types` | `MemberAuthError`, `MagicLinkTokenRejectedError`, `MemberReauthenticationRequiredError` | universal | Tovu, Jenzi |
| `@jini-ai/user-management/members/write-service` | `membersWriteService` | node | none yet |
| `@jini-ai/user-management/newsletter/agent-tools` | `newsletterAgentToolCatalog`, `AgentToolSideEffect`, `AgentToolDefinition` | universal | Tovu |
| `@jini-ai/user-management/newsletter/campaign-write-service` | `saveCampaign`, `cancelCampaign`, `isValidScheduleTimestamp` | universal | Tovu |
| `@jini-ai/user-management/newsletter/campaign` | `transitionCampaignStatus`, `CampaignActorTier`, `TransitionResult` | universal | none yet |
| `@jini-ai/user-management/newsletter/confirmation` | `issueConfirmationToken`, `consumeConfirmationToken`, `CONFIRMATION_TOKEN_TTL_MS` | universal | Tovu |
| `@jini-ai/user-management/newsletter/data-module-manifest` | `createNewsletterDataModule`, `p`, `installNewsletterDataModule` | universal | Tovu |
| `@jini-ai/user-management/newsletter/errors` | `NewsletterCampaignNotFoundError`, `NewsletterListNotFoundError`, `NewsletterSubscriptionNotFoundError` | universal | none yet |
| `@jini-ai/user-management/newsletter/hooks` | `createHookRegistry`, `RecipientFilterContext`, `BeforeSendHookContext` | universal | Tovu |
| `@jini-ai/user-management/newsletter/http-error-responses` | `newsletterErrorResponse` | universal | Tovu |
| `@jini-ai/user-management/newsletter/launch-gate` | `evaluateLaunchGate`, `LaunchGatePrecondition`, `LaunchGateResult` | universal | Tovu |
| `@jini-ai/user-management/newsletter/lists` | `saveList`, `archiveList`, `ensureDefaultList` | universal | Tovu |
| `@jini-ai/user-management/newsletter/ports` | `SubscriberContact`, `SubscriberDirectoryPort`, `SendBatchJob` | universal | Tovu |
| `@jini-ai/user-management/newsletter/repo-sends` | `SqlNewsletterAudienceSnapshotRepo`, `SqlNewsletterSendRepo` | universal | Tovu |
| `@jini-ai/user-management/newsletter/repo-subscribers` | `SqlNewsletterListRepo`, `SqlNewsletterSubscriptionRepo`, `SqlNewsletterConfirmationTokenRepo` | universal | Tovu |
| `@jini-ai/user-management/newsletter/repo.memory` | `InMemoryNewsletterCampaignRepo`, `InMemoryNewsletterListRepo`, `InMemoryNewsletterSubscriptionRepo` | universal | Tovu |
| `@jini-ai/user-management/newsletter/repo.rows` | `toCampaignRecord`, `toCampaignRow`, `updatableCampaignColumns` | universal | Tovu |
| `@jini-ai/user-management/newsletter/repo` | `SqlNewsletterCampaignRepo`, `SqlNewsletterCampaignRepoRequired` | universal | Tovu |
| `@jini-ai/user-management/newsletter/send-pipeline` | `authorizeSend`, `freezeAudience`, `claimBatch` | node | Tovu |
| `@jini-ai/user-management/newsletter/subscriptions` | `saveSubscription`, `unsubscribeSubscription`, `importSubscriptions` | universal | Tovu |
| `@jini-ai/user-management/newsletter/types` | `CampaignStatus`, `CampaignCounters`, `CampaignRecord` | universal | none yet |
| `@jini-ai/user-management/newsletter/unsubscribe` | `buildUnsubscribeLink`, `processUnsubscribe`, `UnsubscribeTokenClaims` | node | Tovu |
| `@jini-ai/user-management/project-keys/attached-vault` | `attachedOnlyVault`, `AttachedVaultFailure` | universal | Tovu |
| `@jini-ai/user-management/project-keys/create-vault` | `projectKeyCreateVault` | universal | Tovu |
| `@jini-ai/user-management/project-keys/service` | `createProjectKeys`, `providerKeyId`, `providerPluginOf` | universal | Tovu |
| `@jini-ai/user-management/project-keys/site-references` | `createSiteOAuthBindings`, `createSiteKeyReferences` | universal | Tovu |
| `@jini-ai/user-management/project-keys/site-sealer` | `ownerKeyHandleOnly`, `siteGrantedSealer` | universal | Tovu |
| `@jini-ai/user-management/project-keys/sql/attachments` | `createKeyAttachments`, `AttachmentSqlPort`, `AttachmentPolicy` | node | Tovu |
| `@jini-ai/user-management/project-keys/tools` | `createProjectKeysCatalog`, `buildProjectKeyRegistrations`, `projectKeysRisk` | universal | Tovu |
| `@jini-ai/user-management/public-http/routes/mail/feedback` | `mailFeedbackRoute`, `MailFeedbackHeaders`, `MailFeedbackRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/public-http/routes/newsletter/confirm` | `newsletterConfirmRoute`, `NewsletterConfirmRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/public-http/routes/newsletter/unsubscribe` | `newsletterUnsubscribeGetRoute`, `newsletterUnsubscribePostRoute`, `NewsletterUnsubscribeRouteDeps` | universal | Tovu |
| `@jini-ai/user-management/react/auth/RecoveryCodesCard` | `RecoveryCodesCard`, `RecoveryFailureNotice`, `RecoveryCodesCardProps` | browser | Tovu |
| `@jini-ai/user-management/react/auth/local-owner-signin` | `createLocalOwnerSignIn`, `isLocalOwnerSignInHost`, `LocalOwnerSessionPort` | browser | Tovu |
| `@jini-ai/user-management/react/auth/owner-mfa-api` | `createOwnerMfaPort` | browser | Tovu |
| `@jini-ai/user-management/react/auth/owner-passkey-api` | `createOwnerPasskeyPorts` | browser | Tovu |
| `@jini-ai/user-management/react/auth/owner-recovery-api` | `createOwnerRecoveryClient`, `OwnerRecoveryStatus`, `OwnerRecoveryPort` | browser | Tovu |
| `@jini-ai/user-management/react/kit` | `useUserManagementKit`, `useFetchQuery`, `useFetchMutation` | browser | Tovu |
| `@jini-ai/user-management/react/mail/EmailProviderTab` | `shownProviderId`, `segmentLabel`, `EmailProviderTab` | browser | none yet |
| `@jini-ai/user-management/react/mail/EmailTemplateEditor` | `editorStatus`, `EmailTemplateEditor`, `EmailTemplateTab` | browser | Tovu |
| `@jini-ai/user-management/react/mail/Email` | `Email`, `EmailProps` | browser | Tovu |
| `@jini-ai/user-management/react/mail/email-view.types` | `EmailTone`, `EmailTranslate`, `EmailSummary` | browser | Tovu |
| `@jini-ai/user-management/react/members/api/members-api` | `createMembersApi`, `MembersApiDeps` | browser | Tovu |
| `@jini-ai/user-management/react/members/members-i18n` | `createMembersTranslator`, `MEMBERS_DICT` | browser | Tovu |
| `@jini-ai/user-management/react/roles/api/roles-api` | `createRolesApi`, `RolesApiDeps` | browser | Tovu |
| `@jini-ai/user-management/react/users/api/users-api` | `createUsersApi`, `UsersApiDeps` | browser | Tovu |
| `@jini-ai/user-management/server/sql` | `createSqlRecoveryCodeStore`, `createSqlPasskeyStore`, `createSqlMfaStore` | node | Tovu, Jenzi |
| `@jini-ai/user-management/session-bootstrap` | `readInitialSession`, `ensureSession`, `assertLoopbackHttpUrl` | universal | Tovu |

</details>

### `@jini-ai/vibecoding` (2 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/vibecoding/node` | `openFileTreeProject`, `ProjectError`, `OpenFileTreeProjectInput` | node | Jenzi |
| `@jini-ai/vibecoding/session` | `createVibecodingSession`, `createVibecodingToolRegistrations`, `createVibecodingToolRunner` | universal | none yet |

</details>

### `@jini-ai/voice` (3 more entries)

<details><summary>Show entries</summary>

| Entry point | Key exports / assets | Runtime | Used by |
|---|---|---|---|
| `@jini-ai/voice/desktop/preload` | `createSpeechBridge`, `speechChannels`, `exposeSpeechBridge` | desktop | Tovu, Jenzi |
| `@jini-ai/voice/macos/speech-helper.swift` | side-effect module | node | none yet |
| `@jini-ai/voice/react/styles.css` | asset | browser | Tovu, Jenzi, Sanaa |

</details>
