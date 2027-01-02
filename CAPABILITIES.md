# Jini capabilities — reuse before writing

Search the task tables or the package sections below. The [full index](CAPABILITIES-INDEX.md) gives exact imports, exports, runtime and app references. Read the [runtime rules](packages/README.md) before adding behavior.

## Before you build it — use this

Check these exports first. If a capability is missing, ask the Jini steward to add it.

| I want to… | Entry point | Use |
|---|---|---|
| Show a notification count | `@jini-ai/ui` | Use `NotificationCountBadge` with `@jini-ai/ui/styles/notification-count.css` to cap the visual count at 99+ and announce the actual count. |
| Open a process monitor dialog | `@jini-ai/ui/resource-monitor` | Use `ResourceMonitorDialog` with `@jini-ai/ui/resource-monitor.css` and pass host-owned readings and Stop actions. Optional props take a host title, total, notes and data attributes. |
| Show tool audit activity and resolve person and tool names | `@jini-ai/ui` | Use `ActivityTable` and `createToolGapActivityReader` with the existing scoped audit reader and `@jini-ai/ui/styles/activity-table.css`. |
| Show folders and file types in a grid | `@jini-ai/ui` | Use `FolderTile`, `FileTile`, or `FileTileIcon` for an AssetGrid thumbnail, with `@jini-ai/ui/styles/file-tiles.css`. Tiles take a host tooltip and data attributes; `FileTile` also takes a preview picture. |
| Recover a browser tab after a deployment removes a lazy chunk | `@jini-ai/core/stale-chunk`, `@jini-ai/ui` | Classify dynamic-import errors with `isStaleChunkError` and call `reloadCurrentTab` when the person confirms; nothing reloads the tab by itself. `KitErrorBoundary` shows the Reload action for these errors. Admin page and tab bindings opt in automatically. For standalone React loaders, use `recoverableLazy` from `@jini-ai/ui-kit/react`. |
| Warn that an open tab runs older code than its server (version skew after a deploy) | `@jini-ai/ui/build-identity` with `@jini-ai/http-kit/build-identity` | Serve an opaque build string with `buildIdentityRoute` or `defineBuildIdentityRoute` and mount `StaleBuildNotice`. It offers Reload and Dismiss and never reloads by itself. Search for stale tab, outdated client, new version available. |
| Recover an admin tab after its import fails | `@jini-ai/admin/core/react` | `bindReact` gives bound tabs a centered recovery state with Retry or Reload. A page can pass onLoadFailureChange to its active tab to hide toolbar actions while recovery is visible. |
| Send a stored media operation to a strict legacy validator | `@jini-ai/integrations/media-providers` | `projectAsyncOperationRecord` keeps the original error shape for validation |
| Close waiting plugin decisions when their activation is revoked | `@jini-ai/daemon/surface-exchanges` | `createSurfaceExchangeStore` with the approval activation passed to open |
| Approval freshness revalidation for a reviewed command | `@jini-ai/core` | `applyApprovalPolicy` with `ApprovalPreconditionPort` or an explicit stateless declaration. Handle `ApprovalChangedError` when the approval changed. |
| Save bounded undo and redo history in a revision transaction | `@jini-ai/core` | `createCommandHistoryRecorder`, `commandHistorySizeBytes` |
| Bind approvals to exact inputs and revoke plugin grants on uninstall | `@jini-ai/core/gated-mutations` and `@jini-ai/agent-plugins/lifecycle` | `createApprovalScopes`, `plan`, `confirm`, `execute` |
| Check generated applications for local types, lint, export signatures and dependency cycles | `@jini-ai/devops/generated-app-checks` | `checkGeneratedApp` |
| Run the additional correctness rules on generated app source in a temporary directory | `@jini-ai/devops/generated-app-checks/oxlint` | `checkGeneratedAppWithOxlint` |
| Record source asset IDs and operation settings when uploading derived media | `@jini-ai/cms/media` | `uploadMedia` |
| Measure process CPU or memory for a process tree | `@jini-ai/platform/process` | `listProcessUsage` returns cumulative CPU and RSS by PID and parent PID. Follow parent IDs from the root to aggregate descendants and compare CPU readings across samples for utilization. Search for process metrics, CPU percent, RSS, PPID, child processes. |
| Run something later with a cancellable timer | `@jini-ai/daemon/scheduler` | `createTimeoutScheduler`, `SchedulerPort`. Search for delay, timeout, timer, deferred callback. |
| Parse cron, calculate timezone-aware runs, or validate a once instant or timezone | `@jini-ai/core/routine-schedule` | `parseCron`, `nextCronRunAt`, `validateOnceInstant`, `validateRoutineTimezone`. |
| Schedule a daily job, run every N minutes, or run weekly | `@jini-ai/daemon` | `RoutineService`, `nextRunAtForSchedule`, `validateSchedule`. Use a cron expression for minute intervals or a wall-clock schedule for daily, weekday and weekly jobs. Search for recurring jobs, timezone, DST, cron, automation. Also search for scheduled jobs or reminders. |
| Save scheduled routines and their run history in SQLite | `@jini-ai/daemon/routines/sqlite` | `createSqliteRoutineStore`, `migrateJiniRoutines`. Search for durable schedule, job persistence, routine history. |
| Erase a person's details from routine run history and deleted routines | `@jini-ai/daemon` | `RoutineStore.erase`, `RoutineEraseRequest`, `RoutineEraseResult`. One transaction, safe to repeat; refuses live routines and unfinished runs. Search for right to erasure, redact, delete personal data. |
| Register host-defined scheduled jobs with schemas, execution limits and notification delivery | `@jini-ai/daemon` | `RoutineService`, `RoutineHandlerSet`, `RoutineJobHandler`, `RoutineDeliveryPort` |
| Approve payments in unattended runs or enforce a capped auto-pay budget | `@jini-ai/daemon` | `createRoutineSpendGate`, `RoutineSpendGate`, `RoutineSpendLedger`, `ToolExecutor` |
| Drain queued events on a schedule and retry failed deliveries | `@jini-ai/infra/events/outbox` | `startOutboxDrainer`, `processOutbox`, `createNodeOutboxScheduler`. Search for periodic polling, outbox worker, retry, backoff. |
| Run one timer for several outbox queues | `@jini-ai/infra/events/outbox` | `checkOutboxDue`, `fencedDueQueue` |
| Import or parse a CSV file into rows and headers | `@jini-ai/file-processor` | `createFileReader` and `buildFileReadTool` recognize CSV by extension, MIME or comma-separated content. Hosts can configure page, row, and byte limits. Search for tabular import, comma-separated values, pagination, TSV, tab-separated values, delimiter detection. The reader treats TSV as text. Track structured TSV and delimiter support in [PR #255](https://github.com/AINSEP/Jini/pull/255). |
| Import an Excel workbook or read .xlsx sheets | `@jini-ai/file-processor/read/xlsx` | `readXlsx` returns typed cells, formulas and cached results. `xlsxExtractor` returns paged display values. Search for spreadsheet import, worksheet, rows, cells. |
| Let someone type directly on a slide in the Slides editor | `@jini-ai/office/slides/react` | `SlidesPage` and `DeckStage` already do this for structured layouts and HTML slides. Build the documents port they take with the slide-document factory in `@jini-ai/office/slides/html`, and forward its editable option. Search for inline editing, on-slide text editing, contenteditable. |
| Read a PowerPoint deck, or follow a .pptx template | `@jini-ai/file-processor/read/pptx` | `readPptx` returns slides, notes, theme colors and fonts, layouts with placeholder positions, and embedded pictures. `pptxExtractor` returns the same as text. Search for PowerPoint import, presentation template, slide layout. |
| Evaluate feature availability | `@jini-ai/core` | `evaluateFeatureFlag` defaults on when no environment, runtime or workspace override is supplied. |
| Load a site-runtime plugin with future manifest keys | `@jini-ai/plugins/host` | Manifest validation ignores unknown contribution keys and validates recognized contributions. |
| Enable Agent Plugins on installation | `@jini-ai/agent-plugins` | Bundled seeds and new uploads default on. Existing operator decisions are preserved during reseeding or replacement. |
| Validate a host's bundled-plugin selection file (shipped, default-enabled, soon and retired ids) | `@jini-ai/agent-plugins/site/bundled-selection` | `readBundledPluginSelection` returns the sets and maps the lifecycle takes and reports the bad row and field. No imports, so build scripts can use it. |
| Identify an image, audio or video type from its bytes | `@jini-ai/core/primitives` | `sniffBinaryMedia` reads a bounded prefix and returns the MIME type or undefined. Search for magic bytes, MIME sniffing, file type detection, upload validation. |
| Run every cleanup step even when one of them fails | `@jini-ai/core` | `runTeardownSteps` runs steps in reverse order and reports failures afterwards. `onTeardown` queues them on one host hook. Search for dispose, shutdown, test cleanup. |
| Open a link in a new browser tab safely | `@jini-ai/ui` | `openExternalUrl` opens with noopener and noreferrer and does nothing outside a browser. Search for external link, window.open. |
| Mount the Office plugin with host-selected page adapters and catalog tools | `@jini-ai/agent-plugins/office` | `mountOffice` in `office/ui/office.mjs`, optional `office/styles.css`, host callbacks `deleteDeck` and `onRequestDelete` for Slides, `onSaveFailed` for edits that could not be saved when a page closed, and workspace-bound `doc_list` / `sheet_list`. |
| Generate or edit OpenAI images | `@jini-ai/integrations/media-providers` | `createMediaDispatchEngine` for GPT Image medium quality, exact sizes, and batches of 1–4 |
| Generate or edit DeepInfra images | `@jini-ai/integrations/media-providers` | `createMediaDispatchEngine` for seeded batches and bounded asset downloads |
| Generate DeepInfra Pruna video | `@jini-ai/integrations/media-providers` | `createMediaDispatchEngine` for exact job polling, progress, local cancellation, and bounded authenticated MP4 content |
| Register DeepInfra image and video dispatch as a standalone provider contribution | `@jini-ai/integrations/media-providers/deepinfra` | `createDeepInfraMediaProviderContribution` |
| List the coding CLIs installed on this machine (Claude Code, Codex, Gemini CLI…) | `@jini-ai/agent-runtime` | `createNativeAgentRuntime()`, then `.detectAgents()` or `detectAgentsStream` for live results |
| List the models each installed CLI offers | `@jini-ai/agent-runtime` | `createNativeAgentRuntime()`, then `.probeAgentModels(…)` |
| Verify OpenCode provider IDs and distinguish settings defaults from recent-model history | `@jini-ai/agent-runtime` | `probeAgentModels(…)` or `detectAgents()`. Read the verified providers, configured default, and recent model from `VerifiedModelSettings`. |
| Compare cold and warm OpenCode startup | `@jini-ai/daemon` + `@jini-ai/agent-runtime` | Run log `startup-timing` events, optional `startupSpanSink`, or `packages/agent-runtime/scripts/time-opencode.mjs` for bare CLI runs |
| Stage private images for a CLI run | `@jini-ai/agent-runtime` | `stageCliImages`, `CliImage` |
| Get the command, args and env to launch a CLI for a run | `@jini-ai/agent-runtime` | `resolveAgentLaunch`, `planRun` |
| Surface built-in runtime abilities in the run system prompt | `@jini-ai/agent-runtime` + `@jini-ai/daemon` | `RuntimeAgentDef.runtimeCapabilities` and the executor overlay |
| Check whether a CLI is signed in | `@jini-ai/agent-runtime` | `probeAgentAuthStatus` |
| Plug agent detection and launch into the daemon's ports | `@jini-ai/agent-runtime` | `createAgentRuntimeBindings` |
| Reuse an agent CLI process across conversation turns | `@jini-ai/daemon` + `@jini-ai/agent-runtime` | `createAgentExecutor` with the default-on `liveChats` option, a 15-minute idle timeout, and [runtime-selected transports](packages/agent-runtime/source-map.md#live-chat-transports) |
| Resolve host-supplied native runtime policies before binding the executor | `@jini-ai/agent-runtime` | `createHostedAgentRuntime`, `HostedAgentRuntimeOptions` |
| Show a model picker with reasoning levels | `@jini-ai/agent-runtime/model-selection` | `concreteModelOptions`, `pickerReasoningLevels`, `defaultReasoningFor`, `validateRuntimeModelSelection` |
| Fetch the live model list from a vendor API | `@jini-ai/agent-runtime/model-catalog/live-discovery` | `createLiveModelDiscovery`, `fetchLiveClaudeModels` |
| Preserve an admitted model alias or pick the first concrete catalog model for a new launch | `@jini-ai/agent-runtime/model-discovery` | `resolveModelForLaunch` with the context launch policy "preserve-or-first-concrete" |
| Pick the model to launch, with an offline fallback | `@jini-ai/agent-runtime/model-discovery` | `createAgentModelDiscovery`, `resolveModelForLaunch` |
| Cache and queue slow CLI probes | `@jini-ai/agent-runtime/cli-probe-cache` | `createCliProbeCache`, `createCliProbeQueue` |
| Review all delete targets in one assistant message | `@jini-ai/agent-runtime` | `runProviderToolTurn`, `prepareDeleteMessage`, `DeleteApprovalPort`, `readDeleteRevision`, `createNativeDeleteHook`, `createMcpDeleteHook` Search for approve one delete that covers several files or bulk delete approval. |
| Check shell and native file deletes before launch | `@jini-ai/agent-runtime/native-tool-policy` | `executeNativeWithPolicy`, `classifyDeleteShell` |
| Gate direct and delegated MCP deletes before dispatch | `@jini-ai/mcp` | `createMcpToolServer`, `assembleRunToolHost` |
| Start a restricted or full-access OpenCode run with a fresh config home and an admitted provider map | `@jini-ai/daemon` | the agent executor run option openCodeIsolatedProviders (built on isolatedOpenCodeEnv from @jini-ai/agent-runtime) |
| Disable all Claude Code built-ins for an MCP-only run | `@jini-ai/daemon`, `@jini-ai/agent-runtime` | `disableNativeBuiltins: true` |
| Let an agent manage routines through the host scheduler and approval policy | `@jini-ai/daemon/http` | `createRoutineToolRegistrations` |
| Mount a native agent’s run-scoped command surface | `@jini-ai/daemon/host` | `createAssistantHost` with its MCP mountCommandSurface option |
| Offer tools supported by a run’s live frontend session | `@jini-ai/daemon/http` | `createFrontendControl().advertisesTool` |
| Decide which native tools and permissions a CLI run gets | `@jini-ai/agent-runtime/native-tool-policy` | `resolveNativeToolPolicy`, `assessNativeToolPolicy` |
| Offer the Full CLI access (Agent permissions) switches in chat settings | `@jini-ai/chat/react` | `useAgentPermissions` takes a host store and a runtime policy. Pass the exports of @jini-ai/agent-runtime/agent-permissions as the policy. |
| Turn the saved Agent permissions into run options | `@jini-ai/agent-runtime/agent-permissions` | `agentPermissionRunOptions` |
| Show approval cards before personal send/post/spend/delete tools and native deletes | `@jini-ai/mcp/federation/approvals` | `createAgentPermissionApprovals` takes a host confirmation port and returns the options for the agent executor. |
| Run a chat turn with tools through a local daemon (CLI or API key) | `@jini-ai/server` | `createLocalNodeDaemon` |
| Drive a test chat from Codex Cloud without a model key | `@jini-ai/agent-runtime` | `createNativeAgentRuntime`, `createAgentRuntimeBindings`, the [external driver host guide](packages/agent-runtime/docs/external-driver.md), and [Codex Cloud setup](packages/agent-runtime/README.md#running-ai-tests-in-codex-cloud) |
| Run one tool-calling turn on an API key, no CLI | `@jini-ai/agent-runtime/providers/tool-turn` | `runProviderToolTurn` |
| Keep any tool schema from failing a model request | `@jini-ai/core/provider-tool-schema` | `providerSafeToolSchema`, `withSafeToolRoots`. Search for anyOf at the top level, input_schema rejected, invalid function schema. |
| Proxy a model request with a host-held key and record usage and cost | `@jini-ai/agent-runtime/providers/model-broker` | `createModelBroker` |
| Let a local test process answer chat turns over an authenticated loopback port without a model key | `@jini-ai/agent-runtime/providers/external-driver` | `startExternalDriverRun`, `createExternalDriverClient` |
| Use an API key the user typed for one request, or a stored key | `@jini-ai/agent-runtime/providers/credentials` | `createRequestSuppliedExecutionCredentialPort`, `createStoredExecutionCredentialPort` |
| Ask for an API key inside the chat and save it | `@jini-ai/ui/mcp-ui/credential-card` | `buildPluginCredentialForm`, `applyPluginCredentialCard` |
| Show a card only a human can type a secret into | `@jini-ai/ui/mcp-ui/secret-card` | `defineSecretCardTool` |
| Save a provider API key once and give it to a chat CLI on every run | `@jini-ai/agent-plugins/connect`, `@jini-ai/agent-runtime/provider-env` | `createCliProviderKeySaveAdapter`, the `savedKeys` source, [wiring](packages/agent-runtime/README.md#keys-a-person-saves-once) |
| List and search the providers a CLI takes keys for, and which are saved | `@jini-ai/core/provider-keys` | `listProviderKeys`, `searchProviderKeys`, `providerKeyFields` with the runtime’s OpenCode table. Search for provider picker, models.dev providers, OpenCode API key. |
| Encrypt stored secrets | `@jini-ai/platform/secrets` | `AesGcmSecretSealer`, `sealWithPassphrase` |
| Let the agent search tools instead of loading every schema | `@jini-ai/mcp` | `createToolCatalogTools` |
| Set or clear the working directory for a local MCP server in Admin | `@jini-ai/admin/screens/settings/rules` | Optional Working directory control for stdio connections |
| Verify a saved local MCP command before granting access | `@jini-ai/mcp/federation/external-mcp-probe` | `createExternalMcpProbe` with `createExternalMcpStdioVerification` covers host approval, saved credentials, local launch and the access review's workspace-scoped listing cache. |
| Refresh roster MCP connections and tool schemas without restarting the host | `@jini-ai/mcp/federation` | `createFederationReloadCoordinator` and the existing roster-change notification |
| Resolve run-granted chat attachments for plugin MCP calls | `@jini-ai/mcp/federation` | `resolvePluginChatAttachment`, `FederationChatAttachmentPorts.maxBytes` (32 MiB default) |
| Permit an approved credential-free MCP endpoint on the LAN | `@jini-ai/mcp/federation/hosted` | Bind `HostedMcpStorePorts.allowLanHttp` for the exact endpoint at save and resolution |
| Build and query the tool catalog index | `@jini-ai/registry/tool-catalog/sqlite` | `searchToolCatalog`, `reseedToolCatalog`, `ensureToolCatalogTables` |
| Serve your tools to agents over MCP | `@jini-ai/mcp` | `startMcpHttpToolServer` |
| Connect a chat pane to a daemon in one call, both halves; a development warning names unwired controls | `@jini-ai/chat/react/chat-pane` + `@jini-ai/daemon/http` | `createDaemonChatPaneProps`, `createDaemonRuntimeAccess`, `chatPaneRoutes` |
| Drop in a chat pane with an agent/model picker | `@jini-ai/chat/react/chat-pane` | `ChatPane`, `AgentRuntimePicker`, `useChatPane` |
| Attach files through a labelled picker, send with user text, and expand completed tool calls | `@jini-ai/chat/react/chat-pane` | `ChatPane`, `toolCallDisplay: 'collapsed'` |
| Recover encoded or wrapped arguments to delegated MCP tools | `@jini-ai/mcp` | `createExecuteDelegatedToolTool`, `createExecuteReadonlyDelegatedToolTool` |
| Save chat conversations | `@jini-ai/chat/store/sqlite` | `createSqliteChatStore` |
| Let agents answer their approval cards in a host-enabled test and audit the responder | `@jini-ai/agent-door`, `@jini-ai/core` | `mountAgentDoor` or `createApprovalProposalStore` with `allowAgentSelfApproval`, an `auditResponse` sink, and `HumanConfirmSurfaceDeps.approvalCards` for live daemon cards |
| Read or change local access without exposing the shell credential | `@jini-ai/http-kit/local-access` | `createLocalAccessPack` with the host's settings tool policy |
| Track runs and gate tool calls behind approval | `@jini-ai/daemon` | `createRunLifecycle`, `createToolExecutor` |
| Format single-line run and bridge diagnostics | `@jini-ai/daemon` | `formatRunLogLine` |
| Let the owner list redacted native tool use and tool gaps through the shared audit reader. | `@jini-ai/observability/tool-audit/tool-registrations` | `buildToolGapsRegistrations`, `toolGapsAgentToolCatalog`, `toolGapsDerivedRisk` |
| Keep saving and finalize an assistant run after the client disconnects. | `@jini-ai/chat/server/run-finalizer` | `createAssistantRunFinalizer`, `assistantRunFinalizerFor` |
| Run host integration tests without installed agent CLIs | `@jini-ai/agent-runtime/testing` | `liveAgentFixture` returns invocation options and scripted replies for either live protocol |
| Start a live Claude stream-JSON fixture | `@jini-ai/agent-runtime/testing/claude` | Node CLI entry supporting the daemon's control frames and delete approvals |
| Start a live Codex app-server fixture | `@jini-ai/agent-runtime/testing/codex` | Node CLI entry supporting the daemon's JSON-RPC turns and delete approvals |
| Type a tool-using BYOK harness without loading an engine | `@jini-ai/agent-harness` | Shared types; `createAgentHarness` here only throws, naming the engine subpath to import |
| Offer saved API token tools and private entry | `@jini-ai/integrations/credentialed-http/tools` | `createSavedTokenTools` |
| Attach and detach a glue module | `@jini-ai/server` | `attachGlue` validates the manifest and feature policy, admits contributions and unwinds host cleanup |
| Embed OpenCode in a Node host | `@jini-ai/agent-harness/opencode` | `createAgentHarness` with isolated configuration, a provider relay, and a managed server; the OpenCode program installs with the package |
| Bundle OpenCode for own-key chat | `@jini-ai/agent-harness/opencode` | `createBundledOpenCode` supplies the engine and factory for the daemon’s own-key turn handler. |
| Embed Pi in a Node host | `@jini-ai/agent-harness/pi` | `createAgentHarness` with optional Pi peers and in-memory sessions |
| Ask once for the tools of a host MCP server that shows its own approval cards | `@jini-ai/agent-harness` | Set hostGated on that entry of mcpServers; the person's own servers are carded as before |
| Reuse live delete policy and Pi event mapping in an agent harness | `@jini-ai/agent-runtime/harness-hooks` | `NativeDeleteTurn`, `classifyDeleteShell`, `mapPiRpcEvent` |
| Start the scripted MCP fixture as a Node subprocess. | `@jini-ai/agent-runtime/eval/fake-mcp-cli` | Resolve this entry and pass it to Node to start the stdio fixture. |
| Run a scripted stdio MCP fixture and read its tool-call log. | `@jini-ai/agent-runtime/eval/fake-mcp` | `runFakeMcpServer`, `fakeMcpCalls` |
| Generate or inspect GenerateContent fixture responses. | `@jini-ai/agent-runtime/eval/fake-model/generate-content` | `googleTurnSse`, `generateContentWire` |
| Generate or inspect Messages API fixture responses. | `@jini-ai/agent-runtime/eval/fake-model/messages` | `anthropicTurnSse`, `messagesWire` |
| Serve scripted model turns on loopback and inspect returned tool results. | `@jini-ai/agent-runtime/eval/fake-model` | `startFakeModelServer`, `toolResultsIn` |
| Run an agent eval scenario, handle approval cards, and collect evidence. | `@jini-ai/agent-runtime/eval` | `scenario`, `ask`, `dumpEvidence`, `summarizeEvalReport` |
| Coordinate SQLite copy publication and readers, count sidecar bytes, and prune after verifying the newest copy. | `@jini-ai/db/sqlite` | `createCopyCoordinator`, `listMigrationCopies`, `pruneMigrationCopies`, `quickCheckSqliteCopy` |
| Host-configured SQLite read projection with a native authorizer and isolated query deadlines. | `@jini-ai/db/sql-query` | `createSqliteReadQuery` |
| Register agent tools for listing the read projection and running bounded SELECTs. | `@jini-ai/db/tools/sql-query` | `createSqliteReadQueryTools`, `SQLITE_READ_QUERY_CHAT_INSTRUCTIONS` |
| Host-configured SQLite changes with rollback previews, human approval, SQLite recovery snapshots and approved restore. | `@jini-ai/db/sql-write` | `createSqliteWriteCommands` |
| Register SQLite write and restore proposals for authorized owner runs. | `@jini-ai/db/tools/sql-write` | `createSqliteWriteTools`, `SQLITE_WRITE_CHAT_INSTRUCTIONS` |
| Keep owner chat sessions on a local host | `@jini-ai/daemon/host` | `createAssistantHost` |
| Let outside agents drive your app, with approvals | `@jini-ai/agent-door` | `mountAgentDoor`, `createApprovalRegistry`, `createRunObserver` |
| Expose page controls to an agent (WebMCP) | `@jini-ai/agentic` | `toWebMcpTools`, `executePageCapability` |
| Translate copy outside React | `@jini-ai/core/text` | `createStandaloneTranslate` reads the current locale, falls back per key and interpolates values |
| Install skills into a workspace or publish them to a host registry | `@jini-ai/agentic/skills/install` | `createSkillInstaller` with optional registry publishing, source catalog and compatibility policy. A workspace installer can also check and apply updates of a skill installed from GitHub. |
| Install, activate and remove plugins | `@jini-ai/agent-plugins/lifecycle` | `createAgentPluginLifecycle` |
| Install a plugin catalog with one installed-identity read | `@jini-ai/agent-plugins/lifecycle` | `createAgentPluginLifecycle`: call installAgentPluginBatch; bind identityAdmissionBatch to the plugin host's withInstallIdentityBatch |
| Read a plugin package's id and version without extracting it | `@jini-ai/agent-plugins/lifecycle` | `createAgentPluginLifecycle`: call readAgentPluginArchiveIdentity; `AgentPluginArchiveIdentity` |
| Export a folder as a ZIP | `@jini-ai/agent-plugins/folder-zip`, `@jini-ai/agent-plugins/folder-zip/node` | Pass `maxFiles` in the second argument to `zipFolderFiles` or `zipLocalFolder` to raise the 4,096-entry default up to 65,535. The Node traversal counts directories toward its limit. |
| Restore many plugin switches at once, read plugins with their on/off verdict, or tell whether plugins changed | `@jini-ai/agent-plugins/lifecycle` | setAgentPluginsEnabled, listInstalledAgentPluginsWithState (pluginId, enabledOnly), listInstalledAgentPluginNames, isAgentPluginEnabled, readAgentPluginsRevision (pass skillRoots to cover installed skills) from `createAgentPluginLifecycle`. Refresh guidance and tools only when the revision changes; pass the listing to findTrustedPluginPackages as listed. |
| Remove old bundled plugin revisions at start | `@jini-ai/agent-plugins/lifecycle` | Pass `pruneSupersededBundled: true` to seedBundledAgentPlugins; edited, user-installed and mid-update copies stay. |
| Start without repacking unchanged bundled plugins | `@jini-ai/agent-plugins/lifecycle` | Automatic in seedBundledAgentPlugins; pass sourceVersion when the sources are inside an `.asar` archive. |
| Serve an agent plugin over stdio | `@jini-ai/agent-plugins/lifecycle` | `servePluginStdio` |
| Queue a fenced delivery in a synchronous SQLite transaction | `@jini-ai/infra/events/outbox/sql` | `createSyncSqliteFencedEnqueue` writes to the same table as the fenced worker. |
| Keep a desktop notification inbox | `@jini-ai/infra/notifications` | `createDesktopNotifications` and `createSqliteNotificationStore` preserve read state, honor quiet hours, and give each delivery a stable ID. There is no Electron system-notification channel or click callback yet: the host shows the alert and opens the page. Search for desktop notification or alert. |
| Share notification contracts with browser code | `@jini-ai/infra/notifications/types` | `NotificationEvent`, `NotificationPreferences`, `NotificationStore`, `notificationSeverities` |
| Keep legacy plugin stdio error responses | `@jini-ai/agent-plugins/lifecycle` | Pass `legacyErrors: true` to `servePluginStdio`. |
| Render a page heading with optional context, description and actions | `@jini-ai/admin/react/shell` | `PageHeader`, `PageHeaderProps` |
| Discover browser drivers by their declared plugin capability | `@jini-ai/agent-plugins/lifecycle` | `providesBrowserDriver` |
| Read bounded resources from an installed agent plugin | `@jini-ai/agent-plugins/lifecycle` | `createAgentPluginLifecycle` |
| Read chart labels and preferred defaults declared in plugin manifests | `@jini-ai/plugins/host/node`, `@jini-ai/ui/charts` | `admitBrowserProviderAssets`, `selectChartProviders` |
| Learn whether a mounted chart was drawn or fell back to its table | `@jini-ai/ui/charts/react`, `@jini-ai/ui/charts/browser` | `ChartDrawReportContext`, `ChartDrawOutcome`, `MountChartOptions.onSettled` |
| Ask a renderer to confirm a surface was drawn | `@jini-ai/protocol/a2ui` | `A2UI_RENDER_RECEIPT_PROPERTY`, `A2UI_RENDER_RECEIPT_ACTION`, `buildRenderReceiptMessage` |
| Edit source with syntax colors, line numbers and line navigation | `@jini-ai/ui/code-editor` | `CodeEditor`, `CodeEditorProps` |
| Align before-and-after file lines for side-by-side display | `@jini-ai/ui/file-diff` | `fileDiff`, `DiffRow`, `FileDiffResult` |
| Read original CSV and workbook cells for trusted imports | `@jini-ai/file-processor` | `createFileReader` |
| Keep original text in owner-selected metadata files | `@jini-ai/file-processor` | `createFileReader` |
| Serve local plugin tool handlers through the MCP SDK | `@jini-ai/mcp/plugin-stdio` | `servePluginStdio` |
| Read PDF, Word or Excel files for the agent | `@jini-ai/file-processor` | `createFileReader`, `buildFileReadTool` |
| Export a PDF | `@jini-ai/file-processor/write/pdf` | `pdfExporter`, `mergePdfs` |
| Inspect, edit and render PDFs with host-selected engines | `@jini-ai/office/pdf` | `createPdf`, `PdfDocumentPort`, `PdfSigningPort` |
| Fill PDF drafts, capture signatures and open signed copies | `@jini-ai/office/pdf/signing`, `@jini-ai/office/pdf/tools`, Office PDF page | Signing service, PDF tool registrations and `mountPdf` |
| Make filled PDF fields permanent on the page | `@jini-ai/file-processor/write/pdf` | `flattenPdf` |
| Save every field of a credential set in one sealed write | `@jini-ai/platform/secrets/credential-sets` | `SecretsVaultService.put`, with one payload and an expected revision |
| Keep agent notes and memory | `@jini-ai/memory` | `createNoteStore` |
| Full-text search over app content | `@jini-ai/search` | `createSearchService`, `createSearchIndexer` |
| Push-to-talk voice input | `@jini-ai/voice/react` | `PushToTalkMicButton`, `usePushToTalk`, `useComposerVoiceInput` |
| On-device browser dictation with a visible language-pack download | `@jini-ai/voice/browser` | `createOnDeviceWebSpeechVoiceSource`, whose readiness can be subscribed to. Search for on-device speech, speech pack, language not available. |
| Live words while speaking in a web page, from the server's recognizer | `@jini-ai/voice/http`, `@jini-ai/voice/browser` | `createSpeechStreamHttpHandler` on the server, `createHttpSpeechStreamOpener` in the page. Search for streaming transcription, live captions, speech over HTTP, Mac speech helper. |
| Run untrusted code in a worker | `@jini-ai/sandbox/node-worker` | `runInWorkerSandbox` |
| Make extra worker calls wait for a slot | `@jini-ai/sandbox/node-worker` | `createQueuedWorkerCapacity` |
| Sign in with OAuth and PKCE | `@jini-ai/oauth` | `createPkcePair` |
| Report a [vendor or CLI failure](docs/failure-record.md) in a run or chat notice | `@jini-ai/core/redaction` | `FailureRecord`, `fromHttpResponse`, `fromChildExit`, `fromThrown`, `failureReason` |
| Import the SQLite trace server entry across plugin releases | `@jini-ai/provider-plugins/observability-sqlite-trace/server` | The exact server module sealed by the installed manifest |
| Page through a run's timeline and memory evidence (SQLite trace plugin) | `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | `readTraceTimeline`, `readTraceMemory` |
| Find what is slow from a local trace | `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | `readTraceTimings`, `readSlowestTraces`; or `trace-run.mjs <file> --timings` |
| Theme tokens and a light/dark appearance setting | `@jini-ai/theming` | `themeTokens`, `defaultTheme`, `defaultAppearance` |
| Read process census results and failures | `@jini-ai/platform/process` | `readProcessCensus` |
| Capture bounded binary stdout | `@jini-ai/platform/shell` | `execFileBufferedBytes` |
| Guard a raw Node HTTP listener and upgrades | `@jini-ai/http-kit/local-access` | `createNodeLocalAccess` |
| Spawn processes on Node | `@jini-ai/node-adapters/process` | `createSpawnPort`, `createProcessControlPort` |
| Launch your server as a desktop sidecar | `@jini-ai/desktop-host` | `createNodeSidecarLauncher` |
| Publish a deploy | `@jini-ai/devops/deploy` | `publishDeploy` |
| Deliver webhooks with retries | `@jini-ai/integrations/webhooks` | `startWebhookDeliveryWorker` |
| Send a plain-text message to a Slack, Discord or (opt-in) other https webhook | `@jini-ai/integrations/webhooks` | `sendTextNotification`; allowAnyHttps posts `{ text }` to another public https link through the egress-checked fetch your host supplies. |
| Send a Slack message from an agent | `@jini-ai/agent-plugins/slack` | The `jini/slack` plugin receives direct and allowed channel messages over Socket Mode and sends approved threaded replies. Search for Slack posting, chat integrations, connected apps. |
| Build an admin shell and side navigation | `@jini-ai/admin/react/shell` | `AdminShell`, `useAdminShellSession`. Search for dashboard layout, admin navigation, sidebar. |
| Collect privacy-aware web analytics or record a page view | `@jini-ai/analytics` | `ingestHit`, `AnalyticsPrivacyPolicy`. Search for analytics beacon, traffic, pageview, UTM. |
| Store and track generated files from an agent run | `@jini-ai/artifacts` | `ArtifactStore`, `createInMemoryArtifactStore`. Search for generated assets, deliverables, artifact metadata. |
| Build a visual design canvas with screens and flows | `@jini-ai/canvas` | `createDesignCanvas`, `stepFlow`, `arrangeBoard`. Search for board layout, prototypes, screen flows. |
| Supply interchangeable auth, storage, or payment providers | `@jini-ai/capability-providers` | `AuthProviderToken`, `StorageProviderToken`, `PaymentsProviderToken`. Search for provider ports, adapters, dependency injection. |
| Register CLI commands and parse flags | `@jini-ai/cli` | `CommandRegistry`, `parseFlags`, `positionalArgs`. Search for command-line arguments, options, subcommands. |
| Accept public form submissions and validate field values | `@jini-ai/cms-forms` | `submitForm`, `validateSubmissionPayload`. To keep forms in the host's own store, implement `FormDefinitionRepoPort` and `FormSubmissionRepoPort`; the admin screens reach your routes through the admin package's forms client. Search for contact forms, anonymous submissions, field validation or bring your own database. |
| Start a hosted checkout or pay an order | `@jini-ai/commerce` | `checkout`, `payOrder`. Search for payment provider, storefront, commerce order. |
| Show cookie consent and manage consent state on a website | `@jini-ai/cookie-consent/site/runtime` | `createSiteConsentRuntime`. Search for privacy preferences, cookie banner, public site consent. |
| Read an event-stream response incrementally | `@jini-ai/core/primitives` | `decodeSseStream`, `decodeSseFrames`, `parseSseRecord`. Search for SSE, server-sent events, event framing. |
| Connect a SQLite or Postgres-backed storage kernel | `@jini-ai/db/kernel` | `buildKernel`, `KyselyKernel`. Search for database driver, SQL, storage adapter, transactions. |
| Group process memory by parent PID | `@jini-ai/observability/support-bundle` | `selectProcessTree`, `aggregateProcessMemory`. Search for process descendants, RSS totals, memory diagnostics. |
| Define and mount JSON HTTP routes | `@jini-ai/http-kit` | `defineJsonRoute`, `mountJsonRoute`, `mountPackHttp`. Search for route registration, Express, route packs. |
| Enqueue an event transactionally with idempotency | `@jini-ai/infra/events/outbox/sql` | `createSqlFencedOutbox`, `withSqlFencedOutboxTransaction`. Search for event receipts, durable outbox, fenced claims. |
| Load and validate app plugin manifests | `@jini-ai/plugins/host` | `validateManifest`, `createHookRegistry`. Search for extension hooks, plugin lifecycle, manifest validation. |
| Add an inbox for notifications in a React Native app | `@jini-ai/rn-app-modules/notifications` | `NotificationsInboxView`. Search for mobile notifications, notification center. |
| Supervise a daemon process across restarts and shutdown | `@jini-ai/sidecar/supervisor` | `createDaemonSupervisor`. Search for child lifecycle, sidecar, daemon restart. |
| Restart a helper child process with backoff and a rolling retry limit | `@jini-ai/platform/process` | `createHelperProcessSupervisor` with a fresh start callback, lifecycle hooks, clock and scheduler. |
| Teach the assistant how your app works and where each request goes | `@jini-ai/agent-plugins` README, "App playbook plugin (template)" | An always-loaded plugin your app owns; your host reads alwaysLoaded and adds the skill to its prompt overlay. |
| Replace better-sqlite3 with Node's built-in SQLite | `@jini-ai/db/kernel/sqlite` | `openNodeSqliteClient`: raw/pluck rows, Buffer blobs, `SQLITE_*` codes, serialize, read-only snapshots. No safeIntegers, aggregate or loadExtension. |
| Add a command palette, tabbed dialog, or resource board | `@jini-ai/ui` | `CommandPalette`, `TabbedDialog`, `ResourceBoard`. Search for keyboard commands, modal tabs, item boards. |
| Let people drop, paste or browse files, with your own "Add files" button too | `@jini-ai/ui` | `FileDropzone`; pass pickerRef (`FileDropzonePicker`) to open the file dialog from a control outside the zone. |
| Add buttons, form controls, menus, and confirmation dialogs | `@jini-ai/ui-kit/react` | `Button`, `TextField`, `Select`, `Menu`, `ConfirmDialog`. Search for React controls, input components, modal confirmation. |
| Authenticate users, validate sessions, and check permissions | `@jini-ai/user-management/server` | `login`, `validateSession`, `authorize`. Search for identity, roles, grants, access control. |
| Apply agent edits and undo a turn's changes | `@jini-ai/vibecoding` | `applyEdits`, `createTurnChangeReceipt`, `undoTurnChangeReceipt`. Search for edit history, patch application, undo. |
| Identify and store uploaded media in a CMS | `@jini-ai/cms/media` | `MediaRecord`, `AssetBlobRecord`, `computeBlobStorageKey`. Search for media library, asset metadata, blob storage. |
| List installable Jini plugins in a marketplace | `@jini-ai/plugin-catalog/catalog` | The catalog JSON asset lists independently installed plugins. Search for plugin discovery, extension catalog, marketplace metadata. |
| Consume run events and decode API errors | `@jini-ai/protocol` | `RunEvent`, `EventLog`, `decodeApiError`. Search for wire contract, run status, error envelope. |
| Find and install an app connector | `@jini-ai/connectors/tools` | `getConnectorsAgentToolCatalog`, `createConnectorToolHandlers` wire the find_connector and connect_connector tools. Search for MCP registry, connector discovery, install, approval. |
| Warn or stop when the disk or storage is nearly full before writing | `@jini-ai/db/data-modules`, `@jini-ai/db/sqlite` | `checkDiskHeadroom` reports free and required bytes; `assertDatabaseCopySpace` throws `DatabaseDiskSpaceError` before a database copy. These are checks before a write, not a background monitor or a UI banner. Search for low disk space, disk full, storage quota or free space. |
| Screenshot a web page, including an unpublished draft | `@jini-ai/integrations/web-screenshot/web-screenshot`, `@jini-ai/observability/web-evidence/web-screenshot/agent-tools` | `createWebScreenshotService` captures a URL or a draft target; `createWebScreenshotCatalog` describes the `web_screenshot_page` tool. For a draft, pass `createOwnSiteOpener` (`@jini-ai/integrations/web-screenshot/own-site-opener`) a `resolvePreviewPath` that returns your preview route. Search for capture a preview of a draft, visual check before publishing or screenshot by entry ID. |
| Scrub keys and passwords out of saved chats, logs or errors | `@jini-ai/core/redaction`, `@jini-ai/chat/core` | `redactSecrets` for any text; `redactUserText` and `redactUserMessage` for chat messages. The chat SQLite store (`@jini-ai/chat/store/legacy/sqlite`) redacts user text on save. Search for remove API keys, mask tokens, sanitize transcript or secret leak. |
| Redact secrets from streaming output as it arrives | `@jini-ai/core/redaction` | `createStreamingRedactor` catches a secret split across chunks. For live replies, `vendorKeys: true` masks provider keys and returns text during push; `redactVendorKeys` is the batch form. Search for streaming redaction, redact stream or mask live output. |
| Drag and drop files or a whole folder into a chat | `@jini-ai/ui/browser`, `@jini-ai/admin/screens/fs-files/use-folder-drop.hooks` | `useFileDropTarget` expands dropped folders into files (the chat pane already uses it). On desktop, the admin folder-drop hook and `folder-drop-port` link the folder path instead. Search for drop a directory, folder upload or attach a folder. |
| Show where an image or media file is used before deleting it | `@jini-ai/cms/media/site/where-used`, `@jini-ai/cms/admin-http/routes/media/where-used` | `findMediaWhereUsed` and `mediaWhereUsedRoute`. Search for is this image used, references, usage or orphaned media. |
| Return one page of rows plus a next cursor | `@jini-ai/core/list-page`, `@jini-ai/core/keyset-cursor` | `parseListPageRequest`, `pageFromOverfetch`, `pageFromArray` and `listPageForModel`, which tells an agent the list is not complete. The limit counts rows, not bytes. Search for pagination, as many rows as fit, truncated results or load more. |
| Keep local trace files small | `@jini-ai/provider-plugins/observability-sqlite-trace` | Set `maxAgeMs` and `maxBytes` in the `sqlite_trace` provider settings. Search for trace retention, prune old traces, database growing or log size limit. |
| Write an error or incident log that rotates by size | `@jini-ai/observability/log-file` | `createDurableIncidentFileSink` writes rotating JSONL and acknowledges each write. Search for rotating log file, log rotation or cap log size. |
| Warn about a loop, a busy processor, repeated freezes or growing memory or storage | `@jini-ai/observability/server`, `@jini-ai/observability` | In a server, pass `warnings: { sink }` to `createObservabilityServer`. Elsewhere `createRunawayWatch`: report calls and freezes, tick once a minute. Both call your sink to show, interrupt and end. Search for runaway request, stuck loop, high CPU, memory leak or background work that does not stop. |
| Keep the selected tab in the page address | `@jini-ai/core/text` | `resolveActiveTabId` reads and checks the tab; admin screens write it back by replacing the current route with ?tab=…. Search for deep link to a tab, remember tab or tab in URL. |
| Show a failed screen or lazy view with a Try again button | `@jini-ai/ui`, `@jini-ai/core/recoverable-lazy` | `KitErrorBoundary` (render errors, `onRetry`) and `createRecoverableLazy` (failed lazy imports). Search for could not load, try again, retry button or error boundary. |
| List installed plugins and the skills inside them for an agent | `@jini-ai/agent-plugins/lifecycle/host-tools` | `buildAgentPluginSearchRegistrations` adds a local plugin search tool, which returns each plugin's bundled skills. Search for list plugin skills, what can my plugins do or skill discovery. |
| Give runs on an API key (no CLI) web search | `@jini-ai/agent-plugins/web-search`, `@jini-ai/daemon/http` | Activate the `jini/web-search` plugin for the `web_search` tool, or mount `createResearchSearchRoute` for a host search endpoint. Search for web search for BYOK, internet search or research tool. |
| Close a person's live chat processes (sign-out, access removed) | `@jini-ai/daemon` | The agent executor from `createAgentExecutor` closes live chats by principal or chat id: only idle ones, after the current turn, or for a full shutdown. Search for end sessions for a user, kill warm sessions or revoke access. |
| Fetch a public image or URL safely and check what came back | `@jini-ai/cms/media/import`, `@jini-ai/platform` | `fetchImage` enforces https, type and size rules through your guarded HTTP client; `assertSafePublicUrl` and `createValidatingLookup` block private addresses. Search for SSRF, safe download, remote image import or validate content type. |
| Let an agent download files and keep a receipt with each SHA-256 | `@jini-ai/cms/media` | `createDownloadToolRegistrations` saves to the library or a folder and returns a `DownloadReceipt` with the hash; persist it from the saved callback. Search for download history, checksum, remember downloads or hash. |
| Draft an email for review and send it as a separate approved step | `@jini-ai/agent-plugins/gmail` | The `jini/gmail` tools `mail.create_draft`, `mail.update_draft` and `mail.send_draft`. Search for email draft, approve before sending or send later. |
| Add checklists to a document editor | `@jini-ai/office/docs/tiptap` | The TipTap document editor includes task lists (the Checklist toolbar button). Search for checkbox list, to-do list or task list in documents. |
| Restart a crashed daemon and reconnect to it | `@jini-ai/sidecar/supervisor`, `@jini-ai/sidecar/respawn-policy` | `createDaemonSupervisor` with `createRespawnPolicy` for capped restarts. Search for crash recovery, auto restart, watchdog or reconnect. |
| Run AI tests (scripted eval scenarios) against your agent | `@jini-ai/agent-runtime/eval` | See also the fake model server and the Codex Cloud test chat rows above. Search for AI tests, agent evals or end-to-end model testing. |
| Show how much memory background processes use | `@jini-ai/platform/process`, `@jini-ai/observability/support-bundle` | `listProcessUsage` gives CPU and memory per process; `selectProcessTree` and `aggregateProcessMemory` total a tree. Search for memory usage, background processes, RAM or leak. |
| Let an agent see and control the desktop (computer use) | `@jini-ai/computer-use`, `@jini-ai/computer-use/cua` | `createComputerUseService` runs a person-granted, audited control session; `createCuaDriver` drives the desktop. Search for desktop control, screen control, click and type or GUI automation. |
| Read or write subtitle files (SRT, WebVTT) | `@jini-ai/file-processor/captions` | `parseCaptions` and `writeCaptions`. Search for captions, subtitles or transcripts with timestamps. |
| Strip location and other metadata from photos and PDFs | `@jini-ai/file-processor/metadata/image`, `@jini-ai/file-processor/metadata/pdf` | `stripImageMetadata` and `stripPdfMetadata`. Search for EXIF, GPS data, privacy or clean uploads. |
| Open a terminal (PTY) from your app | `@jini-ai/platform` | `createTerminalService` manages PTY sessions. Search for terminal, shell, console or command line panel. |
| Write files so a crash never leaves half a file | `@jini-ai/platform/fs` | `writeFileAtomic` and `writeFileAtomicAsync`, plus file locks. Search for atomic write, safe save or corrupted file. |
| Recover a forgotten owner password | `@jini-ai/user-management/server` | `issueRecoveryCodes`, `recoverOwner` and `resetOwnerPassword`. Search for recovery codes, forgot password, locked out or account reset. |
| Run a local program with only the folders you allow | `@jini-ai/platform/sandbox` | `createConfinement` and `runConfined`, with macOS and Linux adapters. Search for sandbox, confine, isolate or untrusted program. |
| Keep a calendar with repeating events | `@jini-ai/agent-plugins/calendar` | The `jini/calendar` plugin stores workspace events and expands recurrences. Search for calendar, events, appointments, reminders or recurring events. |
| Read an email inbox and send approved replies (IMAP and SMTP) | `@jini-ai/agent-plugins/email` | The `jini/email` plugin reads authenticated messages and sends only approved threaded replies. Search for mail, inbox, support email or reply to email. |
| Talk to the agent over Slack, Telegram or other chat apps | `@jini-ai/agent-plugins/slack`, `@jini-ai/agent-plugins/telegram` | The `jini/slack` and `jini/telegram` plugins receive allowed messages and send approved replies; the plugin tables below list more channels. Search for chat bot, messaging, DM or bridge. |
| Record a meeting and let the agent use the transcript | `@jini-ai/agent-plugins/meetings` | The `jini/meetings` plugin records private microphone audio and asks before sharing the transcript. Search for meeting notes, recorder or minutes. |
| Add standing instructions the user wrote to every run | `@jini-ai/agent-runtime/custom-instructions` | `resolveCustomInstructions` and `formatCustomInstructionsOverlay`. Search for custom instructions, system prompt preferences or user rules. |

## Jini first

Run `jini-first search "<words>"` before planning reusable app code. Install the
guard from `@jini-ai/devops/jini-first` to catch duplicate capabilities in PRs
and Claude Code. Ask the Jini steward to register a genuine gap on the app base
branch and approve the PR with the gap label.

| I want to… | Entry point | Use | Guard keywords | Guard dependencies | Guard signals |
|---|---|---|---|---|---|
| Parse CSV lead imports and other delimited tables | `@jini-ai/file-processor` | `createFileReader` | csv parser, lead import | papaparse | |
| Write and merge PDF files | `@jini-ai/file-processor/write/pdf` | `pdfExporter` | pdf export library | pdf-lib | |
| Read spreadsheet tables from Excel workbooks | `@jini-ai/file-processor/read/xlsx` | `xlsxExtractor` | spreadsheets plugin, spreadsheet parser, arquero | | |
| Serve an MCP tool over stdio JSON-RPC | `@jini-ai/mcp` | `createMcpToolServer` | stdio jsonrpc, mcp tool server |
| Schedule and persist cron routines and compute the next occurrence | `@jini-ai/daemon` | `RoutineService` | scheduler, croner, node cron, next occurrence | node-cron, croner | setInterval |
| Deliver webhooks through a stored destination | `@jini-ai/integrations/webhooks` | `startWebhookDeliveryWorker` | webhook delivery | @slack/webhook | https://hooks.slack.com/services/, https://discord.com/api/webhooks/, https://discordapp.com/api/webhooks/ |
| Persist and search agent notes and memory | `@jini-ai/memory` | `createNoteStore` | packages memory, agent memory, note store |
| Capture push-to-talk microphone input | `@jini-ai/voice/react` | `usePushToTalk` | push to talk |
| Stream job events using server-sent events (SSE) | `@jini-ai/http-kit` | `createSseChannel` | job events, server sent events, sse channel |
| Record command execution history | `@jini-ai/core` | `CommandHistoryRecorder` | command history, history recorder, history actions, stored history |
| Store and refresh OAuth tokens in a vault | `@jini-ai/integrations/api-connections` | `createVaultOAuthTokenStore` | oauth token store, oauth store |
| Load Jini's Recharts chart provider | `@jini-ai/agent-plugins/charts-recharts` | | charts recharts, recharts source |
| Load Jini's ECharts chart provider | `@jini-ai/agent-plugins/charts-echarts` | | charts echarts |
| Check app changes for reusable Jini capabilities | `@jini-ai/devops/jini-first` | `loadCapabilities`, `createCapabilityMatcher` | jini first guard |
| Check copied source for new generic exports and verify owner-approved gaps and import claims | `@jini-ai/devops/jini-first` | `jini-first check --base <ref>` |
| Warn before an agent writes a file matching a shared capability | `@jini-ai/devops/jini-first` | `jini-first hook --warn` |

## Looking for X?

| Task | Entry point | Use |
|---|---|---|
| Cancel a stalled bounded MCP response read | `@jini-ai/mcp/federation` | `createFetchMcpHttpExchange` |
| Bind surface callbacks to MCP UI and choose the undelivered status | `@jini-ai/daemon/http` | `deliverSurfaceCallback` |
| Distinguish SQLite transaction start failures from body failures | `@jini-ai/db/sqlite` | `SqliteClientError`, `withSqliteTransaction` |
| Replay SQLite events in bounded pages and find a retained event by id | `@jini-ai/daemon/store/event-log/sqlite` | `createKernelSqliteEventLog`, `createSqliteEventLog` |
| Find the start of a requested local date, including skipped dates | `@jini-ai/daemon` | `localDateStart` |
| Give an authorized plugin page its workspace timezone | `@jini-ai/http-kit/agent-plugin-pages` | `createAgentPluginPageHandler`, `registerAgentPluginPageRoutes` |
| Read a plugin ZIP with an injected yauzl module | `@jini-ai/agent-plugins/lifecycle/yauzl` | `createYauzlAgentPluginArchiveReader` |
| Read a bounded plugin archive and reject special entries | `@jini-ai/plugins/host/node/archive-reader` | `createPluginArchiveReader` |
| Sync host-owned bundled site-plugin versions by package digest before activation through the bundledSitePlugins runtime option | `@jini-ai/plugins/host/node` | `createPluginRuntimeCore`, `syncBundledSitePlugin` |
| Read a document ZIP | `@jini-ai/cms/media/site/document-archive` | `createDocumentArchiveReader` |
| Exit a child process on parent death or reparenting | `@jini-ai/sidecar` | `startOwnParentWatchdog` |
| Run graceful child shutdown on parent death, reparenting or lifetime-pipe EOF | `@jini-ai/sidecar` | `watchParentDeath` |
| Route desktop quit signals and decide when to quit | `@jini-ai/desktop-host/shutdown` | `routeQuitSignals`, `decideBeforeQuit` |
| Stop the supervised child process tree | `@jini-ai/sidecar/supervisor` | Call `createDaemonSupervisor(...).shutdown()` with the Node adapter’s `.terminateProcess` |
| Supply tree teardown on Node | `@jini-ai/sidecar/supervisor/node` | `createNodeDaemonProcessAdapter` |
| Decode inbound SSE with the canonical framing implementation | `@jini-ai/core/primitives` | `decodeSseFrames`, `decodeSseStream`, `parseSseRecord` |
| Interpret provider SSE as JSON | `@jini-ai/agent-runtime/providers/sse-decode` | Re-exports core framing and adds `parseSseJsonRecord` |
| Notifications inbox | `@jini-ai/infra/notifications`, `@jini-ai/rn-app-modules/notifications` | Desktop: `createDesktopNotifications` keeps the inbox and read state (the host draws it). React Native: `NotificationsInboxView`. There is no ready-made web inbox screen. |

[More tasks](CAPABILITIES-INDEX.md#looking-for-x) · [All exports, runtimes and app imports](CAPABILITIES-INDEX.md)

## How Jini works

Jini defines ports for storage, AI providers, transport and rendering. Supply implementations in the host or use [standard bindings](#optional-host-bindings).

### Unreleased changes and host upgrades

This checkout may be ahead of npm. Check the package archive and changelog for your pinned release before upgrading related packages together.

**Not yet released (not in 0.7.46).** These are merged or in review. Do not rely on them until a later version is on npm.

Host upgrade notes:

- `@jini-ai/daemon`: a consent-only run now fails with `NATIVE_TOOL_APPROVAL_REQUIRED` and lists the keys in `error.details.keys` (it was `NATIVE_TOOL_POLICY_UNSUPPORTED`). Update any check on the old code.
- `@jini-ai/cms`: page HTML saves are atomic and the `defaultPageSkeleton` route dependency is no longer read.

New and changed behavior:

- `@jini-ai/core`: `redactCardNumbers` masks payment card numbers; `isRetiredAgentId`; `stripControlSequences` accepts `sgrOnly`; a warning when a `confirmation: 'policy'` tool is registered without `applyApprovalPolicy`.
- `@jini-ai/core`, `@jini-ai/cms`: model detection passes `identityKind` and `resolvedId`, so an alias and its resolved model show as one picker entry.
- `@jini-ai/core`, `@jini-ai/cms`, `@jini-ai/user-management`: members can be created and re-enabled (`memberCreateRoute`, `memberEnableRoute`, `enableMember`, `members_enable`).
- `@jini-ai/daemon`: `lifecycle.start()` takes optional `watchdog` settings; the inactivity watchdog also stops agent CLI processes; chat uploads survive removal of the attachment folder.
- `@jini-ai/agent-runtime`: a failed ACP or OpenCode run says why; the Antigravity offline model list includes the Gemini Neon, Carbon, Helium and Hydrogen models, with XHigh as an effort level.
- `@jini-ai/chat`: a failed turn shows one short message with a code and keeps the details behind "Copy details"; plain wording for a disconnected frontend and "Finished with N tool errors"; host tool titles in the transcript; better automatic chat titles; `ChatPane` accepts `reporter`.
- `@jini-ai/ui`: `KitErrorBoundary` accepts `resetKey`; saving an API key sends protocol, provider and base URL; the source editor stays open when a save is refused.
- `@jini-ai/admin`: the page editor shows the server's message and code on load errors; the external server tool picker handles a `*` grant.
- `@jini-ai/cms`, `@jini-ai/admin`: the widget "where used" list shows kinds and titles; route hosts can pass `postRepo`.
- `@jini-ai/mcp`: tool descriptions say approval cards appear on their own.
- `@jini-ai/agentic`: the render tool result says the visual is not confirmed as drawn.
- `@jini-ai/vibecoding`: capture reads an unchanged object once.
- `@jini-ai/agent-plugins`: the Office editors save the last edits when a tab or window closes (the Slides editor takes an optional `guardClose` port).
- Canvas document editor: font, size and color are kept when a saved document is reopened.

In compact rows, join the package, prefix and **one** space-separated subpath with `/`. A dot omits the prefix. For example, under `@jini-ai/core`, prefix `errors` and leaf `error-id` mean `@jini-ai/core/errors/error-id`. Wildcards denote file families. The guard requires a row for every public path in both files and checks documented export names against source.

**Static imports** in the [index](CAPABILITIES-INDEX.md) are a 2026-12-18 snapshot of direct source imports and re-exports, including types. A dash means no match in that scan. See the index for scope.

## engine · `@jini-ai/core`

[README](packages/core/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicore)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/agent-plugins/scheduler` | Scheduler plugin manifest and workspace tools. | asset |
| `@jini-ai/agent-plugins/scheduler/*` | Scheduler handlers, page, skill and agent tool assets. | asset |
| `@jini-ai/agent-plugins/meta-description/*` | Packaged metadata drafting skill. | asset |
| `@jini-ai/agent-plugins/search-visibility` | Search visibility plugin manifest. | asset |
| `@jini-ai/agent-plugins/search-visibility/*` | Citation reports, sitemap analysis, and entity graph tools. | asset |
| `@jini-ai/agent-plugins/scheduler/notify/core` | Route deliveries and fill ahead-capable channels. | `createNotificationRouter`, `createChatChannel`, `createEmailChannel`, `createRemoteChannel` |
| `@jini-ai/agent-plugins/scheduler/notify/macos` | Deliver and arm native macOS notifications using the host’s bundle identity. | `createMacOSChannel` |
| `@jini-ai/core/contracts/site/notification-channel` | Portable contracts for native and remote notification channels. | `Notice`, `AheadNotice`, `NoticeSeverity`, `NotificationChannel` |
| `@jini-ai/core/contracts/site/routines` | Store routine schedules with optional extended cron syntax. | `RoutineSchedule` |
| `@jini-ai/core` | Compose packs, register tools and share authorization and redaction rules. | `token`, `bindings`, `definePack`, `createDaemon`, `createToolRegistry` |
| `@jini-ai/core` | Validate and freeze reversible command previews for a host-owned transaction journal. | `Actor`, `Target`, `Preview`, `CommandCommit`, `CommandJournal`, `ReversibleCommand`, `LifecycleTools`, `validateCommandPreview` |
| `@jini-ai/core/testing/command-journal` | Check transaction and invocation transition semantics against a host store or the in-memory invocation reference. | `commandJournalConformance`, `CommandJournalFixture`, `commandInvocationJournalConformance`, `createInMemoryCommandInvocationJournal` |
| `@jini-ai/daemon` | Freeze reversible command targets before approval and recover authenticated invocations through a host transaction journal. | `createCommandLifecycle`, `CommandLifecycleOptions`, `createToolExecutor` |
| `@jini-ai/core/package.json` | Read the installed Jini core version from its published package metadata. | JSON asset |
| `@jini-ai/core/contracts/runtime` | Opt-in ports for single-send pinned HTTP with exact upload bytes and separate encoded and decoded response limits. | `WireLimits`, `WireMessage`, `StrictSend`, `WireReply`, `StrictPinnedTransport`, `StrictGuard` |
| `@jini-ai/core/contracts/agents/legacy-warm-chat` | Retain the warm-chat pool and option aliases for existing hosts. | `createWarmClaudePool`, `WarmClaudeOptions` |
| `@jini-ai/core/contracts/agents/live-chat-session` | Bind live runtime wire sessions and warm-chat compatibility to a process host. | `RuntimeLiveChatWire`, `RuntimeLiveSessionFactory`, `LiveChatLaunchError`, `createLiveChatPool` |
| `@jini-ai/core/redaction` | Scrub secrets and bound failure evidence for apps and traces. | `redactSecrets`, `FailureRecord`, `fromHttpResponse`, `fromChildExit`, `fromThrown`, `failureReason`, `failureError` |
| `@jini-ai/core/redaction` | Mask and count only payment-card matches. | `redactCreditCardsWithCounts` |
| `@jini-ai/core/redaction` | Apply streaming redaction across text deltas. | `createStreamingRedactor`, `redactVendorKeys`, `VENDOR_KEY_RULES` |
| `@jini-ai/core/redaction` | Redact environment values, paths and opaque credentials before returning a bounded diagnostic line. | `redactDiagnosticDetail` |
| `@jini-ai/core/errors/error-id` | Mint a portable ERR incident ID | `mintToolErrorId` |
| `@jini-ai/core/primitives/incoming` | Record verified webhook events once and retry failed transactions in Node. | `receiveIncomingEvents`, `incomingRetry`, `runIncomingTransaction`, `applyIncomingEvent` |
| `@jini-ai/core/errors/request-incidents` | Share accepted incident references in one HTTP request | `runWithRequestIncidents`, `requestIncidents` |
| `@jini-ai/core/primitives/errors` | Read the code and a readable message from an unknown thrown value. | `errorCodeOf`, `errorMessageOf` |
| `@jini-ai/core/primitives/logger` | Log through a host-independent contract; the console adapter prints safe metadata and hands full records to a host sink. | `Logger`, `LogDiagnosticRecord`, `LogDiagnosticsSink`, `describeLogMeta`, `createConsoleLogger` |
| `@jini-ai/core/text/line-tail` | Capture the rest of a line in linear time, without a backtracking regex. | `captureLineTail` |
| `@jini-ai/core/text/escape` | Escape HTML, XML or regular-expression text without loading the other text helpers. | `escapeHtml`, `escapeXml`, `escapeRegExp`, `EscapeMarkupOptions` |
| `@jini-ai/core/tool-description` | Check a tool's purpose and sectioned description when declaring it. | `checkToolDescription`, `defineTool` |
| `@jini-ai/core/tool-arguments` | Build described JSON Schema tool arguments, required unless marked optional. | `arg` |
| `@jini-ai/core/provider-tool-schema` | Give tool schemas the plain object root every model provider accepts. | `providerSafeToolSchema`, `withSafeToolRoots`, `withSchemaNote` |
| `@jini-ai/core/provider-keys` | Search a CLI’s providers, read the values each takes and whether it is saved. | `listProviderKeys`, `searchProviderKeys`, `providerKeyFields`, `isCatalogEnvName` |
| `@jini-ai/core/contracts/diagrams` | Diagram provider resource port and indexed referential validation shared across hosts. | `diagramPort`, `validateDiagramSpec`, `DiagramSpec`, `DiagramProvider` |
| `@jini-ai/core/contracts/server` | Read bounded raw or JSON request bodies, with typed 413 replies and optional stream cancellation. | `readBodyBytes`, `readJsonBody`, `payloadTooLargeError` |
| `@jini-ai/core/contracts/memory` | Type-only host interface for record storage, recall, instructions and tool lessons. | `MemoryHostBinding`, `MemoryRecordStore` |
| `@jini-ai/core/contracts/server` | Mark a route that writes its own response as an incident or a refusal, so a 5xx answer is recorded correctly. | `markOwnedRouteAnswer` |
| `@jini-ai/core/tool-search-ranker` | Shared BM25F tool search with a swappable scoring engine and a small first-party ranking preference. | `createToolSearchIndex`, `bm25fToolSearchEngine`, `ToolSearchEngine` |
| `@jini-ai/core` | Author typed tool descriptions and argument help. | `defineTool`, `checkToolDescription`, `arg` |
| `@jini-ai/core/sortable` | Persist, merge, and reorder grouped items without React, React DOM, or Radix. | `parseSortableOrder`, `mergeSortableOrder`, `applySortableCommand` |
| `@jini-ai/core/object-store` | Storage contract and registry, default ID local. See `@jini-ai/platform/object-store` for the provider. | `createObjectStoreRegistry`, `DEFAULT_OBJECT_STORE_PROVIDER_ID` |
| `@jini-ai/core/primitives` | Canonical clocks, IDs, JSON, HTTP, inbound SSE framing, logging, Result and lexical path containment. | `Clock`, `IdGenerator`, `JsonValue`, `HttpClientPort`, `decodeSseFrames`, `parseSseRecord`, `pathContains` |
| `@jini-ai/core/primitives` | Compare semantic-version prerelease identifiers. | `comparePrerelease` | universal | registry, connectors |
| `@jini-ai/core/primitives` | SHA-256 hex digest of a string, synchronous and browser safe. | `sha256Hex` | universal | chat, search |
| `@jini-ai/core/primitives` | Exponential retry delay with an optional cap; callers add their own jitter. | `exponentialBackoffMs` | universal | daemon, integrations, infra, platform |
| `@jini-ai/core/primitives` | Read PNG and JPEG dimensions from bounded header bytes. | `readPngDimensions`, `readJpegDimensions` | universal | none yet |
| `@jini-ai/core/chat-storage` | Prepare a complete chat message before any store writes it: the user and reply text policies, then the persisted event form. Search for save chat message or message store. | `prepareMessageForStorage`, `prepareMessageText`, `reportPreparedMessage` |
| `@jini-ai/core/chat-storage/persisted-events` | The stored form of a message's events, with size caps and its truncation markers. | `persistedEvents`, `persistedToolInput` |
| `@jini-ai/core/secret-text` | Mask only credential values in text and keep paths, addresses and prose. `@jini-ai/observability/redaction/secrets-only` adds the code-aware scan. | `redactSecretText`, `shannonEntropy` |
| `@jini-ai/core/media-content-rules` | Rules of the media and gallery widget editor: layouts, item and slug checks, switching between the media and HTML tabs. | `readMediaContent`, `toMediaConfig`, `mediaSlugProblem` |
| `@jini-ai/core/pdf-text-options` | PDF.js options for reading text from an untrusted PDF. | `PDF_TEXT_OPTIONS` |
| `@jini-ai/core/optional-peer` | Tell a missing optional package from a broken one, by package name or imported subpath. | `missingPackage` |
| `@jini-ai/core/text` | Decide whether untrusted Markdown may link to an address. | `isSafeLinkHref`, `SAFE_LINK_HREF` |
| `@jini-ai/core/settings` | Serve the settings change stream: resume point, cursor and `settings-resume` frame; plus the fixed settings error answers and the protected-namespace check. | `resolveSettingsResumePoint`, `SETTINGS_HTTP_ERRORS`, `settingsWriteFenceRefusal` |
| `@jini-ai/core/stale-chunk` | Classify dynamic import failures and guard browser reloads per URL. | `isStaleChunkError`, `tryReloadStaleChunk`, `loadBrowserChunk` |
| `@jini-ai/core/tool-permissions` | Classify tool permission refusals and carry the required permission independently of diagnostic text. | `TOOL_PERMISSION_REFUSAL` |
| `@jini-ai/core/recoverable-lazy` | Offer retry or reload when a lazy view fails to import, with React and the browser injected. | `createRecoverableLazy` |
| `@jini-ai/core/text` | Fill template tokens from optional variables and preserve unresolved placeholders. | `interpolate` |
| `@jini-ai/core/text` | Escape HTML and XML with text or double-quoted attribute context and named or decimal entities. | `escapeHtml`, `escapeXml`, `EscapeMarkupOptions` |
| `@jini-ai/core` | Preview the captured revision, revalidate it after approval and pass it to the host's atomic apply check. | `applyApprovalPolicy`, `ApprovalPreconditionPort` |

| Prefix | Subpaths |
|---|---|
|`.`|`admin-runtime` `agent-handles` `approval-batch-chain` `composition` `config/env-schema` `contribution-registry` `env/describe-env-for-diagnostics` `env/format-env-issue` `env/parse-env` `extension-capability-vocabulary`|
|`.`|`fetch` `filesystem` `gated-mutations` `goals` `host-read-vocabulary` `keyset-cursor` `list-page` `model-facing-tool-errors` `naming` `native-approval-memory` `net` `net/public-dns-vocabulary` `operator-locale`|
|`.`|`optimistic-concurrency` `optional-peer` `origin-validation` `plugin-directory` `primitives/trim-chars` `provider-entry` `provider-entry/testkit` `provider-registry` `records` `redaction` `registration-kit` `scheduled-publish` `settings` `settings/dictionaries` `text` `tool-access-change`|
|`.`|`tool-call-text` `tool-catalog-memory` `tool-command-validation` `tool-exposure` `tool-input-errors` `tool-input-repairs` `tool-permissions` `routine-schedule`|
|`.`|`tool-call-text` `tool-catalog-memory` `tool-command-validation` `tool-exposure` `tool-input-errors` `tool-input-repairs` `tool-permissions` `tool-search-ranker`|
|`.`|`optimistic-concurrency` `optional-peer` `origin-validation` `plugin-directory` `primitives/trim-chars` `provider-registry` `records` `registration-kit` `scheduled-publish` `settings` `text` `tool-access-change`|
|`contracts`|`admin-module` `agents` `agents/inventory` `agents/proxy-provider` `agents/proxy-provider-kit` `agents/reply-length` `ai-trace` `blob` `blob-gc` `capabilities` `cards` `charts` `content-types` `credentials` `desktop-zoom` `env`|
|`contracts`|`events` `execution` `find-in-page` `forms` `hosted-mcp` `mail` `model` `oauth` `observability` `plugin-sdk` `run-attempt` `runtime` `server` `server/conformance` `server/security-headers` `server/testing` `server/verified-origin`|
|`contracts`|`standing-draft` `storage` `table` `tool-result-block` `vault` `web-search`|
|`contracts`|`diagrams` `events` `execution` `find-in-page` `forms` `hosted-mcp` `mail` `model` `oauth` `observability` `plugin-sdk` `run-attempt` `runtime` `server` `server/conformance` `server/security-headers` `server/testing` `server/verified-origin`|
|`contracts`|`standing-draft` `storage` `table` `tool-result-block` `vault`|
|`contracts/headless`|`chart-providers` `chat-attachment` `contracts` `form-delivery-status` `member-login` `operator-locale` `plugin-export-catalog` `plugin-host` `plugin-install-source` `site-cookie-consent`|
|`contracts/runtime`|`command` `process` `startup-timing` `testing`|
|`contracts/site`|`admin-sites` `admin-surfaces-connections` `agent-plugins-admin-surfaces` `agent-plugins-lifecycle` `agent-plugins-manifest` `agent-runtime` `agentic` `agentic-core` `agentic-dom` `analytics` `api-ai-assistant-api-types`|
|`contracts/site`|`api-connections-hosted-mcp` `api-security-api-types` `approval-i18n` `asset-transfer-tool-ports` `assistant-host-ports` `assistant-mcp-services` `assistant-tool-contributions` `chat-core` `client-directives`|
|`contracts/site`|`cms-admin-media` `cms-agent-plugins` `cms-assistant` `cms-core` `cms-external-mcp` `cms-forms` `cms-integrations` `cms-mail` `cms-media` `cms-menus` `cms-plugins` `cms-publish-content` `cms-recovery` `cms-seo` `cms-settings`|
|`contracts/site`|`cms-sites` `cms-system-deploy` `cms-trash` `cms-workspace` `comments-providers` `commerce` `composition-provider-config-source` `content-editor-ports` `contracts-resources` `cookie-consent` `cookie-consent-react`|
|`contracts/site`|`core-commands` `core-consent-refusal` `core-custom-credential-categories` `core-public-page-security-headers` `core-run-events` `core-runtime-mode` `core-theme-slots` `credential-project-half`|
|`contracts/site`|`custom-credential-publish-compatibility` `daemon` `daemon-core-rpc` `daemon-http` `daemon-surface-exchanges` `daemon-tool-audit` `daemon-tool-recovery` `database-introspection` `db-data-modules` `deployment-admin`|
|`contracts/site`|`dev-supervisor-dev-restart` `devops-deploy` `diagnostics-domain-dns` `diagnostics-observability` `events-outbox` `export-run` `external-mcp-tool-ports` `fs-durable-json` `gated-mutations-ports` `gated-results`|
|`contracts/site`|`headless-assistant-permanent-deletes-policy` `host-node` `html-region-ports` `http-kit-rate-limit` `http-kit-settings` `human-confirm` `installed-skill` `integrations-api-connections` `integrations-credentialed-http`|
|`contracts/site`|`legacy-owner-store` `lifecycle-boot-lifecycle` `lifecycle-host-tools` `media-provider-contribution` `media-providers-catalog` `media-tool-ports` `media-upload-limits` `nav` `oauth-callback-page` `packaging-electron`|
|`contracts/site`|`page-html-store` `platform-mail` `platform-process` `platform-server-logs` `platform-site-dir` `plugins-host` `post-author` `post-kind` `post-revision-lock` `project-key-attachments` `protocol-mcp-ui` `public-origin`|
|`contracts/site`|`publish-ports` `recovery-operation-lock` `recovery-reconcile-interrupted-migration` `request-facts` `routines` `search` `secrets-credential-sets` `secrets-credential-token` `seo-content-analysis`|
|`contracts/site`|`site-assistant-visitor-tools-management` `site-import-history` `site-key` `site-serving-gate` `skill-install` `skills-install` `soft-delete` `source-control-credentials` `strict-base64` `tool-metadata-approval-policy`|
|`contracts/site`|`user-management` `user-management-react` `user-management-server` `vault-context` `vendor-credentials` `web-evidence-capture-budget` `web-evidence-playwright` `web-screenshot` `widgets-html`|
|`errors`|`approved-cause` `bindings` `catalog` `disclosure` `group` `idioms` `reporter` `route-refusal` `sentences` `testing`|
|`tool-metadata`|`agent-pause` `agent-plugins` `analytics` `change-sets` `comments` `commerce` `consent` `content-duplication` `content-types` `custom-credentials` `database` `database-transfer` `deploy-ops` `deployments` `domain-dns`|
|`tool-metadata`|`email-templates` `entries` `external-mcp` `files-copy` `forms` `frontend-control` `fs-files` `identity` `image-transform` `mail-status` `media` `media-generation` `media-import` `media-video-conversion` `members` `navigation`|
|`tool-metadata`|`newsletter` `observability` `pages` `permanent-delete` `plugin-runtime` `post` `recovery` `redirects` `routines` `search` `seo` `server-logs` `settings` `site-backup` `site-evidence` `site-guide` `site-inspection` `site-update` `sites`|
|`tool-metadata`|`skills` `source-control` `trash` `visitor-tools` `web` `web-screenshot` `webhooks` `widgets` `workspace`|

## engine · `@jini-ai/protocol`

[README](packages/protocol/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiprotocol)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/protocol` | Shared run events, lifecycle states, registry schemas and wire errors. | `RunEvent`, `RunStatus`, `EventLog`, `createApiError` |

| Prefix | Subpaths |
|---|---|
|`.`|`a2ui` `mcp-ui`|

## agent · `@jini-ai/agent-runtime`

[README](packages/agent-runtime/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiagent-runtime)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/agent-runtime` | Detect, probe and launch coding CLIs. Find `RuntimeAgentDef` in `@jini-ai/core/contracts/agents`. | `createNativeAgentRuntime`, `createAgentRuntimeBindings`, `detectAgents`, `probeAgentModels`, `resolveAgentLaunch`, `runProviderToolTurn` |
| `@jini-ai/agent-runtime` | Stage caller-supplied binary attachments in private temporary files with explicit disposal. | `stageCliAttachments` |
| `@jini-ai/agent-runtime` | Restrict executable lookup to absolute PATH directories, including quoted directories. | `resolveOnPath` |
| `@jini-ai/agent-runtime` | Gate native inventory admission and version, help, auth and model subprocesses for opt-in scans. | `detectAgentsStream`, `NativeDiscoveryPolicy`, `DiscoveryStage` |
| `@jini-ai/agent-runtime` | Preflight local-full filesystem protection with cached CLI evidence, distinguishing an unsupported implementation from an outdated or unknown version. | `createAgentRuntimeBindings().filesystem.localFullSupport` |
| `@jini-ai/agent-runtime` | Reuse admitted agent discovery and model catalogs for equivalent scans until a forced refresh. | `detectAgentsStream` |
| `@jini-ai/agent-runtime/cli-probe-cache` | Queue and cache CLI and model probes. | `createCliProbeQueue`, `createCliProbeCache`, `collectSettledAgents` |
| `@jini-ai/agent-runtime/cli-probe-cache` | Await one shared CLI probe for cold or forced reads and receive its result or failure. | `createCliProbeCache` |
| `@jini-ai/agent-runtime/custom-instructions` | Resolve and cache user custom instructions and format them as a prompt overlay. | `resolveCustomInstructions`, `formatCustomInstructionsOverlay`, `createCustomInstructionsCache` |
| `@jini-ai/agent-runtime/inventory` | Build a summarized inventory of detected agents. | `createAgentInventory`, `summarizeAgent` |
| `@jini-ai/agent-runtime/inventory` | Distinguish subscription sign-in from API keys and classify stored credentials apart from environment listings. | `classifyCliAuth` |
| `@jini-ai/agent-runtime/model-catalog/cache` | Cache discovered models per instance and merge model lists. | `ModelCatalogCache`, `unionModels` |
| `@jini-ai/agent-runtime/model-catalog/live-discovery` | Fetch live model lists from vendor APIs with a host-supplied key and merge them with probed lists. | `createLiveModelDiscovery`, `fetchLiveClaudeModels`, `unionModels` |
| `@jini-ai/agent-runtime/model-discovery` | Pick a model with caching and an offline fallback. | `createAgentModelDiscovery`, `modelDiscoveryForDef`, `resolveModelForLaunch`, `offlineSnapshot` |
| `@jini-ai/agent-runtime/model-discovery` | Keep a listed model alias, fall back to the first concrete model, or require an exact catalog match. | `resolveModelForLaunch`, `selectCatalogLaunchModel`, `CatalogModelUnavailableError` |
| `@jini-ai/agent-runtime/model-selection` | Build picker options and validate model and reasoning choices. | `concreteModelOptions`, `pickerReasoningLevels`, `defaultReasoningFor`, `validateRuntimeModelSelection` |
| `@jini-ai/agent-runtime/native-permissions` | Fill, validate, project and patch layered native permission snapshots. | `fillNativePermissions`, `validateNativePermissionSnapshot`, `projectNativePermissions`, `patchNativePermissionLayer` |
| `@jini-ai/agent-runtime/agent-permissions` | Full CLI access switches: words, all-on default, one-switch or all-switch changes, and the run options they mean. Hosts keep storage and who may change it. | `AGENT_PERMISSION_SWITCHES`, `grantedAgentCapabilities`, `changeAgentPermissions`, `agentPermissionRunOptions`, `SavedAgentPermissions`, `AgentPermissionSwitch` |
| `@jini-ai/agent-runtime/native-tool-policy` | Plan native CLI tool access. | `resolveNativeToolPolicy`, `assessNativeToolPolicy`, `planRun` |
| `@jini-ai/agent-runtime/native-tool-policy` | Configure an MCP-only run with native tools and user configuration disabled. | `createMcpOnlyToolPolicy` or `resolveNativeToolPolicy` with `preset: "mcp-only"` |
| `@jini-ai/agent-runtime/native-tool-policy` | Configure an MCP-only run with native tools and user configuration disabled. | `createMcpOnlyToolPolicy` |
| `@jini-ai/agent-runtime/provider-env` | Hold credential-shaped env names out of CLI children and forward only each CLI's owner-opted names (login shell first, then a boot-held map). | `createProviderEnvResolver`, `holdProviderEnvironment`, `createProviderEnvPolicy`, `withoutCredentialEnv` |
| `@jini-ai/agent-runtime/provider-env` | Build a launch environment from an exact case-sensitive allowlist. | `withoutCredentialEnv` |
| `@jini-ai/agent-runtime/providers/credentials` | Execution-credential ports for a request-supplied key or a stored credential. | `createRequestSuppliedExecutionCredentialPort`, `createStoredExecutionCredentialPort` |
| `@jini-ai/agent-runtime/providers/model-broker` | Pass through one native streaming request using a host-held key, an optional admitted same-origin endpoint, and an optional strict usage evidence requirement. | `createModelBroker`, `providerWire`, `parseModelBrokerRequest` |
| `@jini-ai/agent-runtime/providers/sse-decode` | Re-exports core framing and parses provider JSON objects | `parseSseJsonRecord`, `decodeSseStream` |
| `@jini-ai/agent-runtime/providers/tool-turn` | Run provider-neutral tool turns and normalize vendor schemas. | `providerTurnAdapters`, `runProviderToolTurn`, `googleParametersOf` |
| `@jini-ai/agent-runtime/stream-line-limit` | Split a byte stream into lines with a hard per-line cap. | `createBoundedLineStream`, `MAX_STREAM_LINE_CHARS` |
| `@jini-ai/agent-runtime` | Keep a Codex app-server process for live chats and fall back to exec when app-server is unavailable. | `createNativeAgentRuntime` |

## agent · `@jini-ai/agentic`

[README](packages/agentic/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiagentic)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/agentic` | Describe agent-addressable controls, page capabilities and WebMCP/AG-UI projections. | `PAGE_CAPABILITIES`, `createNavigationTools`, `executePageCapability`, `toWebMcpTools` |
| [Live app map](packages/agentic/README.md#give-the-agent-a-live-app-map) | Generate live site-guide page topics and exact tool schemas from host registries, and report prose and binding drift. | `createAppMap`, `checkAppMap`, `createSiteGuide` |

| Prefix | Subpaths |
|---|---|
|`.`|`core` `dom` `dom/admin-page-tools` `render-surface`|
|`react/skills`|`api` `use-skill-files.hooks` `use-skill-install.hooks` `use-skills.hooks`|
|`skills`|`install` `install/node` `tools`|
|`skills/site`|`install-service` `install-tool` `layout` `live-registration` `tool-registrations`|

## server · `@jini-ai/cli`

[README](packages/cli/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicli)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/cli` | Flag parsing, daemon discovery, bounded HTTP calls and command registration. | `CommandRegistry`, `parseFlags`, `resolveDaemonUrl` |
| `jini-check-app-map` | Print app map drift from a host adapter module with opt-in strict CI exit status. | |

| Prefix | Subpaths |
|---|---|
|`.`|`introspection`|

## server · `@jini-ai/daemon`

[README](packages/daemon/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aidaemon)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/daemon` | Project approval receipts onto the matching routine run, with ordered writes and expiry. | `classifyApprovalEvent`, `createRoutineApprovalObserver`, `ApprovalEvent`, `ApprovalProjection`, `TrackedRoutineRun`, `RoutineApprovalObserver` |
| `@jini-ai/daemon` | Open and migrate a routine sidecar, bound shutdown to two seconds and handle wake notifications. | `openRoutineSidecar`, `drainRoutineHost`, `installRoutineWakeReceiver`, `OpenRoutineSidecarRequired`, `OpenRoutineSidecarResult`, `DrainRoutineHostRequired`, `RoutineTimers`, `RoutineWakeChannel` |
| `@jini-ai/daemon/scheduler` | Run a daily task at local time and catch up one missed run using a host-owned slot store. | `createDailyJob`, `DailyJob`, `DailyJobRequired`, `DailyJobSlotStore` |
| `@jini-ai/daemon` | Schedule local-time jobs with missed-run catch-up and optional extended cron syntax, or schedule a single run. | `RoutineService`, `nextRunAtForSchedule`, `validateSchedule` |
| `@jini-ai/daemon` | Register the owner’s list, create, pause, resume and delete routine tools with fresh confirmation for writes. | `contributeRoutineTools`, `createRoutineToolDiscovery`, `ROUTINE_TOOL_COPY`, `ROUTINE_LIST_TOOL_ID`, `ROUTINE_CREATE_TOOL_ID`, `ROUTINE_SET_ENABLED_TOOL_ID`, `ROUTINE_DELETE_TOOL_ID`, `RoutineToolHost`, `RoutineToolsRequired`, `RoutineToolDeps`, `RoutineCopy`, `RoutineCopyKey` |
| `@jini-ai/daemon` | Launch claimed routine runs as durable owner chat turns and record their outcomes. | `createRoutineRunHandler`, `RoutineRunStarter`, `RoutineRunHandlerRequired`, `collapseSummary` |
| `@jini-ai/daemon` | Authorize routine commands, project public results and adjust schedules after a committed change. | `createRoutineCommands`, `toRunSummary`, `RoutineCommands`, `RoutineActor`, `RoutineCommandAvailability`, `RoutineRefusal`, `RoutineCommandsRequired`, `RoutineCommandsOptions` |
| `@jini-ai/daemon` | Run lifecycle, tool execution and event replay | `createRunLifecycle`, `createToolExecutor`, `createInMemoryEventLog` |
| `@jini-ai/daemon` | Reuse one eligible local agent CLI per conversation by default using the working directory and host session ID. | `createAgentExecutor`, `AgentExecutorRunInput` |
| `@jini-ai/daemon` | Launch agent CLI processes with a configurable supervisor path or an explicit guard opt-out for bundled hosts. | `createAgentExecutor` |
| `@jini-ai/daemon` | Retention, timeouts and slow-run alerts (run-lifecycle-timers) | `computeRetentionDelayMs`, `armWatchdogIfConfigured`, `armSlowRunWatchdogIfConfigured` |
| `@jini-ai/daemon/http` | Discover visible tool-family members and selector mappings in bounded delegated-call responses. Repeat the request with the family's `nextCursor` as `familyCursor`. | `delegatedToolExecuteRoute`, `DelegatedToolExecuteRequest` |
| `@jini-ai/daemon/http` | Deliver surface answers on the store's default or a host-selected channel, with an optional delayed retry. | `deliverSurfaceCallback`, `SurfaceCallbackOptions`, `InvalidSurfaceCallbackBackoffError` |
| `@jini-ai/daemon/store/agent-sessions` | Fence native resume by launch identity over host-locked storage. | `createFencedAgentSessionStore`, `ResumeBindingPort` |
| `@jini-ai/daemon/surface-exchanges/window-binding` | Register a window for a same-origin owner session and verify its expiring credential before routing an exchange. | `createWindowExchangeBinding` |
| `@jini-ai/daemon/surface-exchanges/sqlite` | Keep detached surface prompts and answers in a host-owned SQLite file, with exact owner bindings and absolute expiry. | `createSqliteDetachedSurfaceExchangeStore`, `DetachedSurfaceExchange`, `DetachedSurfaceExchangeStore` |
| `@jini-ai/daemon/surface-exchanges` | Bind one decision through the store’s openWindowDecision method and deliver it across authorized owner windows. | `createWindowExchangeDelivery`, `createSurfaceExchangeStore`, `SurfaceWindowDecision`, `OwnerSurface` |
| `@jini-ai/daemon` | Configure default-on live chats, idle sleep and peer delivery for Codex app-server owner turns. | `LiveChatsOptions`, `DEFAULT_LIVE_CHAT_IDLE_MS` |

| Prefix | Subpaths |
|---|---|
|`.`|`byok-meta-tool-result` `chat-settings` `conversation-references` `core-rpc-schema` `daemon-call-context` `exclusive-run-lease` `host` `host/store/json` `host/store/sql` `host/store/sqlite` `http` `live-chat/node`|
|`.`|`ports/agent-runtime` `ports/process` `ports/runtime` `read-only-tools` `routines/sql` `routines/sqlite` `run-credentials` `run-start-decisions` `scheduler` `session-coordination` `surface-exchanges` `tool-audit`|
|`.`|`tool-recovery`|
|`store`|`agent-sessions` `event-log/sql` `event-log/sqlite`|
|`store/agent-sessions`|`kernel` `pglite` `postgres` `sql` `sqlite`|
|`surface-exchanges`|`chat-delete-grant` `human-confirm` `site-assistant-confirm`|

## server · `@jini-ai/db`

[README](packages/db/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aidb)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/db/package.json` | Package metadata | JSON asset |
| `@jini-ai/db/core` | Driver-free DB operations, restore-point contracts, row parsing and SQL constants. | `DbOpsPort`, `restorePointFilename`, `parseInt8`, `pgTypesFor` |
| `@jini-ai/db/sqlite` | Open a full synchronous SQLite driver using Node, with transactions, backups and exclusive locks. | `openNodeSqlite`, `acquireSqliteLock` |
| `@jini-ai/db/sql-query` | Run bounded read-only queries against a host database using the host’s allowed tables. | `createSqliteReadQuery` |
| `@jini-ai/db/tools/sql-query` | Mount the bounded read-only query tool with host-defined access. | `createSqliteReadQueryTools` |
| `@jini-ai/db/sql-write` | Preview, approve and apply a bounded database change, or restore a saved snapshot. | `createSqliteWriteCommands` |
| `@jini-ai/db/tools/sql-write` | Mount the host’s database write and restore tools with human approval. | `createSqliteWriteTools` |
| `@jini-ai/db/kernel` | Kysely kernel and turn locks | `buildKernel`, `withIdleTurn` |
| `@jini-ai/db/kernel` | Independent transaction that refuses an ambient one (owned-transaction) | `withOwnedKernelTransaction` |
| `@jini-ai/db/secrets-vault` | Install the vault schema, migrate legacy SQLite provider checks, attach host-owned foreign keys on fresh installs, and store credentials through the vault repository. | `secretsVaultMigrations`, `createSecretsVaultMigrations`, `SqlSecretsVaultRepo`, `VAULT_PROVIDER_ID_PATTERN` |
| `@jini-ai/db/kernel/sqlite` | Run synchronous SQLite writes and roll back nested work independently | `withSyncSqliteTransaction` |
| `@jini-ai/db/secrets-vault` | Install the vault schema, migrate legacy SQLite provider checks, and store credentials through the vault repository. | `secretsVaultMigrations`, `SqlSecretsVaultRepo`, `VAULT_PROVIDER_ID_PATTERN` |

| Prefix | Subpaths |
|---|---|
|`.`|`data-modules` `events` `gated-mutations` `migrate` `owner-store` `pglite` `postgres` `react/recovery/Recovery` `recovery` `recovery/*` `recovery/tool-registrations` `secrets-vault` `settings` `site/repo.memory`|
|`.`|`site/tool-registrations` `sqlite` `testing/pg-fixture` `tools` `transfer` `transfer/confirmation-ui` `transfer/destination-store` `verified-origin` `watermark/kernel`|
|`kernel`|`pglite` `postgres` `sqlite` `store-copy`|

## server · `@jini-ai/http-kit`

[README](packages/http-kit/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aihttp-kit)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/http-kit` | Mount Express JSON routes and guards on an existing listener. | `defineJsonRoute`, `mountJsonRoute`, `mountPackHttp` |
| `@jini-ai/http-kit` | Receive bounded same-origin browser observability batches on a host-mounted route. | `registerBrowserObservabilityRoute`, `createBrowserObservabilityHandler` (plain `node:http`) |
| `@jini-ai/http-kit/local-access` | Issue expiring one-use pairing links and apply separate shell-cookie and MCP-bearer policies, duplicate-header checks and host-defined refusal statuses. | `createLocalAccessPairing`, `decideLocalAccess` |
| `@jini-ai/http-kit/node-bridge` | Serve files with an admitted length, optional disposition, custom 416 headers and a success CSP. | `sendFileResponse` |
| `@jini-ai/http-kit` | Set outbound SSE headers and close stalled streams at a hard deadline. | `createSseChannel` |
| `@jini-ai/http-kit/async-route` | Forward a rejected async Express route to the error middleware without loading the rest of the toolkit. | `asyncRoute` |
| `@jini-ai/http-kit/node-bridge` | Collect bounded raw bytes from Node requests or local streams and send a close-after-flush HTTP refusal. | `readBoundedBody`, `readBoundedBytes`, `sendBoundedBodyRefusal` |
| `@jini-ai/http-kit/node-bridge` | Reject oversized uploads while keeping caller-owned Node streams open. | `readBoundedBytes`, `BoundedBytesOptions` |
| `@jini-ai/http-kit/range` | Parse one HTTP byte range | `parseRangeHeader` |
| `@jini-ai/http-kit/build-identity` | Serve the running build identity uncached for stale-tab detection. | `buildIdentityRoute`, `defineBuildIdentityRoute` |
| `@jini-ai/http-kit/agent-plugin-pages` | Serve declared fragments and their assets from active trusted plugin packages. | `registerAgentPluginPageRoutes`, `createAgentPluginPageHandler` |
| `@jini-ai/http-kit/node-bridge` | Serve GET and HEAD byte ranges from an admitted file handle. | `sendFileResponse` |

| Prefix | Subpaths |
|---|---|
|`.`|`admin/request-auth` `admin/request-ports` `build-identity` `dev-proxy` `health` `html-response` `local-access` `middleware` `node-bridge` `node-listener` `observability` `rate-limit` `request-id` `settings`|

## server · `@jini-ai/infra`

[README](packages/infra/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiinfra)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/infra/events/outbox` | Schedule event delivery, retries and draining. | `processOutbox`, `startOutboxDrainer`, `createNodeOutboxScheduler` |
| `@jini-ai/infra/events/outbox/sql` | Schedule initial delivery, select due scopes, recover leases explicitly and journal attempts in the transition transaction. | `createSqlFencedOutboxAttemptJournalMigration` |
| `@jini-ai/infra/events/outbox` | Process one fenced delivery with bounded host settlement and a typed receipt. | `processSingleFencedOutbox`, `SingleFencedOutboxWorkerArgs`, `SingleFencedOutboxReceipt` |

| Prefix | Subpaths |
|---|---|
|`.`|`subject-erasure`|
|`events`|`domain-outbox` `memory-bus` `outbox-trace-parent` `outbox/sql`|

## server · `@jini-ai/server`

[README](packages/server/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiserver)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/server` | Compose a local daemon/listener with explicit security and memory or injected SQLite storage. | `createLocalNodeDaemon`, `composeJiniKernel` |
| `@jini-ai/server/approval-cards` | Show the delete and payment approval card in a `createLocalNodeDaemon` host, and let only the signed-in person answer it. Pass the result as `approvalCards`; post answers to `APPROVAL_CARD_ANSWER_PATH`. | `createApprovalCards`, `APPROVAL_CARD_ANSWER_PATH` |
| `@jini-ai/server/observability` | Start default local diagnostics and fan out to selected plugin-host exporters with product analytics consent. | `createDefaultLocalObservability`, `bindDefaultObservabilityProviders`, `defaultObservabilityProviderContracts` |

| Prefix | Subpaths |
|---|---|
|`.`|`adapters/node-pty` `owner-store` `shutdown` `shutdown/boot-work` `shutdown/idle-park` `storage` `storage/legacy/sqlite` `store/projects/sqlite`|

## platform · `@jini-ai/desktop-host`

[README](packages/desktop-host/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aidesktop-host)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/desktop-host` | Desktop shell ports, host bridge, paths, logging with optional nonfatal renderer-exit handling, single instance and sidecar launch. | `DesktopHostPorts`, `getJiniHost`, `installFatalExceptionHandlers`, `createNodeSidecarLauncher` |
| `@jini-ai/desktop-host` | Launch sidecars with validated IPC readiness, a readiness deadline, inherited stderr, disconnect-first shutdown, timed kill and native close notification. | `createNodeSidecarLauncher`, `SidecarIpcHandle`, `SidecarIpcOptions` |
| `@jini-ai/desktop-host` | Check desktop navigation against a custom scheme and authority. | `isProtocolSchemeUrl`, `ProtocolProxyPolicy`, `ProtocolSchemeInput` |
| `@jini-ai/desktop-host/electron` | Electron host adapters, including a main-frame application-version bridge and optional native pre-close drain. | `registerAppVersionBridge`, `createElectronWindowLifecyclePort` |
| `@jini-ai/desktop-host/electron` | Register custom scheme privileges before readiness, then install an authority-checked proxy with request rules, credential forwarding, redirect rejection and a host-defined failure response. | `createElectronProtocolHandlerPort` |
| `@jini-ai/desktop-host/electron/navigation-policy` | Pin navigation to the app or renderer, with an optional development origin and a deny mode for foreign popups, frames and redirects. | `installAppWindowNavigationPolicy`, `installRendererNavigationPolicy` |
| `@jini-ai/desktop-host/electron/preload` | Accept a preload's message only from the expected window's main frame on an allowed URL. | `isTrustedSender`, `createPreloadSubscriber` |
| `@jini-ai/desktop-host/electron/memory-sampler` | Batch process memory readings with RSS fallback | `readDesktopMemory`, `groupMemoryMetric` |
| `@jini-ai/desktop-host/electron` | Allow the microphone, and no camera, for the app's own main frame; other permissions stay with the host's handlers. | `installMicrophonePermissions` |
| `@jini-ai/desktop-host/electron` | Show desktop notifications as system notifications; a click focuses the window and hands the host the delivery id. | `createSystemNotificationChannel` |
| `@jini-ai/desktop-host/electron/usability` | Zoom, reload and developer-tools actions on the window, as functions and assistant tools. | `createWindowActionTools`, `zoomInWindow`, `reloadWindow`, `openWindowDevTools` |
| `@jini-ai/desktop-host/electron/usability` | Center and clamp a window to the selected display work area. | `centeredWindowBounds` |

| Prefix | Subpaths |
|---|---|
|`.`|`app-version` `bridge` `bridge-testing` `electron` `node-toolchain` `render-bridge` `shutdown` `tauri`|
|`electron`|`handoff` `navigation-policy` `partitions` `preferences` `preload` `selftest` `session-bootstrap` `updates` `usability` `webview` `windows`|
|`shell`|`auto-update-controller` `copied-site-databases` `find-in-page-verify` `find-menu` `guest-navigation` `instance-presence` `js-backslide-guard` `node-toolchain` `pty-helpers` `site-presence` `spellcheck-menu`|
|`shell`|`supervised-site-url`|

## voice · `@jini-ai/voice`

[README](packages/voice/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aivoice)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/voice` | Transcription and capture contracts, push-to-talk state, and Space-hold rules. | `SpeechBridge`, `VoiceInputSource`, `nextPushToTalkState` |
| `@jini-ai/voice` | Validate complete mono PCM WAV recordings against caller-selected byte and duration limits. | `validateMonoPcmWav` |
| `@jini-ai/voice` | Use one transcription source and fall back to another while the first is unavailable, and get the time a host should wait for a transcription. | `preferSpeechBridge`, `transcriptionWaitMs` |
| `@jini-ai/voice/http` | Serve live words while speaking to a web page, over a host's transcription port, behind a required authorization check. | `createSpeechStreamHttpHandler` |
| `@jini-ai/voice/browser` | Get live words from that HTTP handler in a web page. | `createHttpSpeechStreamOpener` |
| `@jini-ai/voice/browser` | Web Audio PCM or bounded MediaRecorder capture for a host-selected transcriber, plus opt-in Web Speech recognition. | `createPcmVoiceSource`, `createMediaRecorderVoiceSource`, `createWebSpeechVoiceSource` |
| `@jini-ai/voice/desktop` | Compatibility entry for main-process speech IPC and PCM-to-WAV encoding. | `registerNativeSpeechIpc`, `encodeMonoWav` |
| `@jini-ai/voice/desktop/preload` | Compatibility entry for the Electron speech bridge. | `createSpeechBridge`, `exposeSpeechBridge` |
| `@jini-ai/voice/macos` | On-device speech recognition with the macOS Swift helper. | `buildDefaultTranscriptionPort`, `createNativeMacTranscriptionPort` |
| `@jini-ai/voice/providers/deepgram` | Transcribe host-authorized recordings into timestamped speaker segments. | `createDeepgramTranscriptionProvider` |
| `@jini-ai/voice/providers/elevenlabs` | Voice catalog client, with injected transport and credentials. | `createElevenLabsVoiceClient` |
| `@jini-ai/voice/providers/openai` | Transcribe encoded audio with a host-provided credential and HTTP transport. | `createOpenAITranscriptionProvider` |
| `@jini-ai/voice/react` | Host-bound mic and composer controls with immediate hold acceptance, bounded transcription, incident references, and an IME-aware Space hold that follows textarea replacements. Includes opt-in `/react/styles.css`. | `PushToTalkMicButton`, `useComposerVoiceInput` |
| `@jini-ai/voice/testing` | Test voice without a person: a fake voice source, a real-shaped Space hold, and a provider check against a WAV and known transcript. | `createFakeVoiceSource`, `performSpaceHold`, `assertTranscriptionFixture` |
| `@jini-ai/voice/android` | Report Android transcription as unsupported while the native adapter is pending. | `createAndroidTranscriptionPort` |
| `@jini-ai/voice/ios` | Report iOS transcription as unsupported while the native adapter is pending. | `createIosTranscriptionPort` |
| `@jini-ai/voice/macos/desktop` | Bind validated speech IPC in Electron main. | `registerNativeSpeechIpc`, `encodeMonoWav` |
| `@jini-ai/voice/macos/desktop/preload` | Expose the renderer speech bridge from an Electron preload. | `exposeNativeSpeechBridge` |
| `@jini-ai/voice/whisper` | Transcribe a WAV with a host-installed whisper.cpp executable and model. | `createWhisperTranscriptionPort` |
| `@jini-ai/voice/windows` | Report Windows transcription as unsupported while the native adapter is pending. | `createWindowsTranscriptionPort` |

| Prefix | Subpaths |
|---|---|
|`.`|`macos/speech-helper.swift` `react/styles.css`|

## platform · `@jini-ai/platform`

[README](packages/platform/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiplatform)

After `runProgram` rejects, read the bounded stderr from `stderr` on the original run promise.

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/platform/installer` | Download SHA-256-pinned HTTPS files and publish checked tar.gz or ZIP installations and clear interrupted ones. | `installPinnedRelease`, `downloadPinnedRelease`, `removeInstallLeftovers`, `ReleaseInstallError` |
| `@jini-ai/platform/testing/chromium` | Share a muted Chromium instance across tests and close it during teardown. | `createChromiumFixture` |
| `@jini-ai/platform/sandbox` | Confine locally launched programs and watch their process-tree memory and staged disk use. | `platformSandbox`, `createConfinement`, `runConfined`, `SandboxUnavailable` |
| `@jini-ai/platform/sandbox/macos` | Build and run a macOS Seatbelt profile for explicitly allowed read and write paths. | `macSandbox`, `macProfile`, `literal` |
| `@jini-ai/platform/sandbox/linux` | Run local programs in Bubblewrap after verifying namespace and seccomp isolation. | `linuxSandbox`, `lockdownSource` |
| `@jini-ai/platform/process` | Run an absolute executable with PATH empty by default or set by the caller, bounded stdout, a timeout and POSIX process-group cleanup. | `runProgram`, `ProgramRefusal` |
| `@jini-ai/platform` | Process supervision, PTYs, readiness and public URL/DNS guards. | `spawnBackgroundProcess`, `createTerminalService`, `assertSafePublicUrl`, `createValidatingLookup` |
| `@jini-ai/platform/fs` | Atomic file and JSON writes, path containment, env lines, file locks, directory registries, PID leases and verified moves. | `writeFileAtomic`, `writeJsonFileAtomicAsync`, `resolvePathWithin`, `upsertEnvLine`, `resolveDirectoryHome`, `createNodeDirectoryWorkspace`, `createDirectoryRegistry`, `createDirectoryRunningLock`, `selectWorkspaceDirectory`, `moveDirectoryVerified`, `moveDirectoryVerifiedAsync` |
| `@jini-ai/platform/shell` | Run direct executable arguments with a caller-supplied environment and bounded raw output, or buffer text commands. | `execFileBytes`, `execFileBuffered` |
| `@jini-ai/platform` | Process supervision, PTYs, readiness and public URL/DNS guards. | `spawnBackgroundProcess`, `createTerminalService`, `assertSafePublicUrl`, `createValidatingLookup`, `spawnPipedProcess` |
| `@jini-ai/platform/process` | Launch a child with immediately available stdout and stderr pipes for readiness checks. | `spawnPipedProcess` |
| `@jini-ai/platform/open-browser` | Ask the desktop's registered browser to open an HTTP(S) URL from Node on macOS, Windows or Linux. | `openBrowser`, `OpenBrowserResult` |
| `@jini-ai/platform/process/supervisor` | Run the supervisor as a separate Node script for bundled hosts. | Side-effect module |
| `@jini-ai/platform` | Poll a fixed discovery endpoint and return the first bounded response body that satisfies caller readiness. | `waitForHttpText` |
| `@jini-ai/platform/process` | Launch managed process groups with an optional supervisor script path, watch parent identity, and stop detached children and process trees on shutdown. | `launchChild`, `SupervisorStartupError`, `watchParentAndExit`, `watchParentDeath`, `stopAll`, `stopLaunchedChild`, `QUIT_SIGNALS`, `startOwnParentWatchdog`, `stopProcessTree`, `stopDetachedProcessTree`, `stopSpawnedChild` |
| `@jini-ai/platform/fs` | Atomic file and JSON writes, path containment, env lines, file locks, directory registries, PID leases and verified moves. | `writeFileAtomic`, `writeJsonFileAtomicAsync`, `resolvePathWithin`, `upsertEnvLine`, `resolveDirectoryHome`, `createNodeDirectoryWorkspace`, `createDirectoryRegistry`, `createDirectoryRunningLock`, `selectWorkspaceDirectory`, `moveDirectoryVerified` |
| `@jini-ai/platform/fs/durable-json` | Atomic JSON replacement, corruption/quarantine handling and coordinated updates. | `createNodeDurableJsonPorts`, `createDurableJsonFile`, `salvageJsonPrefix` |
| `@jini-ai/platform/fs` | Reserve durable directory aliases and move marker-backed directories by same-filesystem rename. | `openDirectoryAliasIndex`, `createMarkedDirectoryStore`, `AppTrashMarker` |
| `@jini-ai/platform/fs/guarded-reader` | Bounded filesystem reads with roots, deny rules and traversal limits. | `createNodeGuardedReaderFilesystem`, `createGuardedFileReader` |
| `@jini-ai/platform/fs/guarded-reader/windows` | Windows filesystem adapter that gives the guarded reader its descriptor reads without POSIX open flags. | `createWindowsGuardedReaderFilesystem` |
| `@jini-ai/platform/http/guarded` | Opt-in strict HTTPS guard and pinned TLS transport for a single authorized send with bounded upload and reads. | `createStrictGuard`, `createStrictPinnedTransport` |
| `@jini-ai/platform/object-store` | Local filesystem provider for core’s object store | `createLocalFsObjectStoreProvider`, `createLocalFsObjectStore` |

| Prefix | Subpaths |
|---|---|
|`.`|`asset-cache` `child-environment` `command` `fetch-with-timeout` `fs/file-lock` `http/guarded` `http/multipart` `http/public-image` `image/png-encode` `mail` `net` `process` `proxy-env` `retention` `retention/routes` `secrets` `shell` `system` `toolchain`|
|`.`|`web` `web/tool-registrations`|
|`mail`|`email-template` `email-template-agent-tools` `email-template-operations` `email-template-tool-registrations` `feedback-setup` `senders` `smtp` `sql` `test-send` `use-readiness`|
|`object-store`|`site/artifact-provider` `site/registry` `site/setting`|
|`secrets`|`credential-sets` `credential-sets/contracts` `credential-token` `legacy-codecs` `legacy-owner` `root-key` `testing`|
|`secrets/root-key`|`decide` `ensure` `files` `material` `ordered-keyring` `reconcile` `site-keyring-copy` `sources`|

## platform · `@jini-ai/node-adapters`

[README](packages/node-adapters/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-ainode-adapters)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/node-adapters/agent-plugins` | Provide Node filesystem, process and locking effects for plugin lifecycle. | `createNodeAgentPluginEffects` |
| `@jini-ai/node-adapters/fs` | Node file-lock and atomic-writer ports over `@jini-ai/platform` functions. | `createFileLockPort`, `createAtomicWriterPort` |
| `@jini-ai/node-adapters/process` | Node process-control and spawn ports. | `createProcessControlPort`, `createSpawnPort`, `nodeSpawnPort`, `nodeCommandShell` |
| `@jini-ai/node-adapters/revisions` | Inject clocks, UUIDs and hashing for revisions. | `createNodeRevisionRuntime`, `RevisionRuntime` |

## capability · `@jini-ai/file-processor`

[README](packages/file-processor/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aifile-processor)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/file-processor` | Model-independent file reads with CSV delimiter detection and override, shared Office ZIP validation, and formula-safe CSV export. | `createFileReader`, `buildFileReadTool`, `guardOfficeArchive`, `csvExporter`, `FileExtractor`, `FileExporter` |
| `@jini-ai/file-processor/captions` | Parse and write bounded SRT and WebVTT caption cues. | `parseCaptions`, `writeCaptions` |
| `@jini-ai/file-processor/captions` | Accept arrows in WebVTT title text when requested and distinguish size limits (RangeError) from malformed captions (TypeError). | `parseCaptions`, `ParseCaptionsOptions` |
| `@jini-ai/file-processor/isolated` | Extract host-approved attachments in queued Node child processes with timeouts and heap limits. | `createIsolatedFileReader`, `IsolatedFileReaderError` |
| `@jini-ai/file-processor/metadata/image` | Strip raster metadata while preserving visual orientation. Use the lossless export to verify JPEG, classic TIFF, PNG, WebP and GIF without re-encoding. Pass numeric EXIF tag IDs in `allowedExifTags` (or `CAPTURE_EXIF_TAGS`) to retain additional fields, or a list per EXIF directory (`image`, `exif`, `gps`, `interop`), and check what a file still carries with `findImageMetadataLeftovers`. The lossless functions take files up to 256 MiB. | `stripImageMetadata`, `stripImageMetadataLosslessly`, `findImageMetadataLeftovers`, `CAPTURE_EXIF_TAGS`, `ImageMetadataScrubError` |
| `@jini-ai/file-processor/metadata/pdf` | Remove PDF document information and XMP metadata. | `stripPdfMetadata` |
| `@jini-ai/file-processor/read/docx` | Opt-in Word (.docx) text extractor. | `docxExtractor` |
| `@jini-ai/file-processor/read/pdf` | Extract PDF text with page selection, viewer-space text boxes and scanned-page detection. | `pdfExtractor` |
| `@jini-ai/file-processor/read/xlsx` | Opt-in Excel (.xlsx) extractor. | `xlsxExtractor` |
| `@jini-ai/file-processor/read/pptx` | Opt-in PowerPoint (.pptx, .potx) extractor. | `pptxExtractor` |
| `@jini-ai/file-processor/write/docx` | Export content to Word (.docx). | `docxExporter` |
| `@jini-ai/file-processor/write/pdf` | Export PDF graphics and selectable Unicode text, flatten forms, and merge selected, scaled pages with title metadata. | `pdfExporter`, `flattenPdf`, `mergePdfs` |
| `@jini-ai/file-processor/write/pdf` | Merge streamed PDF captures in order and resize each selected page to exact dimensions. | `mergePdfs` |
| `@jini-ai/file-processor/write/pdf` | Flow selectable Unicode text across PDF pages with margins, leading and blank lines. | `createTextPdf` |
| `@jini-ai/file-processor/write/pdf` | Rotate, reorder or delete pages and place images while keeping surviving PDF widgets and annotations. | `editPdfPages` |
| `@jini-ai/file-processor/read/pdf-raster` | Render PDF pages to bounded PNG or JPEG bytes and return pixel dimensions. | `openPdfRaster` |
| `@jini-ai/file-processor/read/pdf/browser` | Read PDF text and signing layout with browser-hosted PDF.js worker and assets. | `createPdfViewerReader` |
| `@jini-ai/file-processor/read/pdf` | Open PDF viewer text and layout with classified loading failures and rule geometry. | `openPdfViewer` |
| `@jini-ai/file-processor/read/pdf` | Find candidate signature and date lines in printed PDF layout. | `findPdfSignatureLines` |
| `@jini-ai/file-processor/write/pdf` | Inspect and fill PDF form fields with caller fonts and hybrid AcroForm fallback. | `inspectPdfForm`, `fillPdfForm` |
| `@jini-ai/file-processor/write/pdf` | Split a PDF into separate outputs from inclusive page ranges. | `splitPdf` |
| `@jini-ai/file-processor/write/pdf` | Discover signature widgets and compose a visual signed PDF copy with an optional audit section. | `findPdfSignatureWidgets`, `signPdfCopy` |
| `@jini-ai/file-processor/write/pptx` | Export PowerPoint decks with styled, editable graphics, notes, and image alt text. | `pptxExporter` |
| `@jini-ai/file-processor/read/docx` | Read bounded whole Word bodies (.docx and .doc) and import rich DOCX as sanitized HTML. | `docxExtractor`, `readWordText`, `readDocxHtml` |
| `@jini-ai/file-processor/read/docx` | Check a DOCX ZIP directory against caller-defined part and expanded-byte limits before decompressing it. | `preflightDocxArchive` |
| `@jini-ai/file-processor/write/docx` | Export rich Word documents with paper size, orientation, margins, breaks, headers, and footers. | `docxExporter` |
| `@jini-ai/file-processor/write/pdf/html` | Lay out rich HTML in PDF with paper size, orientation, margins, breaks, headers, and footers. | `pdfHtmlExporter` |
| `@jini-ai/file-processor/read/docx` | Import editable DOCX HTML with caller-set editor size limits and optional browser raster decoding. | `readDocxHtml` |
| `@jini-ai/file-processor/write/pptx` | Write slides with embedded images in a browser and choose the slide canvas dimensions. | `pptxExporter` |
| `@jini-ai/file-processor/write/pdf/browser` | Write PDF pages with embedded images in a browser. | `pdfExporter` |
| `@jini-ai/file-processor/read/docx` | Read whole DOCX text in a time- and heap-limited worker with optional WordExtractor paragraph spacing. | `readWordText` |
| `@jini-ai/file-processor/read/pdf` | Opt-in PDF text extractor for the file reader. | `pdfExtractor` |
| `@jini-ai/file-processor/read/xlsx` | Read paged Excel display values or a typed workbook with formulas and cached results. | `xlsxExtractor`, `readXlsx` |
| `@jini-ai/file-processor/read/pptx` | Read PowerPoint slides, notes and the design of a template: theme colors and fonts, layouts with placeholder positions, and embedded pictures. | `pptxExtractor`, `readPptx` |
| `@jini-ai/file-processor/write/docx` | Export Word (.docx) with styles, lists, tables, and images from blocks or sanitized HTML. | `docxExporter`, `DocxHtmlDocument` |
| `@jini-ai/file-processor/write/pdf` | Export content to PDF and merge PDFs. | `pdfExporter`, `mergePdfs` |
| `@jini-ai/file-processor/write/pptx` | Export PowerPoint (.pptx) with deck metadata, image alt text, editable styled text and shapes. | `pptxExporter`, `PptxDeck`
| `@jini-ai/file-processor/write/xlsx` | Write typed Excel workbooks with formulas and cached results. | `xlsxExporter` |
| `@jini-ai/file-processor/write/xlsx` | Update an original Excel workbook with typed cells, retaining supported number formats and cached formula values. | `xlsxExporter` |
| `@jini-ai/file-processor/read/xlsx` | Keep worksheet dimensions contributed by merged ranges while exposing only the cells that own values. | `readXlsx` |
| `@jini-ai/file-processor/read/xlsx` | Read highly compressible Excel workbooks under explicit input and expanded byte caps. | `readXlsx` |
| `@jini-ai/file-processor/write/xlsx` | Choose how Excel displays dates while preserving the full cell timestamp. | `xlsxExporter` |
| `@jini-ai/file-processor/write/xlsx` | Compress Excel exports with deflate under source and output byte limits. | `xlsxExporter` |
| `@jini-ai/file-processor/csv-dialect` | Detect comma, semicolon, tab and pipe CSV dialects from logical records. | `detectCsvDelimiter` |
| `@jini-ai/file-processor` | Import bounded CSV records with original field values and configurable handling of empty lines. | `createFileReader` |

## platform · `@jini-ai/sidecar`

[README](packages/sidecar/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aisidecar)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/sidecar` | Ports, daemon discovery and parent-death monitoring | `allocatePort`, `discoverDoor`, `startOwnParentWatchdog`, `watchParentDeath` |
| `@jini-ai/sidecar/respawn-policy` | Decide bounded backoff, restart or refusal after a helper-process failure. | `createRespawnPolicy` |
| `@jini-ai/sidecar/supervisor` | Supervise a daemon via explicit process, clock, scheduler and reporting ports. | `createDaemonSupervisor` |
| `@jini-ai/sidecar/supervisor/node` | Native process, registry and scheduler adapters for the supervisor. | `createSupervisorRegistry`, `createNodeDaemonProcessAdapter`, `createNodeSupervisorScheduler` |

| Prefix | Subpaths |
|---|---|
|`.`|`daemon-connection` `daemon-origin` `daemon-park-recovery`|

## chat · `@jini-ai/chat`

[README](packages/chat/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aichat)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/chat/react/openui` | Lazy Open UI engine for reply screens. | `openUI` |
| `@jini-ai/chat` | Chat contracts, transcript projection and streaming parsers. | `ChatTransport`, `buildTranscript`, `parsePartialJson`, `splitOnQuestionForms` |
| `@jini-ai/chat/browser/frontend-session-bridge` | Framework-free, scoped page-control transport shared by React and vanilla hosts. | `createFrontendSessionBridge`, `openFetchFrontendStream` |
| `@jini-ai/chat/browser/session-store` | Persist embed/session state through browser storage ports. | `createBrowserSessionStore` |
| `@jini-ai/chat/core` | Message/transport contracts, transcripts, partial JSON, question forms and tool/artifact parsing. | `ChatTransport`, `buildTranscript`, `parsePartialJson`, `splitOnQuestionForms` |
| `@jini-ai/chat/core/ag-ui` | Project chat/run events into AG-UI and close interrupted message boundaries. | `createAgUiTranslationState`, `translateAgentEventToAgUi`, `closeAgUiRun` |
| `@jini-ai/chat/core/ag-ui/reduction` | Reduce AG-UI events back into chat events, accumulating tool-call arguments per run. | `createAgUiToAgentTranslationState`, `translateAgUiEventToAgentEvent` |
| `@jini-ai/chat/core/run-events` | Translate daemon wire events to chat events and terminal notices. | `asString`, `parseUsageEvent`, `translateRunAgentPayload` |
| `@jini-ai/chat/react` | Chat hooks, composer/pane components and agentic surface cards over injected transport. MCP UI hosts need the [Zod override](packages/chat/README.md#mcp-ui-renderer). | `ChatPane`, `useRunStream`, `registerToolRenderer` |
| `@jini-ai/chat/react` | Chat hooks, composer/pane components, safe streamed Markdown, explicit tool-retry projection and agentic surface cards over injected transport. | `ChatPane`, `Markdown`, `useRunStream`, `registerToolRenderer` |
| `@jini-ai/chat/react` | Require an explicit composer model choice for a runtime with no concrete default. | `ChatPaneAgent.requireExplicitModelChoice` |
| `@jini-ai/chat/react` | Preview cached CSV and TSV attachments in scrollable tables with sticky headers, bounded rows, and a plain-text fallback. | `ChatPane` attachment preview |
| `@jini-ai/chat/react` | Admit a resolved A2UI image URL before chat loads it. | `ChatSurfaces.a2ui.allowImageUrl` |
| `@jini-ai/chat/react/conversations` | Restore or create a stored conversation at startup and serialize edits with partial batch-delete results. | `createConversationController` (its initialize, removeMany and serializeEdits methods), `ConversationBatchDeleteResult` |
| `@jini-ai/chat/core` | Verify that a claimed rendered surface has both a successful tool result and a placement acknowledged for the same run. | `assessClaimedSurface`, `CLAIMED_SURFACE_INCOMPLETE`, `ClaimedSurfaceOutcome` (reads a run settlement's surfacePlacements) |
| `@jini-ai/chat/react/conversations` | Store, select and delete conversations | `createConversationController`, `useStoredConversations`, `useConversationDeleteConfirmation` |
| `@jini-ai/chat/react/embed` | Mount an embeddable chat widget with host copy and header. | `EmbedChatWidget`, `mountEmbedChat` |
| `@jini-ai/chat/react/styles/reference.css` | Optional reference stylesheet. | stylesheet |
| `@jini-ai/chat/react/styles/screens.css` | Styles for Open UI reply screens: the library stylesheet, video player sizing and wide-table scrolling. | stylesheet |
| `@jini-ai/chat/react/styles/todo-card.css` | Optional styles for the to-do card: toggle, scrolling list, status marks and done button. | stylesheet |
| `@jini-ai/chat/server/ag-ui/run-input` | Bound AG-UI history, IDs, forwarded agent and tab binding. | `resolveAgUiRunInput`, `resolveAgUiMessages` |
| `@jini-ai/chat/server/durable-runs` | Recover interrupted runs and retain the failed attempt’s saved exit code and signal in its terminal notice. | `createDurableRecovery` |
| `@jini-ai/chat/server/turn-dedupe` | Deduplicate turns per scope, user turn and provider attempt. | `createTurnDedupe`, `TurnDedupePort`, `TurnAdmission` |
| `@jini-ai/chat/store` | Async owner-scoped conversation/message store contracts and paging errors. | `ChatStore`, `ChatOwnerScope`, `ChatStoreError` |
| `@jini-ai/chat/store/legacy` | Local-project chat session-mode vocabulary. | `ChatSessionMode` |
| `@jini-ai/chat/store/legacy/sqlite` | Synchronous legacy conversation/message CRUD and unchanged DDL. | `listConversations`, `upsertMessage`, `LEGACY_CHAT_DDL` |
| `@jini-ai/chat/store/pglite` | Borrowed PGlite chat store and bounded maintenance. | `createPgliteChatStore`, `createPgliteChatMaintenance` |
| `@jini-ai/chat/store/postgres` | Borrowed Postgres chat store and bounded maintenance. | `createPostgresChatStore`, `createPostgresChatMaintenance` |
| `@jini-ai/chat/store/sqlite` | SQLite chat storage, maintenance and legacy history DDL. | `createSqliteChatStore`, `createSqliteChatMaintenance`, `createChatHistoryStore` |
| `@jini-ai/chat/testing` | Synthetic long transcripts for explicit local/staging checks. | `createLongTranscriptFixture` |
| `@jini-ai/chat/transports/fetch-sse` | Stream a chat POST. **Known bug** — `onDone` can fire after `onError` because the pump always finishes in `finally`. | `createFetchSseTransport`, `buildJsonChatRequest`, `mapJsonChatSseFrame`, `resolveChatEndError` |
| `@jini-ai/admin/screens/storage/storage-screen-bindings` | Report storage failures with an incident reference and a safe diagnostic class in the log. | `createStorageReporter` |
| `@jini-ai/admin/shell/components/AssistantDock/hooks/use-chat-display-preferences.hooks` | Chat display preferences in AssistantDock | `useChatDisplayPreferences` |
| `@jini-ai/chat/core` | Summarize a transcript through a selected message and build a quoted seed for a new conversation. | `planMessageFork`, `buildForkSeed` |
| `@jini-ai/chat/react` | Fork a conversation from a message through host persistence and optional summarizer ports. | `useForkFromMessage` |

| Prefix | Subpaths |
|---|---|
|`.`|`core/assistant-client/ag-ui-approval-relay` `core/assistant-tool-metadata` `core/durable-runs/run-finalizer` `i18n/dictionaries` `store/attempt-base-retention` `store/runtime` `transports/ag-ui` `transports/http`|
|`.`|`vanilla` `vanilla/style.css`|
|`browser`|`agent-inventory` `embed-send-bridge` `lazy-loader`|
|`react`|`admin-execution/ai-agent-presentation` `admin-execution/hooks/use-ai-agent-presentation.hooks` `bridged-chat` `chat-cleanup/ChatCleanupPanel` `chat-cleanup/chat-cleanup.hooks` `chat-pane`|
|`react`|`components/RoutedA2uiSurfaceCard` `conversation-chat-pane` `styles/chat-settings.css` `styles/conversation-list.css`|
|`server`|`ag-ui` `ag-ui/resume` `chat-cleanup-routes` `durable-runs`|

## admin · `@jini-ai/admin`

[README](packages/admin/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiadmin)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/admin/screens/routines/Routines` | Edit recurring routine schedules with the host picker while preserving saved one-time and cron schedules. | `bindRoutineSchedulePicker`, `isPickerSchedule`, `isPickerKind`, `toPickerSchedule`, `PickerSchedule` |
| `@jini-ai/admin/screens/themes/ThemeFileEditor` | Edit one theme source file through the host's authenticated request, without overwriting a version someone else saved. | `ThemeFileEditor` |
| `@jini-ai/admin` | Framework-free panel, route and transport contracts. | `AdminPanel`, `resolvePanels`, `buildNav` |
| `@jini-ai/admin/screens/settings/settings-ui-bindings` | Adapt host UI kit components and bind the version-only Settings About panel. | `createSettingsUiKitAdapters`, `bindSettingsAboutPanel` |
| `@jini-ai/admin/agent-plugins` | Run operator installs, uninstalls and activation through host-authorized mutation ports. | `createAgentPluginsController`, `AgentPluginAdminMutationPort`, `OperatorInstallSource` |
| `@jini-ai/admin/screens/settings/settings-ui-bindings` | Bind host UI components and version details to the settings dialog. | `createSettingsUiKitAdapters`, `bindSettingsAboutPanel` |

| Prefix | Subpaths |
|---|---|
|`.`|`agent-plugins` `browser` `comments` `contracts/*` `core` `forms` `media` `playground` `react` `redirects` `security` `seo` `seo/adapters/http` `seo/adapters/memory` `seo/conformance` `seo/react`|
|`.`|`sites/transfer/use-export-password.hooks` `source-control` `users/users-i18n` `widgets`|
|`agent-plugins`|`adapters/http` `adapters/memory` `conformance` `models` `react`|
|`browser`|`server-reconnect` `settings-events` `shell-navigation`|
|`comments`|`adapters/http` `adapters/memory` `conformance` `react`|
|`comments/react/comments-i18n`|`comments-hooks-i18n` `comments-queue-i18n` `comments-row-menu-i18n` `comments-settings-i18n` `create-comments-dictionary`|
|`core`|`bind-dictionary-names` `i18n-common` `module` `react` `settings-tabs`|
|`deployment`|`Deployment.hooks` `api/deployment-api` `api/deployment-api.types` `deployment-i18n` `host/hooks/deployment-overview-port.hooks` `host/hooks/dockerfile-source-port.hooks` `host/hooks/publish-credentials-port.hooks`|
|`forms`|`adapters/http` `adapters/memory` `conformance` `react`|
|`media`|`adapters/http` `adapters/memory` `conformance` `react` `react/media.css`|
|`pages`|`PageEditor` `PageEditorPreview` `Pages` `Pages.hooks` `ThemePageDetailsModal.hooks` `api/pages-api` `api/pages-api.types` `lib/embed-placeholder` `lib/page-preview-youtube` `lib/prettify-html` `page-editor-host`|
|`pages`|`page-editor-i18n` `page-editor-rules` `page-route-rules` `pages-i18n` `pages-list-rules`|
|`pages/hooks`|`page-editor-host.hooks` `pages-port.hooks` `pages-tab-url.hooks` `theme-canvas-port.hooks` `theme-canvas-wrapper` `theme-pages-fake-port` `theme-pages-port.hooks` `use-editor-html-jump.hooks`|
|`pages/hooks`|`use-interactive-flush.hooks` `use-page-editor.hooks` `use-pages.hooks` `use-theme-pages.hooks`|
|`playground`|`adapters/http` `adapters/memory` `conformance` `react`|
|`posts`|`PostAuthorFields` `PostPublishingFields` `PostSettingsDialog` `PostUrlDialog` `Posts` `Posts.hooks` `api/posts-api` `api/posts-api.types` `hooks/posts-list-port.hooks` `hooks/use-post-editor-ui.hooks`|
|`posts`|`hooks/use-posts.hooks` `post-editor-route-key` `post-url-dialog.css` `view-tabs`|
|`posts/editor`|`PostDeleteConfirmDialog` `notices/PostAutosaveRecoveryBanner` `notices/PostAutosaveStaleBanner` `notices/PostVersionConflictBanner` `template/PostEditorTemplateModalGate` `template/PostEditorTemplatePicker`|
|`posts/editor`|`toolbar/ToolbarCharacterCount` `toolbar/ToolbarOverflowMenu`|
|`posts/posts-i18n`|`create-posts-dictionary` `posts-editor-header-i18n` `posts-errors-i18n` `posts-list-i18n` `posts-list-sort-i18n` `posts-save-feedback-i18n` `posts-settings-dialog-i18n` `posts-slug-collision-i18n`|
|`posts/posts-i18n`|`posts-template-preview-i18n` `posts-toolbar-blocks-i18n` `posts-toolbar-marks-i18n` `posts-toolbar-style-i18n` `posts-trash-dialog-i18n` `posts-url-dialog-i18n`|
|`publish-content`|`screen/hooks/publish-availability.store` `screen/hooks/publish-request.store` `screen/hooks/use-publish-section-button.hooks` `screen/publish-scope`|
|`react`|`entities` `kit` `overlays` `settings/SettingsPageLayout` `shell` `shell/Placeholder` `shell/appearance` `sidebar-customization` `testing-kit` `data-table.css`|
|`recovery`|`api/recovery-api` `recovery-i18n` `rules`|
|`recovery/hooks`|`recovery-port.hooks` `restore-flow-port.hooks` `use-recovery-navigation.hooks` `use-recovery.hooks` `use-restore-flow.hooks`|
|`redirects`|`adapters/http` `adapters/memory` `conformance` `react`|
|`roles`|`PolicyRow` `Roles` `Roles.hooks` `RolesSection` `hooks/use-roles.hooks` `i18n/roles-sentence-parts` `roles-i18n` `rules`|
|`screens`|`analytics` `comments` `comments/api/comments-api` `comments/api/comments-api.types` `forms` `locale` `redirects` `redirects/redirects-i18n` `seo` `seo/seo-i18n` `webmcp/BrowserAgentSettingsPanel`|
|`screens`|`webmcp/browser-agent-settings.hooks` `webmcp/webmcp-i18n` `widgets` `widgets/api/widgets-api` `widgets/api/widgets-api.types`|
|`screens/analytics`|`analytics-i18n` `api/analytics-api` `api/analytics-api.types` `hooks/analytics-dependencies.hooks` `hooks/analytics-port.hooks` `hooks/use-analytics.hooks`|
|`screens/assistant-settings`|`AdminAssistantSwitch` `AdminPermanentDeletes` `AdminSubagents` `AssistantDaemonRestart` `AssistantToggleRow` `OwnerGrantStatus` `VisitorAssistantPanel` `VisitorAssistantTabs` `VisitorToolsPanel` `admin-subagents.types`|
|`screens/assistant-settings`|`use-admin-assistant-switch.hooks` `use-admin-permanent-deletes.hooks` `use-ai-assistant-locale-sync.hooks` `use-ai-assistant.hooks` `use-assistant-owner-grant.hooks` `use-visitor-assistant-panel.hooks`|
|`screens/assistant-settings`|`use-visitor-assistant-tabs.hooks` `use-visitor-credential-form.hooks` `use-visitor-tools.hooks` `visitor-credential-form-actions` `visitor-credential-form-port` `visitor-credential-form.rules`|
|`screens/auth`|`Login` `Login.hooks` `OwnerRecoverySignIn` `OwnerRecoverySignIn.hooks` `api/auth-api` `auth-host-slots` `hooks/login-port.hooks` `hooks/use-login.hooks`|
|`screens/authentication`|`Authentication` `authentication-host-slots` `authentication.css` `model/provider-schemas`|
|`screens/collections`|`CollectionEntries` `Collections` `EditFieldsDialog` `LifecycleConfirmDialog` `NewContentTypeDialog` `api/collections-api` `api/collections-api.types` `collections-host-kit` `rules`|
|`screens/collections/collections-i18n`|`collections-audit-embed-i18n` `collections-dialogs-i18n` `collections-entries-i18n` `collections-hooks-i18n` `collections-lifecycle-i18n` `collections-list-i18n` `create-collections-dictionary`|
|`screens/collections/hooks`|`collection-entries-dependencies.hooks` `collection-entry-editor-dependencies.hooks` `collections-dependencies.hooks` `edit-fields-dialog-dependencies.hooks` `edit-fields-dialog-port.hooks`|
|`screens/collections/hooks`|`new-content-type-dialog-dependencies.hooks` `new-content-type-dialog-port.hooks` `use-collection-entries.hooks` `use-collection-entry-editor.hooks` `use-collections.hooks` `use-edit-fields-dialog.hooks`|
|`screens/collections/hooks`|`use-json-field-control.hooks` `use-lifecycle-confirm-dialog.hooks` `use-new-content-type-dialog.hooks`|
|`screens/consent`|`ConsentOverviewTab` `CookieConsent` `consent-autosave` `consent-dictionary` `consent-i18n` `consent-settings.css` `rules` `settings.hooks` `use-consent-page.hooks`|
|`screens/content-analysis`|`ContentAnalysisCard` `content-analysis-i18n` `hooks/content-analysis-dependencies.hooks` `hooks/content-analysis-port.hooks` `hooks/use-content-analysis.hooks` `rules`|
|`screens/dashboard`|`Dashboard` `dashboard-i18n` `dashboard-view.types` `dashboard.css` `hooks/dashboard-port.hooks` `hooks/fake-dashboard-port` `hooks/use-dashboard.hooks` `rules`|
|`screens/database`|`Database` `Database.hooks` `api/database-api` `database-i18n` `rules`|
|`screens/database/hooks`|`migrate-forward-section-port.hooks` `schema-state-section-port.hooks` `timeline-section-port.hooks` `use-migrate-forward-section.hooks` `use-schema-state-section.hooks` `use-timeline-section.hooks`|
|`screens/email`|`Email.hooks` `EmailActivityTab` `EmailAutomationsTab` `EmailOverviewTab` `EmailParts` `EmailProviderTab.hooks` `EmailSegments` `EmailSenderTab` `EmailTemplateEditor` `EmailTemplateEditor.hooks` `EmailTemplatesTab` `api/mail-status-api`|
|`screens/email`|`api/mail-status-api.types` `email-api` `email-api.types` `email-i18n` `email.css`|
|`screens/email/hooks`|`email-load.hooks` `use-email-activity.hooks` `use-email-overview.hooks` `use-email-provider.hooks` `use-email-sender.hooks` `use-email-template-editor.hooks` `use-email-template-view.hooks`|
|`screens/email/hooks`|`use-email-templates.hooks` `use-email.hooks`|
|`screens/forms`|`api/forms-api` `api/forms-api.types` `create-forms-dictionary` `forms-attributes-explainer-i18n` `forms-editor-chrome-i18n` `forms-editor-i18n` `forms-email-i18n` `forms-field-editor-i18n` `forms-field-settings-i18n`|
|`screens/forms`|`forms-leave-guard-i18n` `forms-list-i18n` `forms-submissions-i18n` `index-aligned-translations`|
|`screens/fs-files`|`folder-drop-port` `folder-drop.rules` `use-folder-drop.hooks` `use-native-folder-picker.hooks`|
|`screens/import-export`|`GitBackupCard` `ImportExport` `api/import-export-api` `git-backup-rules` `hooks/git-backup-port.hooks` `hooks/use-git-backup.hooks` `hooks/use-import-export.hooks` `import-export-i18n` `import-export-links`|
|`screens/integrations`|`IntegrationsRedirect` `agent-plugin-ports` `api/integrations-api` `hooks/use-integrations-redirect.hooks` `integrations-i18n`|
|`screens/library`|`Library` `Library.hooks` `hooks/library-api-port.hooks` `hooks/library-port.hooks` `hooks/use-library.hooks` `library-i18n/create-library-dictionary` `library-i18n/library-i18n-data` `rules`|
|`screens/media`|`Media` `api/media-api` `grid-size` `media-providers-port` `media-tabs.hooks` `media.css` `pinned-media-providers` `rules`|
|`screens/media/hooks`|`fake-media-port` `media-port.hooks` `use-edit-media-modal.hooks` `use-edit-media-panel.hooks` `use-media-card-details.hooks` `use-media-card-metadata.hooks` `use-media-grid-size.hooks` `use-media-item-link.hooks`|
|`screens/media/hooks`|`use-media-preview.hooks` `use-media-tabs.hooks` `use-media.hooks`|
|`screens/media/media-i18n`|`create-media-dictionary` `media-addons-i18n` `media-dialogs-i18n` `media-edit-panel-i18n` `media-hooks-i18n` `media-html-attributes-i18n` `media-library-i18n` `media-toolbar-i18n`|
|`screens/menus`|`MenuEditor` `MenuEditor.hooks` `MenuPageLinkFields` `MenuPageLinkFields.hooks` `Menus` `api/menus-api` `api/menus-api.types` `html-rules` `menus-host-kit` `page-link-rules`|
|`screens/menus/hooks`|`menus-dependencies.hooks` `use-menu-editor-state.hooks` `use-menu-editor-writes.hooks` `use-menu-editor.hooks` `use-menus.hooks` `use-route-guarded-menu-editor.hooks`|
|`screens/menus/menus-i18n`|`create-menus-dictionary` `menus-editor-i18n` `menus-item-advanced-i18n` `menus-item-fields-i18n` `menus-list-i18n` `menus-page-link-i18n`|
|`screens/observability`|`Observability` `api/observability-api` `api/observability-api.types` `observability-i18n` `observability-visuals` `observability.css` `queries-panel` `recent-errors-panel` `recent-errors-rules` `recent-errors.css`|
|`screens/observability`|`tool-gaps-panel` `speed-panel` `speed-rules` `trace-port`|
|`screens/observability/hooks`|`observability-status-dependencies.hooks` `recent-server-errors-dependencies.hooks` `use-observability-status.hooks` `use-observability-tab.hooks` `use-queries-tab.hooks` `use-recent-error-item.hooks`|
|`screens/observability/hooks`|`use-recent-server-errors.hooks` `use-speed.hooks`|
|`screens/plugins`|`AddAgentPluginPanel` `AddPluginPanel` `AgentPluginDisableConfirmDialog` `AgentPluginLinkedLock` `AgentPluginManageButton` `AgentPluginMaturity` `AgentPluginMemoryPanel` `AgentPluginRow` `AgentPluginSurfaceFrame`|
|`screens/plugins`|`AgentPluginUpdateControl` `AgentPlugins` `AgentPlugins.hooks` `PackageFilesModal` `PluginPackageFilesModal` `PluginProviderSettingField` `PluginProviderSettingField.hooks` `PluginRemoveConfirmDialog` `PluginRow`|
|`screens/plugins`|`Plugins` `add-plugin-tab-soon` `admin-surface-theme` `agent-plugins-binding` `agent-plugins-visuals` `api/plugins-api` `api/plugins-api.types` `composer-capabilities` `composer-skills.hooks` `plugins-binding`|
|`screens/plugins`|`plugins-i18n` `plugins-i18n-load` `plugins-memory-i18n` `plugins-visuals` `provider-settings-dialog.css` `resolve-composer-discovery-outcome` `rules` `rules-context` `selected-skills`|
|`screens/plugins/hooks`|`agent-plugin-memory-port.hooks` `agent-plugin-surfaces-port.hooks` `plugin-install-port.hooks` `plugins-port.hooks` `use-admin-surface-frame.hooks` `use-agent-plugin-details-modal.hooks`|
|`screens/plugins/hooks`|`use-agent-plugin-disable-confirm.hooks` `use-agent-plugin-install.hooks` `use-agent-plugin-memory.hooks` `use-agent-plugin-surfaces.hooks` `use-agent-plugin-tab.hooks` `use-agent-plugin-update.hooks`|
|`screens/plugins/hooks`|`use-linked-lock-tip.hooks` `use-plugin-install.hooks` `use-plugin-package-files.hooks` `use-plugin-provider-settings.hooks` `use-plugin-remove-confirm.hooks` `use-plugin-row-focus.hooks` `use-plugins.hooks`|
|`screens/providers`|`AlwaysAllowPanel` `Providers` `Providers.hooks` `always-allow-ports` `always-allow-rules` `always-allow.css` `api/providers-api` `hooks/use-always-allow.hooks` `hooks/use-providers.hooks` `providers-binding`|
|`screens/providers`|`providers-i18n`|
|`screens/routines`|`RoutineForm` `Routines` `Routines.hooks` `RoutinesMount` `project-routine-row` `routines-api`|
|`screens/settings`|`ExternalMcpRemoveConfirmDialog` `ExternalMcpSharedChoice` `ExternalMcpSharedChoice.hooks` `ExternalMcpToolPicker` `ExternalMcpToolPicker.hooks` `ExternalMcpToolsModal` `ExternalMcpToolsModal.hooks` `SettingsUi`|
|`screens/settings`|`SettingsUi.hooks` `UserInterfaceSettingsPanel` `UserInterfaceSettingsPanel.hooks` `external-mcp-connection-drift` `external-mcp-drift-copy` `external-mcp-drift-types` `external-mcp-i18n`|
|`screens/settings`|`external-mcp-settings-binding` `external-mcp-tool-drift` `external-mcp-tool-picker-rules` `hooks/use-external-mcp-oauth-connect.hooks` `hooks/use-external-mcp-remove-confirm.hooks`|
|`screens/settings`|`hooks/use-external-mcp-tool-picker.hooks` `hooks/use-settings-active-tab-scroll.hooks` `hooks/use-settings-locale-sync.hooks` `rules` `settings-capabilities-i18n` `settings-execution-i18n` `settings-i18n`|
|`screens/settings`|`settings-interface-i18n` `settings-memory-i18n` `settings-ui-bindings` `user-interface-settings.css`|
|`screens/sites`|`AllSitesTab` `LocalSiteConfirmDialog` `SiteCardView` `SiteTrashTab` `sites-list-rules` `sites-port.hooks` `sites-screen-ports` `use-local-sites.hooks` `use-site-confirm.hooks` `use-sites-config.hooks`|
|`screens/sites`|`use-sites-snapshot.hooks`|
|`screens/skills`|`SkillInstallConfirmation` `SkillRemoveConfirmDialog` `SkillRow` `Skills` `Skills.hooks` `skill-drop` `skill-failure` `skill-upload` `skills-i18n` `skills-screen.types` `skills-visuals` `skills.css`|
|`screens/skills`|`use-skill-confirmation.hooks` `use-skills-tabs.hooks`|
|`screens/storage`|`StoragePanel` `StorageScreen` `api/screenshot-cleanup-api` `api/storage-api` `hooks/use-screenshot-cleanup.hooks` `hooks/use-storage.hooks` `storage-screen-bindings`|
|`screens/taxonomy`|`Taxonomy` `TaxonomyRowMenu` `TaxonomyRowMenu.hooks` `TermPicker` `api/taxonomy-api` `api/taxonomy-api.types` `html-rules` `rules` `taxonomy-host-kit`|
|`screens/taxonomy/hooks`|`merge-term-section-dependencies.hooks` `merge-term-section-port.hooks` `new-taxonomy-form-dependencies.hooks` `new-taxonomy-form-port.hooks` `new-term-form-dependencies.hooks` `new-term-form-port.hooks`|
|`screens/taxonomy/hooks`|`taxonomy-dependencies.hooks` `taxonomy-port.hooks` `term-picker-dependencies.hooks` `term-picker-port.hooks` `use-merge-term-section.hooks` `use-new-taxonomy-form.hooks` `use-new-term-form.hooks`|
|`screens/taxonomy/hooks`|`use-taxonomy-html-embed.hooks` `use-taxonomy.hooks` `use-term-detail-panel.hooks` `use-term-list-reveal.hooks` `use-term-picker.hooks`|
|`screens/taxonomy/taxonomy-i18n`|`create-taxonomy-dictionary` `taxonomy-detail-i18n` `taxonomy-hooks-i18n` `taxonomy-merge-i18n` `taxonomy-screen-i18n` `taxonomy-term-picker-i18n`|
|`screens/trash`|`Trash` `api/trash-api` `hooks/trash-port.hooks` `hooks/use-trash.hooks` `rules` `trash-i18n/create-trash-dictionary`|
|`screens/app-identity`|`AppIdentity` `hooks/use-app-identity.hooks` `rules`|
|`screens/workspace`|`Workspace` `hooks/use-workspace.hooks` `hooks/workspace-port.hooks` `rules`|
|`security`|`access-token-categories` `access-token-providers` `access-token-rows` `adapters/http` `adapters/memory` `api/security-api` `api/security-api.types` `conformance` `custom-credential-forms` `react` `react/live/Security`|
|`security`|`react/live/security-panel-bindings` `security-i18n`|
|`security/host`|`AccessTokensTab` `AccessTokensTab.hooks` `CopyKeysDialog` `Security.hooks` `SiteKeyTab.hooks` `copy-keys-dialog.css`|
|`security/host/hooks`|`access-tokens-port.hooks` `other-credentials-port.hooks` `security-permissions-port.hooks` `site-key-status.rules` `use-access-tokens.hooks` `use-copy-keys.hooks` `use-other-credentials.hooks`|
|`security/host/hooks`|`use-security-permissions.hooks`|
|`shell/components`|`AdminByokKeyPanel.hooks` `AdminFailureNotice/AdminFailureNotice` `AdminFailureNotice/admin-failure-notice.css` `ChatFab/ChatFab` `ChatFab/ChatFab.hooks` `CodeView/preview-modal-icons` `ConfirmActionDialog`|
|`shell/components`|`DevicePreview/DevicePreview.hooks` `DevicePreview/DevicePreviewFrame` `DevicePreview/DevicePreviewToggle` `MailStatusBanner/MailStatusBanner` `MailStatusBanner/mail-status-banner.css`|
|`shell/components`|`MediaEditDialog/MediaEditDialog.hooks` `MediaPickerDialog/JiniMediaPicker.hooks` `MediaPickerDialog/media-picker-port.hooks` `PlainTextBlocks` `SecretInput/SecretInput` `Select/Select.hooks` `SitesSidebarNav`|
|`shell/components`|`TemplateSource/ViewTemplateButton` `TemplateSource/template-source-port.hooks` `WidgetPickerDialog/widget-picker-port.hooks` `line-icon` `shared-components-i18n`|
|`shell/components/AssistantDock`|`AgentFailureCard` `AgentFailureCard.hooks` `AssistantDock` `AssistantDock.binding` `AssistantDock.state.hooks` `DockChatPane` `DockCleanupHeader` `DockHeader` `DockHeaderTip` `DockHeaderTip.hooks` `DockLeadingAccessory`|
|`shell/components/AssistantDock`|`DockSettingsMenu` `FolderDropConfirmation` `FolderDropError` `FolderDropNotice` `FolderDropPathHint` `FolderPathButton` `MessageOverflowModal` `MessageOverflowModal.hooks` `OverflowAwareMcpUiSurfaceCard`|
|`shell/components/AssistantDock`|`SelectedAgentPluginTray` `SlowRunNoticeCard` `SlowRunNoticeCard.hooks` `SubagentsIndicator` `agent-failure` `agent-failure-hints` `agent-failure-scanners` `assistant-dock-i18n` `assistant-dock-props`|
|`shell/components/AssistantDock`|`assistant-runtime-preferences` `chat-agent-plugin-preferences` `chat-display-preferences` `dock-header-rules` `dock.css` `local-cli-selection-echo`|
|`shell/components/AssistantDock/hooks`|`agents-inventory.hooks` `assistant-mcp-ui` `assistant-transport.hooks` `byok-runtime.hooks` `chat-package-kind` `composer-discovery.hooks` `composer-files.hooks` `conversation-refresh.hooks`|
|`shell/components/AssistantDock/hooks`|`execution-config-ledger.hooks` `execution-config-refresh` `execution-config.hooks` `local-cli-selection.hooks` `messages-change.hooks` `open-mcp-ui-link` `run-context.hooks` `runtime-access.hooks`|
|`shell/components/AssistantDock/hooks`|`selected-agent-plugins.hooks` `use-assistant-empty-state.hooks` `use-assistant-runtime-preferences.hooks` `use-chat-agent-plugins.hooks` `use-chat-display-preferences.hooks` `use-composer-send-stop-guard.hooks`|
|`shell/components/AssistantDock/hooks`|`use-routed-a2ui-surface-card.hooks` `use-selected-agent-auth-warning.hooks` `useOverflowDetection.hooks`|
|`shell/components/InstallTabCard`|`InstallTabCard` `install-tab-card.css` `use-folder-upload.hooks` `use-zip-drop.hooks`|
|`shell/components/ServerRestartingBanner`|`ServerRestartingBanner` `hooks/use-server-connection-status.hooks` `server-restarting-banner.css`|
|`shell/components/WidgetConfigFields`|`HtmlAttributeRows.hooks` `PlacementContentFields` `WidgetConfigFields.hooks` `media-content-rules` `widget-config-fields-port.hooks`|
|`shell/hooks`|`admin-execution-credential-port.hooks` `admin-locale-port.hooks` `assistant-chats-port.hooks` `use-admin-appearance-snapshot.hooks` `use-admin-document-locale.hooks` `use-admin-locale.hooks`|
|`shell/hooks`|`use-agent-screen-context.hooks` `use-assistant-chats.hooks` `use-cms-sidebar-label-tooltips.hooks` `use-content-refresh-subscription.hooks` `use-conversation-deep-link` `use-credential-hint.hooks`|
|`shell/hooks`|`use-desktop-view-release.hooks` `use-dock-auto-rail.hooks` `use-drawer-active-item-centring.hooks` `use-external-entry-refresh.hooks` `use-interface-preferences.hooks` `use-list-table-cell-labels.hooks`|
|`shell/hooks`|`use-sidebar-empty-click-toggle.hooks` `use-sites-sidebar-nav.hooks`|
|`shell/lib`|`acceptance-cancellation` `addons-routes` `admin-boot-scope` `admin-draft-identity` `admin-failure-reporter` `admin-frontend-session` `admin-nav-i18n` `admin-post-list-sort` `agent-screen-context` `agent-screenshot`|
|`shell/lib`|`agent-screenshot-bus` `ascii-slug` `assistant-agents-snapshot` `assistant-daemon-activation` `assistant-dock-bus` `assistant-permanent-deletes` `assistant-prompt-bus` `assistant-subagents` `boot-token-fragment`|
|`shell/lib`|`browser-stream` `browser-working-directory-access` `content-refresh-bus` `credential-card-guidance` `credential-submit-error` `descriptor-i18n` `durable-run-subscription` `editor-failure-i18n`|
|`shell/lib`|`editor-template-options.rules` `escape-owned-by-inner-layer` `execution-settings-ledger` `external-entry-refresh` `fetch-query/adapter-context` `i18n-common` `import-export-routes` `live-tiptap-editor`|
|`shell/lib`|`media-embed-extension.hooks` `media-image-extension.hooks` `page-lifecycle` `paint-admin-accent` `plain-text-blocks` `playground-render-target-bus` `queued-daemon-start` `router` `server-failure`|
|`shell/lib`|`settings-effective-reads` `settings-refresh-bus` `shell-failure-log` `slug-redirect-path` `status-labels` `stored-credential-endpoint` `stream-activity` `tab-event-source` `translation-entry` `unchanged-save-warning`|
|`shell/lib`|`unique-id` `version-conflict` `viewer-time-zone` `visitor-tools` `widget-embed-placement-content`|
|`shell/lib/admin-http`|`config` `request` `settings-api` `settings-api.types` `urls`|
|`source-control`|`adapters/http` `adapters/memory` `api/source-control-api` `api/source-control-api.types` `conformance` `host/SourceControl.hooks` `host/hooks/source-control-credentials-port.hooks` `react` `source-control-i18n`|
|`themes`|`default/admin.css` `default/chat.css` `default/manifest.json`|
|`widgets`|`adapters/http` `adapters/memory` `conformance` `react`|
|`widgets/react/widgets-i18n`|`create-widgets-dictionary` `widgets-editors-i18n` `widgets-hooks-i18n` `widgets-library-i18n` `widgets-preview-i18n` `widgets-regions-i18n`|

## canvas · `@jini-ai/canvas`

Board, screen and input guards report specific error codes through `ToolExecutor`.

[README](packages/canvas/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicanvas)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/canvas` | Authorize design commands, revision writes, restore, prototype triggers and transitions, screen alignment metadata, linked content, tokens and artifact output. | `createDesignCanvas`, `CanvasDesignCommands`, `stepFlow`, `createCanvasHtmlPort`, `CanvasGrid`, `CanvasGuide` |
| `@jini-ai/canvas` | Lint authored markup, token drift and hotspot references through `design.screen.lint` with optional revision-bound text contrast and per-screen coverage. | `CanvasLintPort`, `CanvasScreenLint`, `CanvasLintFinding`, `CanvasLintCoverage` |
| `@jini-ai/canvas` | Protect linked component content and hotspot handles across atomic edits, reset selected overrides, and detach while preserving saved HTML. | `designCommandSchemas`, `bindCanvasDesignCommands` |
| `@jini-ai/canvas` | Manage exact HTML component variant matrices and switch linked instances while preserving slot overrides and checkpoint identities. | `designCommandSchemas`, `CanvasComponentVariant`, `CanvasVariantKey` |
| `@jini-ai/canvas` | Swap a slot to the base defaults of a board-local component and refresh all dependent instances atomically when the target changes. | `designCommandSchemas`, `CanvasComponentPropertyType` |
| `@jini-ai/canvas` | Export a revision-pinned screen snapshot SVG through optional host rendering and artifact output. | `CanvasRenderPort`, `CanvasOutputPort`, `designCommandSchemas` |
| `@jini-ai/canvas/adapters/browser-capture` | Render revision-pinned static screens as offline browser-viewable SVG downloads. | `createBrowserSvg` |
| `@jini-ai/canvas/adapters/axe` | Audit the authorized offline viewport and attribute each finding to a unique published handle when available. | `createAxeAudit` |
| `@jini-ai/canvas` | Create HTML screens and copy linked variations through the authorized executor, including atomic batches of up to six with optional outgoing hotspots. | `createDesignCanvas`, `designCommandSchemas` |
| `@jini-ai/canvas` | Move a revisioned screen to Trash with `design.screen.remove` and separately confirm `design.checkpoint.restore` to recover its card, links and component bindings. | `designCommandSchemas`, `bindCanvasDesignCommands` |
| `@jini-ai/canvas` | Let hosts choose the duplicate title, starting screen revision, duplicate spacing and scale, and whether unchanged patches advance revisions. | `bindCanvasDesignCommands`, `CanvasDesignCommandPolicy` |
| `@jini-ai/canvas` | Inspect authored CSS, token references, ancestry, props and optional revision-bound computed measurements through `design.screen.inspect`. | `CanvasScreenInspection`, `CanvasMeasurePort`, `CanvasMeasurement` |
| `@jini-ai/canvas/board` | Display screen-local grids, guides and independently toggled rulers in inert board previews. | `GuidesOverlay`, `GuidesOverlayProps`, `BoardCanvasProps` |
| `@jini-ai/canvas/panels` | Edit a selected screen's guide array through a host executor and toggle local rulers. | `GuidesPanel`, `GuidesPanelProps` |
| `@jini-ai/canvas` | Read authored layout and apply bounded stack, grid and child sizing through revision-checked screen commands. | `CanvasScreenLayout`, `CanvasLayoutEntry`, `CanvasLayoutContainer`, `CanvasLayoutChild` |
| `@jini-ai/canvas` | Apply responsive screen constraints through `design.screen.setConstraints` and read back pins and optional revision-bound boxes through `design.screen.layout`. | `CanvasConstraints`, `CanvasConstraintAxis` |
| `@jini-ai/canvas/panels` | Render element inspection and lint findings, and edit linked components and selected element layout through revision-fenced host commands. | `ComponentPanel`, `ComponentPanelProps`, `InspectPanel`, `InspectPanelProps`, `LayoutPanel`, `LayoutPanelProps`, `LintPanel`, `LintPanelProps` |
| `@jini-ai/canvas` | Store closed compound vector paths with solid paint in board snapshots and checkpoints. Defines an optional headless geometry port. | `CanvasVectorItem`, `CanvasVectorPath`, `CanvasPathOpsPort`, `CanvasPathOperation` |
| `@jini-ai/canvas/board` | Render saved compound vector paths as SVG cards in standard and overlay boards and persist card resizes. | `BoardCanvas`, `BoardSceneElement`, `projectBoard` |
| `@jini-ai/canvas/adapters/parse5` | Inspect parsed HTML fragments with source locations and recovery diagnostics. Bind this analyzer with the handled source scan for HTML component writes. | `createSourceAnalysis` |
| `@jini-ai/canvas/adapters/paper` | Normalize closed paths and combine filled regions in disposable Node workers. | `createPaperPathOps` |
| `@jini-ai/canvas/document-editor` | Edit Markdown and paged rich text with formatting, source mode, host-resolved images and revision-checked HTML updates. | `RichTextEditor`, `RichTextEditorProps`, `EditorImage`, `EditorImageSource`, `EditorIcon`, `EditorTranslate`, `WordProcessor`, `WordProcessorHandle`, `ToolMenu`, `MenuAction` |
| `@jini-ai/canvas/document-editor/style.css` | Style the editor toolbar and document content. | |
| `@jini-ai/canvas/board` | Calculate one-axis snaps, project screen guides and balance adjacent gaps in board units. | `CanvasSnapPort`, `snapAxis`, `projectGuideAnchors`, `equalGap` |
| `@jini-ai/canvas/board` | Snap grouped card drags with opt-in scene drivers and show transient alignment lines and adjacent gaps. Observe native drag gaps in the Excalidraw adapter. | `BoardCanvasProps.snap`, `BoardScenePort`, `BoardCardDrag` |
| `@jini-ai/canvas/adapters/grida-snap` | Bind optional Grida snap and distance math. | `createGridaSnap` |
| `@jini-ai/canvas/views` | Edit Canvas pages with incoming revision rebases. | `CanvasEditor`, `CanvasIncomingRevisionPort` |
| `@jini-ai/canvas/views` | Edit a component's props as fields drawn from its catalog schema, bind properties to page data, and follow draft changes. | `CanvasNodeSettings`, `CanvasDataOptions`, `CanvasSchemaFor` |
| `@jini-ai/canvas/views` | Move, re-parent or remove a page component from a host's own dialog with the controls the page editor uses. | `CanvasNodeControls`, `CanvasParentControl` |
| `@jini-ai/canvas/views` | Let a person change a data binding's refresh, selector and arguments, saved by the host when settings are applied. | `CanvasBindingDetailsPort` |
| `@jini-ai/canvas/views/style.css` | Style the page editor and component settings without touching the preview's own styles. | |
| `@jini-ai/canvas/views/core` | Rebase Canvas documents with configurable order for concurrent child appends. | `rebaseCanvas` |
| `@jini-ai/canvas/views/core` | Read a catalog component's Zod 3 or Zod 4 props as JSON Schema and check props with the catalog's own parse. | `canvasPropsSchema`, `canvasPropsProblems` |
| `@jini-ai/canvas/settings-form` | Let a person edit settings described by a JSON Schema without writing JSON: lists (nested too), free-form maps, text-or-number values, empty values, host-supplied sub-schemas and rules, and a data picker behind a binding port. | `SchemaForm`, `schemaProblems`, `hasUnparsedInput`, `SchemaBindingPort` |
| `@jini-ai/canvas/sketch-editor`, `@jini-ai/canvas/adapters/excalidraw` | Save editable drawing SVG through an optional engine and host callback. | `SketchEditor`, `SketchEditorEnginePort`, `SketchExportToSvgOptions`, `SketchSvgExport` |
| `@jini-ai/canvas/prototype` | Play click, hover and timed prototype links over inert previews with overlay focus and Back. | `PrototypePlayer`, `PrototypePlayerProps`, `PrototypeMeasureRequest`, `PrototypePlayerError` |
| `@jini-ai/canvas/prototype` | Animate prototype links with dissolve, slide, push and smart motion for shared handles, with instant playback for reduced motion or unavailable native support. | `PrototypePlayer`, `CanvasTransitionPort` |
| `@jini-ai/canvas/adapters/excalidraw/fonts` | Copy Excalidraw webfonts into host public assets for offline whiteboards. | `copyExcalidrawFonts` |

Bind `createCustomViews` to a `CustomViewStore` for revision-checked writes. Assign the same root node ID and document `rootId` to the base and saved structure. Store the approved bindings separately and read them with the base and document from a consistent snapshot. Advance the view revision when approvals change. Call `materializeCustomView` to validate and overlay the bindings for rendering with host-resolved data. Use `createCustomViewToolRegistrations` with a host policy to register `view.inspect`, `view.update`, and `view.rebase`. Rebase preserves the approvals and refuses changes that invalidate their targets.

| Prefix | Subpaths |
|---|---|
|`.`|`annotation-canvas` `board` `html-editor` `panels` `prototype` `sketch-editor` `sql` `views` `views/core`|
|`adapters`|`browser-capture` `excalidraw` `grapesjs` `grida-snap`|

## ui · `@jini-ai/ui`

[README](packages/ui/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiui)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/ui` | Search a command palette by accent-folded text, multiple terms or abbreviations. | `CommandPalette` |
| `@jini-ai/ui/mcp-ui/credential-card` | Compose a human-only credential form with multiple secrets and exact integer fields. | `buildCredentialCard` |
| `@jini-ai/ui` | React boards, versions, dialogs, menus, dropzones and i18n. | `ResourceBoard`, `AssetGrid`, `AssetTreeBrowser`, `VersionManagerModal`, `RevisionDiffCard`, `IframeKeepAliveProvider`, `TabbedDialog`, `CommandPalette` |
| `@jini-ai/ui` | Edit routine schedules and preview upcoming cron runs, with coded validation for once and cron. | `RecurringSchedulePicker`, `buildScheduleValue`, `cronPreview` |
| `@jini-ai/ui/app-shell` | Expanded mode, deletion prompts and stored preferences | `useExpandedMode`, `useDeleteConfirmation`, `readStoredPreference` |
| `@jini-ai/ui/build-identity` | Notice, with Reload and Dismiss, when the server runs a newer build than the open tab. | `StaleBuildNotice`, `useBuildIdentity` |
| `@jini-ai/ui/browser` | Browser interaction hooks, including disableable file drops with directory expansion or native files. | `useFileDropTarget` |
| `@jini-ai/ui/browser` | Await one native file drop at a time and expose busy state while the host validates and uploads it. | `useFileDropTarget` with `mode: 'native-files'` |
| `@jini-ai/ui/sortable` | Re-export of `@jini-ai/core/sortable` for UI consumers. | `parseSortableOrder`, `mergeSortableOrder`, `applySortableCommand` |
| `@jini-ai/ui/sortable/react` | Reorder host-rendered groups and items with mouse, touch, or keyboard. Pointer releases outside every drop target restore the original order silently. A promise from `onOrderChange` delays the move announcement until the save commits. | `SortableGroups`, `SortableGroup`, `SortableItem`, `useSortableOrder` |
| `@jini-ai/ui/tab-strip` | Controlled tabs with horizontal or vertical keyboard navigation, groups, mounted panels, and host-defined layout. | `TabBar`, `resolveTabBarKeyTarget` |
| `@jini-ai/ui/resource-monitor` | Show memory and CPU readings and host-owned Stop actions in a controlled process dialog. | `ResourceMonitorDialog`, `ResourceMonitorDialogProps`, `ResourceTable` |
| `@jini-ai/ui/resource-monitor.css` | Style the process dialog and its resource table. | stylesheet |
| `@jini-ai/ui` | Trace render failures with an incident reference, host-rendered or hidden recovery, and route retry. | `TracedErrorBoundary` |
| `@jini-ai/ui/tab-strip` | Controlled tabs with horizontal or vertical keyboard navigation, groups, mounted panels, caller-supplied ARIA associations, and host-defined layout. | `TabBar`, `resolveTabBarKeyTarget` |
| `@jini-ai/ui/diagrams/browser` | Load diagram providers with coded module diagnostics and render accessible fallback lists that preserve edge direction and row references. | `loadDiagramProvider`, `mountDiagram`, `renderDiagramList` |
| `@jini-ai/ui/renderers` | Parse diagram artifacts with coded diagnostics and field paths, and render them through the host's Diagram component. | `parseDiagramArtifact`, `createDiagramArtifactRenderer` |

| Prefix | Subpaths |
|---|---|
|`.`|`a2ui` `admin-widgets` `admin-widgets.css` `app-version` `browser` `build-identity` `canvas-support` `charts` `charts/browser` `charts/react` `core` `fetch-query` `fetch-query/tanstack` `find` `find-bar` `import-handoff` `interactive-ui` `remixicon.woff2`|
|`.`|`interactive-ui.css` `interactive-ui/manifests` `live-views` `load-failure.css` `mcp-ui` `number-stepper` `panel-kit` `preview-modal-shell` `react-kit` `react/testing` `remixicon.css` `renderers` `resource-monitor` `settings-dialog.css`|
|`.`|`site-card` `site-card.css` `sortable` `sortable/react` `sortable/style.css` `styles/*` `tab-strip` `tabbed-dialog.css` `theme` `visible-interval` `zoom` `diagrams` `diagrams/browser` `diagrams/react`|
|`mcp-ui`|`cards` `credential-card` `secret-card` `sign-in-card` `surfaces`|

## ui · `@jini-ai/ui-kit`

[README](packages/ui-kit/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiui-kit)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/ui-kit` | Framework-free component contract, agent attrs, guarded confirmation controller. | `KIT_CONTRACT`, `createConfirmController`, `needs` |
| `@jini-ai/ui-kit/react` | Injectable component facades, icon buttons with native tooltips, action-port presses and optional click events, provider, overlays, guarded confirmation. | `KitProvider`, `Button`, `IconButton`, `Select`, `ConfirmDialog`, `Tabs`, `Menu` |
| `@jini-ai/ui-kit/react/native/styles.css` | Style native primary, secondary, and ghost buttons with host theme tokens and built-in fallbacks. | `jini-btn-primary`, `jini-btn-secondary`, `jini-btn-ghost` |
| `@jini-ai/ui-kit/react/native/dialog.css` | Style native dialogs with host theme tokens. | stylesheet |

| Prefix | Subpaths |
|---|---|
|`react`|`native` `native/styles.css` `testing` `ui-binding`|

## capability · `@jini-ai/analytics`

[README](packages/analytics/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aianalytics)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/analytics` | Privacy-bounded visitor-hit normalization/ingestion, daily salts and storage ports. | `ingestHit`, `normalizeIngestContext`, `deriveDailySalt`, `LocalBufferSink` |

| Prefix | Subpaths |
|---|---|
|`.`|`admin-http/routes/recent-hits` `product` `public-http/routes/analytics-ingest`|
|`site`|`agent-tools` `config.settings` `contracts` `forwarding` `jini-adapters` `ports` `salt` `tool-registrations` `visitor-analytics`|

## capability · `@jini-ai/artifacts`

[README](packages/artifacts/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiartifacts)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/artifacts` | Artifact-store port, manifests, publication/regression guards and streaming text suppression. **Keep by owner request (10-07).** | `ArtifactStore`, `createInMemoryArtifactStore`, `assertArtifactPublicationAllowed`, `createTaggedTextSuppressor` |

| Prefix | Subpaths |
|---|---|
|`.`|`node`|

## capability · `@jini-ai/capability-providers`

[README](packages/capability-providers/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicapability-providers)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/capability-providers` | Tokens for auth, storage and payments | `AuthProviderToken`, `StorageProviderToken`, `PaymentsProviderToken` |

| Prefix | Subpaths |
|---|---|
|`.`|`comments` `unsafe-reference` `visitor-auth`|
|`adapters`|`blob-storage` `jwt-auth` `sqlite` `ws`|

## capability · `@jini-ai/cms`

[README](packages/cms/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicms)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/cms` | Content services and contracts. | `executeCommand`, `assertEntityLive`, `requireToolPermission` |
| `@jini-ai/cms/admin-http/routes/themes/duplicate` | Duplicate themes with scalar input validation and explicit host opt-in for structure-only copies. | `themeDuplicateRoute`, `ThemeDuplicateRouteDeps` |

| Prefix | Subpaths |
|---|---|
|`.`|`change-sets/agent-tools` `change-sets/tool-registrations` `comments` `content-types` `core` `entries` `forms` `listing` `listing/request-state` `media` `navigation` `presentation` `redirects` `routing` `routing/public-path`|
|`.`|`routing/site/reserved-paths` `seo` `settings` `site/keep-off-content-store` `taxonomy` `trash` `webmcp/settings` `webmcp/webmcp-i18n` `widgets` `workspace`|
|`admin-http`|`limits` `sea-runtime`|
|`admin-http/http`|`agent-plugins` `change-sets` `entity-not-live` `forms` `forms-write-error` `integrations` `media` `members` `menus` `newsletter` `plugin-hook-error` `posts` `presentation` `publish-content` `redirects` `trash` `widgets` `workspace`|
|`admin-http/routes`|`change-sets/get` `change-sets/list` `change-sets/revert` `commerce/status` `consent/routes` `database/migrate-forward` `database/restore-points` `database/schema-state` `database/timeline` `entries/create`|
|`admin-http/routes`|`entries/lifecycle` `entries/list` `entries/update` `fs-files/custom-root` `fs-files/folder-picker` `presentation/get` `presentation/patch` `presentation/rescan-themes` `seo/get-entry` `seo/get-entry-analyze`|
|`admin-http/routes`|`seo/get-settings` `seo/post-sitemap-regenerate` `seo/put-entry` `seo/put-settings` `site/profile` `sites/local-sites` `sites/site-previews` `sites/sites-home` `trash/items` `trash/list` `trash/purge` `trash/restore`|
|`admin-http/routes`|`trash/shared`|
|`admin-http/routes/agent-plugins`|`admin-surfaces` `connection-sign-in` `files` `install` `install-response` `list` `memory` `set-enabled`|
|`admin-http/routes/assistant`|`delete-execution-credential` `delete-site-credential` `detect-agents` `execution-request-fields` `execution-shared` `get-chat-attachment` `get-execution-credential` `get-settings` `get-site-credential` `list-models`|
|`admin-http/routes/assistant`|`put-execution-credential` `put-settings` `put-site-credential` `shared` `stored-credential-probe` `test-agent` `test-connection` `visitor-tools`|
|`admin-http/routes/comments`|`get-settings` `moderate` `moderation-queue` `put-settings` `shared`|
|`admin-http/routes/content-types`|`lifecycle` `list` `register` `update-fields`|
|`admin-http/routes/email-templates`|`create` `edit-html` `get` `list` `preview` `rename` `render`|
|`admin-http/routes/external-mcp`|`admissions` `delete` `list` `oauth` `oauth-disconnect` `probe` `provider-refusal` `put` `route-helpers` `tool-approvals`|
|`admin-http/routes/forms`|`authoring` `create` `delete-submission` `get-by-id` `get-submission` `list` `list-submissions` `providers` `pull-submissions` `resolve-definition` `update` `write-error`|
|`admin-http/routes/integrations`|`create` `delete` `deliveries` `list` `pause` `shared`|
|`admin-http/routes/media`|`batch-providers` `byte-size` `delete` `delete-provider` `get-providers` `grid` `import-url` `list` `patch-provider` `provider-catalog` `put-providers` `replace` `shared` `stored-media-response` `text` `trash` `update` `upload`|
|`admin-http/routes/media`|`where-used`|
|`admin-http/routes/members`|`create` `delete` `disable` `enable` `get-by-id` `list` `request-magic-link` `shared`|
|`admin-http/routes/menus`|`assign-location` `create` `delete` `get-by-id` `list` `shared` `update-tree`|
|`admin-http/routes/newsletter`|`archive-list` `cancel-campaign` `create-campaign` `create-list` `create-subscription` `get-campaign` `import-subscriptions` `list-campaigns` `list-lists` `list-send-log` `list-subscriptions` `pause-campaign`|
|`admin-http/routes/newsletter`|`remove-subscription` `resend-confirmation` `resume-campaign` `schedule-campaign` `send-campaign` `send-test-campaign` `update-campaign`|
|`admin-http/routes/pages`|`create` `delete` `get-by-id` `list` `update` `update-html`|
|`admin-http/routes/plugins`|`chart-providers` `files` `install` `list` `preview` `project-key-use` `provider-settings` `set-enabled` `uninstall`|
|`admin-http/routes/posts`|`autosave` `create` `delete` `get-by-id` `list` `revision-thinning` `template-preview` `template-preview-embeds` `template-preview-render` `update` `versions`|
|`admin-http/routes/publish-content`|`backstop` `blob-get` `blob-put` `blobs-probe` `bundle-create` `capabilities` `destination` `export` `import` `import-errors` `peer-transport` `peers` `route-helpers` `transport-shared`|
|`admin-http/routes/recovery`|`deep-link` `disclosure` `restore` `restore-points` `status`|
|`admin-http/routes/redirects`|`create` `get-by-id` `hits` `import` `list` `shared` `tombstone` `update`|
|`admin-http/routes/settings`|`clear` `events` `get-effective` `get-raw` `list-definitions` `preview-feed-access` `protected-namespaces` `register-definitions` `reset` `set` `shared`|
|`admin-http/routes/skills`|`files` `guidance` `install` `list` `set-enabled` `uninstall` `update`|
|`admin-http/routes/system`|`assistant-daemon` `assistant-owner-grant` `assistant-permanent-deletes` `assistant-subagents` `browser-telemetry` `credential-copy` `custom-credentials` `deployment-overview` `dockerfile-source` `export-site`|
|`admin-http/routes/system`|`mail-activity` `mail-dns` `mail-providers` `mail-status` `mail-test-send` `module-status` `observability-status` `server-logs` `site-backups` `site-imports` `site-share-password` `site-shares` `sites`|
|`admin-http/routes/system`|`source-control-credentials` `tool-gaps` `timings`|
|`admin-http/routes/system/publish-credentials`|`create` `delete` `list` `shared` `update` `verify`|
|`admin-http/routes/system/publish-site`|`destinations` `preview` `status` `targets` `trigger`|
|`admin-http/routes/taxonomy`|`assign-terms` `create-taxonomy` `create-term` `delete-taxonomy` `delete-term` `list` `merge-confirm` `merge-execute` `merge-plan` `rename-term`|
|`admin-http/routes/themes`|`duplicate` `explore-detail` `explore-file-copy` `explore-file-delete` `explore-file-get` `explore-file-put` `explore-file-rename` `explore-file-reset` `explore-page-publish` `explore-save-original` `explore-shared`|
|`admin-http/routes/themes`|`held-back` `list` `preview`|
|`admin-http/routes/widgets`|`agent-tools-create` `agent-tools-diagnose` `agent-tools-place` `agent-tools-remove` `create` `embed-insert` `embed-remove` `embed-reorder` `get-by-id` `list` `preview` `region-bind` `region-get` `region-mutate-placements`|
|`admin-http/routes/widgets`|`regions-list` `trash` `update`|
|`admin-http/routes/workspace`|`create` `delete` `deps` `get` `list` `update`|
|`asset-transfer`|`asset-destinations` `copy-tool`|
|`comments`|`express` `sql`|
|`comments/site`|`builtin-provider` `comment-targets` `data-module-install` `ip-hash-salt` `provider-selection` `public-markers` `settings` `types`|
|`content-duplication`|`agent-tools` `derive-available-name` `tool-registrations`|
|`content-types`|`site/publish-content` `sql`|
|`core`|`commands` `days-remaining` `tools` `value-readers`|
|`entries`|`publish-ports` `sql`|
|`entries/site`|`contracts` `public-list` `publish-content` `system-content-types` `tool-registrations` `unreadable-owner-entries-repair`|
|`forms`|`capability-card` `email-sender` `express` `field-length-caps` `form-controls` `html` `html-render` `portable-validation` `result-flash` `result-html` `result-query` `sql` `submission-attempts` `validation-messages`|
|`forms/destinations`|`connection-port` `deliver` `key-store` `port` `pull` `rewrite-actions` `select`|
|`forms/site`|`analytics-provenance` `form-destination-manifest` `form-file-storage` `import-remote-submissions` `mail-outbox-readiness` `protect-existing-files` `publish-content` `rate-limit-profile` `submission-ip-expiry-sweep`|
|`fs-files`|`agent-tools` `custom-root-permission` `custom-root-store` `native-folder-picker` `tool-registrations` `write-files`|
|`html`|`document-marks` `site/export-html-policy` `site/safe-url` `site/slug` `site/source-edits` `style-values` `text-layout`|
|`media`|`cover-image` `import` `node` `plugins/document-text/mammoth` `plugins/document-text/unpdf` `publish-ports` `site-transform/image-ops` `site-transform/tool` `slug`|
|`media/site`|`access-evidence` `analytics` `blob-write-bindings` `bootstrap` `chat-preview` `content-type-resolution` `content-type-store` `contracts` `derived-media-link` `document-archive` `duplicate-asset`|
|`media/site`|`hydrate-blob-store-from-seed` `import-media-entity` `import-video-conversion` `large-upload-routing` `library-save-attachment` `list-pending-chat-attachments` `original-bytes` `promote-chat-attachment`|
|`media/site`|`provider-credential-batch` `provider-credential-contracts` `provider-credential-store` `provider-credential-store.memory` `provider-credential-vault` `public-path` `public-urls` `publish-content` `purge-media`|
|`media/site`|`rendition-access` `upload-content-type` `verify-published-media` `view-image-tool` `view-video-tool` `where-used`|
|`media/site-generation`|`agent-tools` `bindings-contracts` `generation-credentials` `media-provider-registry` `provider-credential-save` `providers-tools` `tool-registrations`|
|`media/site-import`|`agent-tools` `bindings` `tool-registrations`|
|`navigation`|`dropdown` `href` `menu-render` `node` `publish-ports` `sql` `types`|
|`navigation/site`|`import-menu` `menu-html-permission` `menu-trash-follow-ups` `publish-content` `repoint-menu-refs` `reverters` `trash-aware-memory-menu-repo` `trash-menu`|
|`pages`|`agent-tools` `authoring-html` `hidden-until-script` `html-change-recording` `html-document-store` `html-document-store.memory` `html-inverse` `html-reverter` `tool-registrations`|
|`posts`|`agent-hold` `agent-tools` `capability-card` `content-stats-tool` `email-template-store` `expected-version` `featured-image` `go-live-sweep` `post` `post-before-save` `post-create` `post-import` `post-publish-ports` `post-read`|
|`posts`|`post-retire` `post-slugs` `post-tool-delete` `post-tool-deps` `post-tool-duplicate` `post-tool-errors` `post-tool-input` `post-tool-list` `post-tool-policy` `post-tool-schemas` `post-tool-update` `post-tool-views`|
|`posts`|`post-trash` `post-update` `post-write-effects` `post-write-fields` `preview-tool` `publish-content` `repo.memory` `reverters` `revision-thinning` `search` `search-index.memory` `slug` `sql` `sql/repo` `sql/repo.rows`|
|`posts`|`sql/revision-refs` `sql/revision-thinning` `tiptap-block-schema` `tiptap-text-schema` `tool-registrations` `version-tools` `versions`|
|`presentation`|`document-shell` `html` `page-head` `site/active-theme-id` `sql`|
|`public-http/http`|`content/posts` `shared/post`|
|`public-http/http/site`|`bare-page` `form-label-inspection` `form-presentation-assets` `form-validation-i18n` `member-auth-script` `render-context` `render-site`|
|`public-http/http/site/render`|`blocks` `components/entry-lists` `components/layout` `components/marketing` `contact-form-widget` `content-html` `doc/doc-nodes` `doc/doc-render-contract` `doc/media-ref` `doc/nodes-media` `media-placeholder`|
|`public-http/http/site/render`|`media-playback-copy` `page-body` `post-body` `template-render-data` `value-readers` `widgets/media` `widgets/placeholder` `widgets/post-content` `widgets/social-entries` `widgets/widget-render-contract`|
|`public-http/middleware`|`canonical-site-host` `public-page-security-headers` `render-theme-override` `theme-asset-dirs` `theme-content-security-headers` `theme-page-preview` `theme-preview-refresh` `theme-static-assets`|
|`public-http/routes`|`agent-plugin-surfaces/export-files` `agent-plugin-surfaces/files` `api-connections/oauth-callback` `content/posts/get-by-slug` `external-mcp/oauth-callback` `external-mcp/oauth-callback-url` `ops/health`|
|`public-http/routes`|`plugin-contributions` `publish-trust/handshake`|
|`public-http/routes/members`|`complete-sign-in` `forgot-password` `login-providers` `me` `oidc-callback` `oidc-start` `oidc-verify-email` `password-sign-in` `reset-password` `route-binding` `set-password` `shared` `sign-in` `sign-out` `unlink-identity`|
|`public-http/routes/site`|`comments-submit` `feed` `llms` `media-rendition` `media-serving-binding` `member-pages` `product-checkout` `products` `robots` `seo-route-shared` `sitemap`|
|`public-http/routes/site/pages`|`extra-head` `listing/listing-state` `redirect-phase` `response` `response-markup` `static-tier` `template-render`|
|`public-http/routes/site/pages/handlers`|`home` `marketing` `post` `post-not-found` `slug-routes` `virtual-page`|
|`public-http/routes/site/pages/render-context`|`collection-lists` `media-metadata` `post-previews` `static-menus` `taxonomy`|
|`publish`|`transfer` `transfer/blob-staging` `transfer/sql/backstop-audit-repo` `transfer/sql/bundle-repo`|
|`publish/content`|`agent-tools` `apply-failure` `apply-report` `apply-retire` `apply-row` `apply-run` `backstop-preview` `backstop-refusal` `backstop-service` `baseline-repo` `composite-blob-source` `connect-destination` `content-hash`|
|`publish/content`|`content-references` `destination-credential` `disconnect-tool` `execute-import` `export-bundle` `file-tree-policy` `gated-hooks` `idempotency` `live-site-policy` `media-references` `peer-registry` `peer-transport`|
|`publish/content`|`peer-transport-error` `peer-url` `peers` `permissions` `plan-rows` `planner` `precheck-reasons` `publish-backstop-file` `publish-ports` `publish-readiness` `publish-tool` `pull` `push-plan` `raw-file-contributor`|
|`publish/content`|`raw-row-contributor` `repo-handler` `report-labels` `run-repo` `seed-hash` `sql/baseline-repo` `sql/raw-row-sqlite` `tool-bindings` `tool-helpers` `tool-metadata` `tool-registrations` `type-registry` `ui`|
|`publish/content`|`ui/PublishContentReportRow`|
|`publish/trust`|`challenge` `connect` `grant` `handshake-client` `handshake-error` `keys` `provisioning` `provisioning-status` `provisioning.node-io` `revocations` `revocations.sql` `session`|
|`react`|`collections/CollectionEntryEditor` `fs-files/fs-files-api` `media`|
|`react/media`|`ExternalProvidersPanel` `MediaEditDialog/MediaEditDialog` `MediaLoadMore` `MediaPickerDialog/MediaPickerDialog` `MediaPickerDialog/MediaPickerDialog.hooks` `chrome-playback-note` `hooks/use-grid-pages.hooks`|
|`react/media`|`hooks/use-media-writes.hooks` `media-icons` `use-media-provider-catalog.hooks`|
|`react/pages`|`PageExternalChangeBanner` `hooks/page-editor-save` `hooks/use-preview-embed-ids.hooks` `page-editor-rules`|
|`react/posts`|`PostCoverImage` `post-editor-input.rules` `post-editor-rules` `posts-list-rules`|
|`react/posts/editor`|`header/PostEditorActions` `header/PostEditorHeader` `notices/PostEditorNotices` `notices/PostEditorSlugCollisionWarning` `preview/PostPreview` `preview/PostPreviewFrame` `view-bar/PostEditorViewBar`|
|`react/posts/hooks`|`post-editor-messages` `post-editor-save.rules` `post-editor-state.rules` `use-post-featured-image.hooks` `use-post-url-dialog.hooks`|
|`react/publish-content`|`PublishContentDialog` `PublishSectionButton` `api/publish-content-api` `criteria-publish-result` `hooks/publish-content-confirm.rules` `hooks/publish-content-port.hooks` `hooks/use-publish-content-confirm.hooks`|
|`react/publish-content`|`publish-criteria-deep-link`|
|`react/widgets`|`EmbedInsertControl/EmbedInsertControl` `EmbedInsertControl/EmbedInsertControl.hooks` `WidgetPickerDialog/WidgetPickerDialog` `WidgetPickerDialog/WidgetPickerDialog.hooks`|
|`react/widgets/WidgetConfigFields`|`HtmlAttributeRows` `MediaContentEditor` `MediaContentEditor.hooks` `WidgetConfigFields` `media-content-rules`|
|`redirects`|`express` `host-config` `publish-ports` `site/phase-handler` `site/publish-content` `site/tool-registrations` `spa` `sql`|
|`seo`|`content-analysis` `content-analyzer-plugin/plugin` `cover-image` `dom` `site/capability-card` `site/page-head-contributor` `site/settings` `site/tool-registrations`|
|`settings`|`publish-ports`|
|`settings/site`|`admin-interface` `chart-provider` `chat-execution-write` `form-delivery` `form-delivery-write` `form-destination` `mail-provider` `mail-sender` `publish-content` `settings-confirm-write` `site-timezone`|
|`settings/site`|`site-timezone-fallback` `site-title` `site-title-preservation` `site-title-reporter` `site-title-write` `tool-deps` `ui-locales-tool` `visitor-tools-configure` `visitor-tools-contract` `visitor-tools-registrations`|
|`settings/site`|`visitor-tools-service` `visitor-tools-write`|
|`site-inspection`|`agent-tools` `section-collector` `site-capabilities` `site-profile` `tool-bindings` `tool-registrations`|
|`taxonomy`|`publish-ports` `render-entry` `site/content-targets` `site/publish-content` `site/publish-term-ids` `site/tool-metadata` `sql`|
|`themes`|`layout` `manifest-v2` `preview/refresh` `preview/roster` `preview/watcher` `template-applicability` `theme-slots` `token-aliases`|
|`themes/files`|`atomic-write` `moves` `original-source` `originals` `read-content` `reviewed-write` `trash`|
|`trash`|`adapters/directory` `adapters/file-registry` `permanent/agent-tools` `permanent/tool-registrations` `sql` `visibility`|
|`trash/site`|`directory-rollback-log` `move-to-trash` `ports` `remove-without-blocker` `scheduler.node` `widget-removal`|
|`trash/site/adapters`|`marker-sql` `media` `member` `member-credential-sql` `plugin` `post` `redirect` `theme`|
|`widgets`|`capability-card` `content-markers` `date-label` `document-markers` `html` `html/gallery-render` `html/html-embeds` `html/media-html` `markers` `media-attributes` `media-tags` `page-embed-types` `publish-ports` `resolvers`|
|`widgets`|`site/declared-content-type-owners` `site/preview-render` `site/publish-content` `sql`|
|`workspace`|`site/repo.sqlite` `site/tool-registrations` `sql`|

## capability · `@jini-ai/cms-forms`

[README](packages/cms/forms/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicms-forms)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/cms-forms` | Validate forms and submissions | `validateFieldDescriptors`, `validateSubmissionPayload`, `buildFormsRateLimitKey` |

## capability · `@jini-ai/commerce`

[README](packages/commerce/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicommerce)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/commerce` | Catalog, checkout and webhooks. Disabled in production composition. | `checkout`, `payOrder`, `toSiteProducts`, `readCommerceStatus` |
| `@jini-ai/commerce/host` | Run the store as one host module: checkout, settlement worker, storefront routes and tools. | `createCommerceModule`, `migrateCommerceCatalog`, `commerceSettlementLockKey` |

| Prefix | Subpaths |
|---|---|
|`.`|`catalog/sql` `checkout-browser` `http` `http/purchase` `money` `react` `repo` `tools`|
|`payments`|`client` `kernel` `ledger/sql` `testkit` `tools`|

## capability · `@jini-ai/computer-use`

[README](packages/computer-use/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicomputer-use)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/computer-use` | Desktop computer use under a person-granted, audited control session; the host passes its own app in `restrictedApps`. | `createComputerUseService`, `ComputerUseDriver`, `computerMcpTools` |
| `@jini-ai/computer-use/cua` | Drive the desktop through Cua Driver, and install its pinned release. | `createCuaDriver`, `cuaProviderEntry`, `install` |
| `@jini-ai/computer-use/sqlite` | Keep the computer-use audit trail and provider choice in SQLite. | `createSqliteComputerAudit`, `createSqliteComputerSettings` |
| `@jini-ai/computer-use/testing` | Test hosts and drivers without touching a real desktop. | `createFakeComputerDriver`, `createFakeComputerPorts`, `runComputerUseDriverConformance` |

## capability · `@jini-ai/cookie-consent`

[README](packages/cookie-consent/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aicookie-consent)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/cookie-consent` | Consent cookies, region and state events | `CONSENT_COOKIE`, `REGION_COOKIE`, `STATE_EVENT` |

| Prefix | Subpaths |
|---|---|
|`.`|`banner.css` `client` `client.min.js` `contract` `extensions.min.js` `node` `plugins` `policy` `react` `render` `server` `trackers`|
|`site`|`config` `cookie-consent` `cookie-list` `document-assets` `document-state` `ensure-privacy-defaults` `hold-trackers` `http` `pre-consent-cache` `privacy-page-template` `readiness` `region-plugins` `request` `revisions` `revisions.repo` `runtime` `service`|
|`site`|`settings` `tool-registrations` `validation`|

## capability · `@jini-ai/devops`

[README](packages/devops/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aidevops)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/devops` | Domain marker. Import the subpaths below. | none (domain marker) |
| `@jini-ai/devops/host-checks` | Run opt-in complexity and why-comment ratchets against pinned Git commits using a versioned host profile. Also available as `jini-host-checks`. | `parseHostProfile`, `runHostChecks` |
| `@jini-ai/devops/host-checks` | Fail an app's CI when it redefines a command Jini already ships. Also `jini-host-checks duplicate-tools`. | `findDuplicateTools`, `shippedToolIds` |
| `@jini-ai/devops/host-checks` | Find removed rationale comments and verify their exact text survives in maintained source. | `scanRationale`, `scanGitRationale`, `classifyBlock`, `extractComments`, `blockId`, `normalizeText`, `commentLines` |
| `@jini-ai/devops/host-checks/ast` | Find React components that call custom hooks without receiving them from the host. | `scanHookSource` |
| `@jini-ai/devops/host-checks/ast` | Check catch handlers and error copy against host policy, with adoption and committed allowance ceilings. | `scanErrorSource`, `defaultErrorCopyPolicy`, `checkErrorRatchet`, `parseErrorBaseline` |
| `@jini-ai/devops/host-checks` | Read debt from a trusted Git commit and derive first-time allowances from that same commit. | `debtAtBase`, `resolveDebtBase`, `resolveTrustedDebtBase` |
| `@jini-ai/devops/host-checks` | Compare weighted findings with saved allowances and carry debt across exact Git renames. | `compareDebt`, `parseFindingBaseline`, `findingBaseline`, `readFindingRows`, `findingRows`, `exactRenames` |

| Prefix | Subpaths |
|---|---|
|`.`|`agent-jobs` `deploy` `dns` `local-dev` `local-dev/dev-proxy-upstream` `react/site-share-expiry` `source-control` `static-export`|
|`backup`|`plan-store` `push-jobs` `upload`|
|`backup/site`|`archive-extensions` `archive-manifest` `archive-media` `backup-service` `bundled-export-file-policy` `credential-warnings` `import-backend` `import-backend-steps` `import-database` `import-keep-off` `import-plugin-state`|
|`backup/site`|`import-registry` `import-restore` `import-restore-placement` `import-verifier` `import-verifier-inventory` `import-verifier-projection` `owned-temp-root` `package-file-inventory` `push-content` `react/ShowMoreImports`|
|`backup/site`|`saved-keys` `saved-keys-port` `service-bindings` `share-backend` `share-database/projection` `share-expiry` `share-export-failure` `share-file-policy` `share-hosting` `share-preparation` `share-preparation-steps`|
|`backup/site`|`share-refusal` `share-registry` `share-retention` `share-service` `share-zip` `sources` `static-copy` `static-download-html` `static-download-landing` `static-download-layout` `static-export-selection`|
|`backup/site`|`static-site-packager` `tool-registrations`|
|`backup/site/import-index`|`admission` `backfill` `errors` `mode` `open` `paging` `payload-namespace` `rows` `store` `sweep`|
|`checks`|`complexity-debt` `coverage` `env-access` `live-verify-checks` `memory-soak` `node` `package-lock` `published-types` `quality-gates`|
|`deploy`|`admin-http/site-update-status` `node` `react`|
|`deploy/react`|`Deployment` `DockerfileTab` `OverviewTab` `StaticSiteTab` `deployment-visuals` `download-dockerfile` `hooks/use-dockerfile-source.hooks` `hooks/use-publish-credentials.hooks` `hooks/use-static-export.hooks`|
|`deploy/react`|`hooks/use-static-publish.hooks` `rules` `site-update-notice`|
|`deploy/site`|`agent-tools` `deploy-config` `deploy-config-registry` `dockerfile` `export-run` `publish-agent-tools` `publish-candidate` `publish-tool-deps` `publish-tool-schema` `tool-registrations`|
|`deploy/site/deploy-ops`|`agent-tools` `registry` `run-ops` `secret-confirm`|
|`deploy/site/deploy-targets`|`host-kit` `registry` `types`|
|`deploy/site/publish-credentials`|`account-label-heal-scheduler` `compatibility-port` `execution-mode` `store` `store-resolution` `store-validation` `types`|
|`deploy/site/static-publish`|`adapter` `admin-publish-read` `credentials` `domain-publish-rows` `domain-publish-tool` `inspection` `publish-history` `publish-run` `types` `verify`|
|`dns`|`node`|
|`dns/site`|`binding.repo` `dns-changes` `dns-tools` `mail-dns-status` `mail-dns-tools` `mail-requirements` `tool-deps` `tools`|
|`packaging`|`electron` `electron/move-to-applications` `electron/typescript`|
|`source-control`|`react` `react/ProvidersTab` `react/hooks/use-source-control-credentials.hooks` `react/rules` `react/source-control-visuals`|
|`source-control/site`|`agent-tools` `bundled-provider-registry` `commit-schema` `commit-target` `credential-bindings` `credential-form` `credential-setup` `provider-kit` `provider-module` `saved-key-bindings` `static-site-packager-port` `store`|
|`source-control/site`|`store.validation` `tool-registrations`|
|`static-export`|`failure-summary` `node`|
|`static-export/site`|`export-preflight` `media-original-urls` `ports` `public-origin-policy` `route-manifest` `site-exporter` `static-security-headers` `theme-preview-manifest`|

## capability · `@jini-ai/memory`

[README](packages/memory/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aimemory)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/memory` | Durable indexed Markdown notes, extraction-attempt logs, verification scorecards and verification logs. | `createNoteStore`, `createExtractionLog`, `enforceVerify`, `createVerifyLog` |

## capability · `@jini-ai/registry`

[README](packages/registry/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-airegistry)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/registry` | Resolve versioned registry entries and initialize tables. | `parseRegistrySpecifier`, `resolveRegistryEntryVersion`, `ensureRegistryTables` |
| `@jini-ai/registry/tool-catalog-builder` | Build/search catalog snapshots with host sources, storage and enrichment. Refresh on registry or host revision changes. Rank separate action entries under one tool while keeping existing action names callable. Verify declared queries rank their tool in the top three. | `buildToolCatalogQuery`, `createRefreshingToolCatalogQuery`, `listToolCatalogEntries`, `assertToolCatalogFindability`, `checkToolCatalogFindability` |
| `@jini-ai/registry/tool-catalog-builder` | Build/search catalog snapshots with host sources, storage and enrichment. Refresh on registry or host revision changes. Verify declared queries rank their tool in the top three. | `buildToolCatalogQuery`, `createRefreshingToolCatalogQuery`, `listToolCatalogEntries`, `assertToolCatalogFindability`, `checkToolCatalogFindability` |
| `@jini-ai/registry/tool-catalog-builder/sqlite` | SQLite catalog snapshots that reactivate on search and describe using a shared connection. | `createSqliteCatalogStoreFactory` |
| `@jini-ai/registry/tool-catalog/sqlite` | Atomic reseeding on a borrowed handle with provenance-aware search and external server disclosure. | `ensureToolCatalogTables`, `reseedToolCatalog`, `getToolCatalogEntry`, `searchToolCatalog` |
| `@jini-ai/registry/tool-search-engines/minisearch` | MiniSearch scoring adapter. | `createMiniSearchToolSearchEngine` |
| `@jini-ai/registry/tool-search-engines/fuse` | Fuse.js scoring adapter. | `createFuseToolSearchEngine` |
| `@jini-ai/registry/tool-search-engines/orama` | Orama scoring adapter. | `createOramaToolSearchEngine` |
| `@jini-ai/registry/tool-search-engines/sqlite-fts5` | SQLite FTS5 scoring adapter using a borrowed connection. | `createSqliteFts5ToolSearchEngine` |

| Prefix | Subpaths |
|---|---|
| `.` | `tool-catalog-builder` `tool-catalog-builder/sqlite` `tool-catalog/sqlite` |
| `tool-search-engines` | `fuse` `minisearch` `orama` `sqlite-fts5` |

## capability · `@jini-ai/sandbox`

[README](packages/sandbox/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aisandbox)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/sandbox/node-worker` | Bounded per-call worker execution with entry paths, codecs, clocks and resource budgets; shared capacity that refuses or queues. | `runInWorkerSandbox`, `renderInWorkerSandbox`, `createNodeWorkerFactory`, `createWorkerCapacity`, `createQueuedWorkerCapacity` |
| `@jini-ai/sandbox/tool-script` | Execute bounded JavaScript tool scripts through a JSON message broker. | `runToolScript`, `ToolScriptError` |

| Prefix | Subpaths |
|---|---|
|`.`|`browser-worker` `core` `e2b` `node-worker/per-call-runner`|

## capability · `@jini-ai/search`

[README](packages/search/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aisearch)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/search` | Site-search provider contract, registry, single-writer indexer and fail-closed query service. | `SearchProvider`, `createSearchProviderRegistry`, `createSearchIndexer`, `createSearchService`, `searchIndexName` |

| Prefix | Subpaths |
|---|---|
|`.`|`contribution` `http-query` `public-http/routes/site/search` `testkit` `tools`|
|`site`|`access` `cms-document-source` `index-state-store` `media-search-source` `settings`|

## capability · `@jini-ai/user-management`

[README](packages/user-management/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiuser-management)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/user-management` | Identity records, repositories, grants, permission vocabulary and domain errors. | `PrincipalRecord`, `SessionRecord`, `permissionCatalog`, `OwnerRecoveryStoreMissingError`, `OwnerRecoveryFailureError` |
| `@jini-ai/user-management/server` | Issue recovery kits, redeem owner recovery codes and reset owner passwords transactionally. | `issueRecoveryCodes`, `recoverOwner`, `resetOwnerPassword` |

| Prefix | Subpaths |
|---|---|
|`.`|`admin` `react` `server` `server/sql` `session-bootstrap`|
|`admin`|`adapters/http` `adapters/memory` `conformance` `react`|
|`admin-http`|`auth` `http/api-keys` `http/users`|
|`admin-http/owner`|`mfa-deps` `mfa-routes` `passkey-route-deps` `passkey-routes` `recovery-routes`|
|`admin-http/routes`|`api-keys/create-principal` `api-keys/issue` `api-keys/revoke` `api-keys/shared`|
|`admin-http/routes/users`|`assign-role` `attach-policy` `create` `create-policy` `create-role` `delete` `delete-policy` `delete-role` `disable` `enable` `list` `list-policies` `list-policy-permissions` `list-roles` `remove-policy-permission` `reset-password`|
|`admin-http/routes/users`|`update` `update-policy` `update-role` `write-policy-permission`|
|`identity`|`api-key-secret` `api-key-service` `api-key-types` `boot-session-token` `builtin-role-grants` `delete-user-service` `owner-reset-env` `permission-grants` `permission-list-tool` `repo` `repo.authentication`|
|`identity`|`repo.authorization` `repo.memory` `role-manage-permission` `site-key-permission` `sql/kernel-user-purge` `sql/kernel-user-trash-adapter` `sql/kernel-user-trash-store` `sql/user-trash-adapter` `tool-registrations`|
|`identity`|`user-manage-permission` `user-purge` `user-purge-types` `username-change-ports`|
|`mail`|`site/capture-clear`|
|`mail/status`|`agent-tools` `delivery-agent-tools` `delivery-tool-registrations` `domain-deps` `host-bindings` `permissions` `provider-agent-tools` `provider-operations` `provider-tool-registrations` `tool-registrations`|
|`member-login`|`credentials` `link-service` `oidc-login` `oidc-request` `providers` `ready-providers` `unlink-identity`|
|`members`|`access-resolver` `agent-tools` `auth-mail` `capability-card` `consent-service` `member-admin-writes` `member-challenge` `member-challenge-request` `member-credentials` `member-sign-in` `member-validation` `password-auth`|
|`members`|`ports` `public-member-auth-response` `public-member-response` `repo` `repo.memory` `repo.sessions` `subscriber-directory` `tool-registrations` `trash-member` `types` `write-service`|
|`newsletter`|`agent-tools` `campaign` `campaign-write-service` `confirmation` `data-module-manifest` `delivery/tool-bindings` `delivery/tool-registrations` `errors` `hooks` `http-error-responses` `launch-gate` `lists` `ports` `repo`|
|`newsletter`|`repo-sends` `repo-subscribers` `repo.memory` `repo.rows` `send-pipeline` `subscriptions` `tool-registrations` `tool-registrations.deps` `types` `unsubscribe`|
|`project-keys`|`attached-vault` `create-vault` `service` `site-references` `site-sealer` `sql/attachments` `tools`|
|`public-http`|`routes/mail/feedback` `routes/newsletter/confirm` `routes/newsletter/unsubscribe`|
|`react`|`kit` `mail/Email` `mail/EmailProviderTab` `mail/EmailTemplateEditor` `mail/email-view.types` `mail/email.css` `members/api/members-api` `members/members-i18n` `roles/api/roles-api` `testing` `users/api/users-api`|
|`react/auth`|`RecoveryCodesCard` `local-owner-signin` `owner-mfa-api` `owner-passkey-api` `owner-recovery-api`|

## capability · `@jini-ai/theming`

[README](packages/theming/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aitheming)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/theming` | Theme token vocabulary, the default theme and the default appearance setting. | `themeTokens`, `requiredTokens`, `defaultTheme`, `defaultAppearance` |
| `@jini-ai/theming` | Validate font declarations, paths, and WOFF2 envelopes with an aggregate font byte budget. | `isThemeFont`, `isThemeFontPath`, `isWoff2`, `maxPackageTotalFontBytes` |
| `@jini-ai/theming` | Register a validated built-in theme from its manifest, token stylesheet, and optional bundled assets. | `defineBuiltInTheme` |
| `@jini-ai/theming/browser` | Paint the cached appearance before app mount and reconcile theme changes with the server. | `startAppearance` |
| `@jini-ai/theming/bootstrap` | Build the head script that paints the saved theme before the app's modules load. | `appearanceFirstPaintScript` |
| `@jini-ai/theming` | Starter manifest.json and commented theme.css from an existing theme. | `templatePackage` |
| `@jini-ai/theming/browser` | Zip, download and read theme packages. | `zipTheme`, `downloadTheme`, `readThemeUpload` |
| `@jini-ai/theming/themes` | Opt-in Glide, Mono and Classic built-in themes. | `glideTheme`, `monoTheme`, `classicTheme` |

| Prefix | Subpaths |
|---|---|
|`.`|`bootstrap` `browser` `fallback` `glass` `react` `react.css` `server` `shell.css` `themes`|

## capability · `@jini-ai/rn-app-modules`

[README](packages/rn-app-modules/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-airn-app-modules)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/rn-app-modules/notifications` | Native notifications inbox view. | `NotificationsInboxView` |

| Prefix | Subpaths |
|---|---|
|`.`|`settings/core` `settings/testing` `sync/core` `sync/testing`|
|`notifications`|`core` `testing`|

## tooling · `@jini-ai/plugin-catalog`

[README](packages/plugin-catalog/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiplugin-catalog)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/plugin-catalog/package.json` | Package metadata | JSON asset |
| `@jini-ai/plugin-catalog/catalog` | Static catalog of installable Jini plugins. | `catalog.json` asset |

## capability · `@jini-ai/vibecoding`

[README](packages/vibecoding/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aivibecoding)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/vibecoding` | Validate conversational edits and undo snapshots. **Keep by owner request (10-07).** | `EditTarget`, `applyEdits`, `createEditHistory` |
| `@jini-ai/vibecoding/node` | Apply atomic text and binary file changes with per-kind byte limits, journal recovery, and bounded durable restore points. | `openFileTreeProject` |
| `@jini-ai/vibecoding/node` | Open a local file tree with atomic revision updates and restore recent revisions across project sessions. | `openFileTreeProject`, `FileTreeProject` |
| `@jini-ai/vibecoding/node` | Keep a file-tree project working when an asset has a name it cannot write back, and list the skipped files for the host. | `FileTreeProject`, `SkippedProjectFile` |
| `@jini-ai/vibecoding/node` | Read a saved file-tree revision back: text by path, a hash and size for each binary file, and any file's exact bytes. | `FileTreeProject`, `RevisionContents`, `RevisionBinary` |
| `@jini-ai/vibecoding` | Capture native turn evidence at revision checkpoints and plan conditional restores with deferred deletions. | `createNativeTurnCapture`, `planTurnUndo`, `NativeEvidence`, `TurnTreeRevision`, `TurnUndoPlan` |
| `@jini-ai/vibecoding/core` | Capture native turn evidence at revision checkpoints and plan conditional restores with deferred deletions. | `createNativeTurnCapture`, `planTurnUndo`, `NativeEvidence`, `TurnTreeRevision`, `TurnUndoPlan` |
| `@jini-ai/vibecoding/core` | Advance a native turn baseline across host saves and keep the author’s captured bytes when a later read disagrees. | `createNativeTurnCapture`, `NativeTurnCommit` |
| `@jini-ai/vibecoding/node` | Read bounded, stable native write evidence from physically contained regular UTF-8 files. | `readNativeWriteEvidence` |
| `@jini-ai/vibecoding/node` | Open file-tree projects with journal recovery and bounded durable restore points. | `openFileTreeProject` |
| `@jini-ai/vibecoding/core` | Revert verified per-turn content changes atomically and require a separate approval to restore deletions. | `createTurnChangeReceipt`, `undoTurnChangeReceipt`, `createTurnDeleteUndoApproval` |

| Prefix | Subpaths |
|---|---|
|`.`|`core` `html` `html/node` `node` `react` `session`|

## integration · `@jini-ai/agent-door`

[README](packages/agent-door/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiagent-door)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/agent-door` | Mount authenticated MCP chat and approvals over existing host or renderer sessions. | `mountAgentDoor`, `mergeApprovalSources`, `createRunObserver`, `fromAssistantHost`, `fromChatTransport` |
| `@jini-ai/agent-door` | Prepare a private, expiring display claim that spends the card on its first bound answer. | `prepareDisplayClaim`, `DisplayClaim`, `DisplayClaimResult`, `ApprovalRegistrationOptions` |

| Prefix | Subpaths |
|---|---|
|`.`|`browser` `contracts` `phone`|

## integration · `@jini-ai/connectors`

connector-catalog · [README](packages/connectors/README.md)

| Entry point | What it does | Key exports / assets | Runtime | Used by |
|---|---|---|---|---|
| `@jini-ai/connectors/ports` | Declare the host-bound connector interfaces and data types; no runtime code. | `ConnectorInstaller`, `RegistryFetch`, `ListingCache`, `Clock`, `ConnectorCatalogPort`, `ConnectorsCopy`, `ConnectorListing` | universal | none yet |
| `@jini-ai/connectors/catalog` | Read and validate bounded MCP registry pages with optional stale cache fallback, normalize entries using the shared HTTPS endpoint policy, apply trust policy, merge curated rows and accept a URL. | `createRegistryClient`, `normalizeEntry`, `filterListings`, curatedConnectors, `mergeCurated`, `listingFromUrl`, `parseConnectorInput`, `marketplaceListings` | universal | none yet |
| `@jini-ai/connectors/app-link` | List local apps by connection state and pair them with one approval and encrypted credentials, then share direct tools through MCP and transfer files. | `setupAppLink`, `AppLinkOptions` | node | none yet |
| `@jini-ai/connectors/folder` | Watch and validate local connector files and atomically save server.json definitions. | `createConnectorFolder`, `writeConnectorFile` | node | none yet |
| `@jini-ai/connectors/mcp` | Create and resume hosted MCP connections, preserve local arguments and report stored availability through `ConnectorInstaller`. | `createMcpFederationInstaller` | node | none yet |
| `@jini-ai/connectors/tools` | Agent tools for finding and connecting a connector, with a risk map and human confirmation bound to the normalized target. | `getConnectorsAgentToolCatalog`, `createConnectorToolHandlers`, `connectorsDerivedRisk`, `previewConnectorConnect` | universal | none yet |
| `@jini-ai/connectors/react` | Browser connector page and card over host-supplied ports and copy, with workspace-scoped actions, resumable sign-in, Marketplace search and file import. | `ConnectorsPage`, `ConnectorCard`, `AddConnectorDialog`, `useConnectorCatalog`, `useConnectorInstaller`, `ConnectorUiProvider` | browser | none yet |
| `@jini-ai/connectors/react/styles.css` | Style the connector page, cards and dialogs with host theme tokens. | stylesheet | browser | none yet |
| `@jini-ai/connectors/samples/*` | Sample connector definition files a host can offer. | sample files | universal | none yet |

## integration · `@jini-ai/integrations`

[README](packages/integrations/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiintegrations)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/integrations/api-connections/hosted-mcp/sql` | Persist pending device sign-ins across processes with a sealed device code. | `createSqlDeviceAuthorizationStore`, `deviceAad`, `SqlDeviceAuthorizationStoreRequired` |
| `@jini-ai/integrations/api-connections` | Vault-backed OAuth tokens with refresh leases and owner checks (vault-token-store) | `createVaultOAuthTokenStore`, `createApiConnectionService` |
| `@jini-ai/integrations/api-connections` | Opt-in grant identity, authenticated OAuth issuance evidence and fenced cutover contracts | `GrantKey`, `IssuanceV2`, `GrantVersion`, `GrantCutover`, `IssuanceSource`, `GrantFence`, `GrantRevision`, `GrantState`, `GrantRead`, `GrantWrite`, `createHostedGrantFence`, `HostedGrantWriter`, `StoredGrant`, `GrantReadDiagnostic` |
| `@jini-ai/integrations/api-connections` | Run hosted OAuth lease and grant writes in the host transaction once the host has excluded legacy writers | `createTransactionalHostedGrantWriter`, `HostedGrantSnapshot`, `HostedGrantTransactions` |
| `@jini-ai/integrations/api-connections` | Migrate one OAuth grant from authenticated issuance evidence or block it for reconnection | `migrateGrant`, `GrantMigrationDeps` |
| `@jini-ai/integrations/api-connections` | Migrate a legacy dynamically registered MCP grant when guarded OAuth metadata proves its original token endpoint | `migrateGrant`, `GrantMigrationDeps.discovery`, `LegacyDynamicIssuance` |
| `@jini-ai/integrations/api-connections` | Refresh a sealed OAuth grant with its original issuing identity and record rotation before contacting the provider | `refreshSealedOAuthGrant`, `SealedGrantRefreshDeps` |
| `@jini-ai/integrations/api-connections/hosted-mcp` | Route opted-in shared MCP credentials through the sealed grant fence | `SharedSignInOwner.fencedGrantForRefresh` |
| `@jini-ai/integrations/api-connections/hosted-mcp/sqlite-vault` | Read existing sealed MCP OAuth credentials in a host SQLite table and save them with revision checks | `createSqliteMcpOAuthVault`, `McpOAuthCredentials`, `McpOAuthVault` |
| `@jini-ai/integrations/api-connections/vault-stores` | Vault records and tokens for API connections | `createApiConnectionVaultRecordStore`, `createApiConnectionVaultTokenStore` |
| `@jini-ai/integrations/credentialed-http` | Bind credentials to permitted origins, send audited guarded requests, and verify against an endpoint that requires authentication. | `makeCredentialedRequest`, `verifyCustomCredential`, `buildAuthorizationHeader`, `resolveRequestTarget` |
| `@jini-ai/integrations/credentialed-http` | Bind credentials to permitted origins, send audited/redacted guarded requests and bounded signed uploads, and verify against an endpoint that requires authentication. | `makeCredentialedRequest`, `sendCredentialedOnce`, `verifyCustomCredential`, `buildAuthorizationHeader`, `resolveRequestTarget` |
| `@jini-ai/integrations/media-providers` | Generate images/video/audio through vendor dispatch and durable task storage. | `createMediaDispatchEngine`, `createMediaProviderRegistry`, `createSqliteMediaTaskStore` |
| `@jini-ai/integrations/media-providers/catalog` | Browser-safe provider/model capability catalog with no vendor dispatch. | `findProvider`, `findMediaModel`, `modelsForSurface` |
| `@jini-ai/integrations/react/credentials/OtherCredentialsSection` | Bind credential rows and removal dialogs | `OtherCredentialEntry`, `bindOtherCredentialEntry` |
| `@jini-ai/integrations/webhooks` | Manage subscriptions, signed deliveries, independent retries, claim leases, the cancellable delivery loop and envelope storage ports. Post a plain-text notification to supported incoming webhooks. | `createSubscription`, `enqueueDelivery`, `processDueDeliveries`, `startWebhookDeliveryWorker`, `signPayload`, `sendTextNotification` |

| Prefix | Subpaths |
|---|---|
|`.`|`saved-requests` `secrets`|
|`api-connections`|`bundled-client-namespace` `contribution` `form-delivery-connection` `hosted-mcp` `hosted-mcp/sqlite-vault` `shared-api` `shared-oauth-disconnect` `shared-owner`|
|`credentialed-http`|`sets` `tools`|
|`custom-credentials`|`agent-tools` `card-token` `credential-ports` `credential-recovery` `credentialed-request` `custom-credential-create-ui` `custom-credential-set-token-ui` `delete-request-confirmation-ui` `provider-settings-card`|
|`custom-credentials`|`write-files-validation`|
|`media-providers`|`catalog-projection` `node`|
|`react/admin-credentials`|`AdminByokKeyPanel` `byok-footer-status`|
|`react/credentials`|`OtherCredentialsSection.hooks` `access-token-forms` `credential-copy` `other-credential-stores`|
|`react/site-key`|`SiteKeyRecoveryCard` `SiteKeyTab` `hooks/use-site-key-recovery.hooks` `hooks/use-site-key.hooks`|
|`react/webhooks`|`IntegrationDeliveries` `Integrations` `hooks/use-integration-deliveries.hooks` `hooks/use-integrations.hooks` `rules`|
|`vendor-credentials`|`abort-guarded-repo` `project-scope` `vault-adapter`|
|`web-screenshot`|`capture-files` `capture-retention` `capture-root-file-lock` `desktop-page-capture` `own-site-opener` `screenshot-image` `web-screenshot`|
|`webhooks`|`sql` `tools`|
|`webhooks/site`|`delivery` `http.memory` `repo.memory` `seal-aad-invariant` `seal-aad-invariant.node` `signing` `signing.keyring` `subscriptions`|

## integration · `@jini-ai/mcp`

[README](packages/mcp/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aimcp)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/mcp` | Serve MCP tools and resources, discover browsers and delegate runs. | `createMcpToolServer`, `RUN_TOOLS`, `bindBrowserBridgeTools`, `readMcpConfig`, `planAgentInstall` |
| `@jini-ai/mcp` and `@jini-ai/daemon/host` | Route commands through authenticated native run dispatch and scope saved results to tenant, principal, and run. | `createCommandSurface`, `CommandSurfaceHost.commandInvocation`, `MountRunCommandSurface`, `RunCommandSurfaceBinding` |
| `@jini-ai/mcp` | Discover, describe, and invoke registered commands across callers, with unavailable status included in discovery. | `createCommandSurface` |
| `@jini-ai/devops/dns` | Replace a domain's nameservers through a registrar adapter, or give the manual steps. | `planNameserverChange`, `applyNameserverChange`, `DnsRegistrar` |
| `@jini-ai/chat/store/runtime` | Import a host's finished runs into the durable run store without launching them. | `createDurableRunImport` |
| `@jini-ai/mcp/federated-tool-id` | Recognize a federated tool id in browser code without loading Node modules. | `FEDERATED_TOOL_ID_PREFIX` |
| `@jini-ai/mcp` | Let a command-surface chat pause for a background job instead of sleeping in a shell. | `waitTool`, `CommandSurfaceHost.includeWaitTool` |
| `@jini-ai/mcp/federation` | Bound federated catalog listing and HTTP response reads, and cancel in-flight listing requests at the deadline. | `createFetchMcpHttpExchange`, `McpSessionPort.listTools` |
| `@jini-ai/mcp/federation` | Lease a federated MCP session while in use and close it after idleness. | `createIdleMcpSession`, `IdleMcpSession` |
| `@jini-ai/mcp` | Serve MCP tools and resources, discover browsers and delegate runs. Saved stdio servers support argv, sealed env, an optional working directory, and a host-enabled tool-list probe. Saved tool grants have no count limit. Delegated publication defaults to 64 tools and 256 KiB of schemas, is configurable via `delegatedTools`, and warns on startup omissions. | `createMcpToolServer`, `RUN_TOOLS`, `bindBrowserBridgeTools`, `readMcpConfig`, `planAgentInstall` |
| `@jini-ai/mcp` | Bound JSON POST bodies at the Node listener and format typed malformed or oversized refusals. | `createNodeMcpHttpHandler`, `NodeMcpHttpHandlerOptions` |
| `@jini-ai/mcp` | Page catalog results within the caller’s scope, including results beyond the in-memory page store. The read_tool_result MCP tool uses Unicode-safe UTF-16 cursors and returns coded cursor errors. | `createMcpToolServer`, `createCommandSurface` |

| Prefix | Subpaths |
|---|---|
|`.`|`bin` `federation` `testing` `tools/ask-choice` `zod`|
|`external`|`agent-tools` `built-in-connections` `external-mcp-host-copy` `operations-tools` `save-form` `tool-registrations`|
|`federation`|`approvals` `external-mcp-admissions` `external-mcp-probe` `hosted` `hosted/external-mcp-repo` `stdio` `testing`|
|`react/external-mcp`|`ExternalMcpAdmissionsBanner` `ExternalMcpSettingsPanel` `ExternalMcpSettingsPanel.hooks` `hooks/external-mcp-source-actions` `hooks/use-external-mcp-admissions.hooks` `hooks/use-external-mcp.hooks`|

## integration · `@jini-ai/oauth`

[README](packages/oauth/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aioauth)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/oauth` | OAuth discovery/registration, code+PKCE/device grants, refresh and token/cache orchestration, with opt-in refusal of private targets for the URL and the resolved address. | `createOAuthUrlGuard`, `createOAuthPublicAddressPolicy`, `createPkcePair`, `beginAuthorizationCode`, `refreshAccessToken`, `discoverAuthorizationServer` |
| `@jini-ai/oauth/discovery-policy` | Validate the issuer and guarded OAuth endpoints, with optional same-origin or same-site enforcement and exact extra https origins per trusted issuer. | `createIssuerBoundDiscoveryPolicy` |

| Prefix | Subpaths |
|---|---|
|`.`|`callback-page` `discovery-policy` `dns-pinned-transport` `testing`|

## tooling · `@jini-ai/agent-plugins`

[README](packages/agent-plugins/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiagent-plugins)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/agent-plugins` | Validate portable Agent Plugins manifests and expose standard path/schema constants. | `isMcpManifest`, `isPluginManifest`, `validatePluginManifest` |
| `@jini-ai/agent-plugins/ffmpeg-transcode/adapter` | Run the local FFmpeg adapter | `createFfmpegMediaTranscoder` |
| `@jini-ai/agent-plugins/spreadsheets/analysis` | Inspect worksheets and analyze granted spreadsheet attachments with the default Arquero recipe adapter. | `SheetAnalysis`, `createSpreadsheetEngine`, `createArqueroAnalysis` | node | Jini: Spreadsheets agent plugin |
| `@jini-ai/agent-plugins/spreadsheets/sqlite` | Optional read-only SQLite SQL adapter for a selected worksheet with MCP result paging. | `createSqliteAnalysis` | node | Jini: Spreadsheets agent plugin |
| `@jini-ai/agent-plugins/spreadsheets/duckdb` | Opt-in read-only DuckDB SQL adapter over one in-memory worksheet. | `createDuckDbAnalysis` | node | Jini: Spreadsheets agent plugin |
| `@jini-ai/agent-plugins/lifecycle` | Install, activate and remove plugins. Register contributed providers. | `createAgentPluginLifecycle`, `createAgentPluginActivations`, `createAgentPluginLayout`, `defineProviderContribution`, `contributeProviders` |
| `@jini-ai/agent-plugins/lifecycle/yauzl` | Read ZIP archives over a host-supplied yauzl module. Opt into original-name admission and bounded manifest reads. | `createYauzlAgentPluginArchiveReader`, `ArchiveBudget`, `ValidatedPluginArchive`, `AgentPluginArchiveAdmissionError` |
| `@jini-ai/agent-plugins/site/install-upload` | Preview and publish uploaded agent plugins with optional strict archive admission. | `installUploadedAgentPlugin`, `previewUploadedAgentPlugin` |
| `@jini-ai/agent-plugins/lifecycle` | Install, activate and remove plugins. Register contributed providers. Serve local plugin tools over stdio. | `createAgentPluginLifecycle`, `createAgentPluginActivations`, `createAgentPluginLayout`, `defineProviderContribution`, `contributeProviders`, `servePluginStdio`, `PluginStdioServerError` |
| `@jini-ai/agent-plugins/lifecycle/yauzl` | ZIP archive reader over a host-supplied optional yauzl module. | `createYauzlAgentPluginArchiveReader` |
| `@jini-ai/agent-plugins/manifest` | Strict plugin/MCP manifest parsing and namespace metadata readers. | `parseAgentPluginManifest`, `parseAgentPluginMcpConfig`, `readAgentPluginExtension` |
| `@jini-ai/agent-plugins/persistent-state` | Lock plugin data and migrate layouts. State survives uninstall by default. | `pluginStatePaths`, `createPluginMemory`, `migratePluginLayout` |
| `@jini-ai/agent-plugins/agent-memory` | Removable host-bound memory plugin with typed records, recall, tool lessons, profiles, chat summaries and pruning. | Plugin manifest |
| `@jini-ai/agent-plugins/agent-memory/*` | Host binding, borrowed SQLite store, admin view, importer and guidance assets. | Shipped plugin files |
| `@jini-ai/agent-plugins/office` | Office plugin manifest with piece routes and workspace tool groups. | Plugin manifest |
| `@jini-ai/agent-plugins/office/*` | Office fragment, localized client and workspace catalog tool declarations. | `ui/office.mjs`, `jini-agent-tools.json` |
| `@jini-ai/agent-plugins/office/docs` | Mount the Docs catalog and editor with host storage, live editor and delivery ports. | `default`, `createDocsPage` |
| `@jini-ai/agent-plugins/office/export` | Export route and workspace publication tool. | `default`, `createExportPage` |
| `@jini-ai/agent-plugins/office/notes` | Notes list and editor routes. | `default`, `createNotesPage` |
| `@jini-ai/agent-plugins/office/export` | Export route. | `default` |
| `@jini-ai/agent-plugins/office/notes` | Notes list and editor routes. | `default` |
| `@jini-ai/agent-plugins/office/pdf` | PDF list, viewer and signing routes. | `default`, `loadPdfPage` |
| `@jini-ai/agent-plugins/office/pdf` | PDF list, viewer and signing routes. | `default` |
| `@jini-ai/agent-plugins/office/slides` | Lazy Slides editor, presenter, and audience pages in the Office shell. | `default`, `loadSlidesPage` |
| `@jini-ai/agent-plugins/office/spreadsheets` | Spreadsheet list and editor routes. | `default` |
| `@jini-ai/agent-plugins/office/slides` | Slides list, editor, presenter and audience routes. | `default` |
| `@jini-ai/agent-plugins/office/spreadsheets` | Spreadsheet list and editor routes with injected grid, chart and delivery ports. | `default`, `createSpreadsheetPageAdapter`, `mountOfficeSpreadsheets` |
| `@jini-ai/agent-plugins/office/stickies` | Stickies board and window routes. | `default`, `createStickiesPage` |
| `@jini-ai/agent-plugins/office/styles.css` | Opt-in token-based Office shell stylesheet. | CSS |
| `@jini-ai/agent-plugins/ui-ux-design/*` | Plugin manifests and skill files. | `plugin.json`, `mcp.json`, `skills/*/SKILL.md` |
| `@jini-ai/agent-plugins/apply-to-jobs/*` | Bundled tool contributions and optional MCP embedding. | `jini-agent-tools.json`, `rpc.mjs` |
| `@jini-ai/agent-plugins/observability/*` | Files of the skill that finds out why an app is slow, failing or crashing. | asset |
| `@jini-ai/agent-plugins/notion/*` | Bundled tool contributions and optional MCP embedding. | `jini-agent-tools.json`, `rpc.mjs` |
| `@jini-ai/agent-plugins/security-guidance/*` | Bundled tool contributions and optional MCP embedding. | `jini-agent-tools.json`, `rpc.mjs` |
| `@jini-ai/agent-plugins/web-search/*` | Bundled tool contributions and optional MCP embedding. | `jini-agent-tools.json`, `rpc.mjs` |
| `@jini-ai/agent-plugins/weather/*` | Bundled tool contributions and optional MCP embedding. | `jini-agent-tools.json`, `rpc.mjs` |
| `@jini-ai/agent-plugins/home-assistant/*` | Connect to saved automation endpoints through host credentials, WebSocket and approval ports. | `connection.mjs`, `rpc.mjs` |
| `@jini-ai/agent-plugins/meetings/*` | Capture private microphone recordings and approve transcript sharing with a conversation. | `recorder.mjs`, `rpc.mjs` |
| `@jini-ai/agent-plugins/computer-use/*` | Inspect a host-authorized desktop window and approve native input. | `desktop.mjs`, `rpc.mjs` |

### Agent plugin IDs

Entry points load manifests. Append a file path for bundled content. “Soon” follows the manifest.

| Plugin ID | What it does | Entry point |
|---|---|---|
| `jini/ai-engineering` | Retrieval, model controls and evals | `@jini-ai/agent-plugins/ai-engineering` |
| `jini/ainsep-browser` | Inspect and operate shared Chrome or Firefox tabs through AINSEP | `@jini-ai/agent-plugins/ainsep-browser` |
| `jini/office` | Mount Office pages and connect workspace document and spreadsheet catalogs | `@jini-ai/agent-plugins/office` |
| `jini/calendar` | Store workspace events, expand recurrences, and restore SQLite tombstones by revision | `@jini-ai/agent-plugins/calendar` |
| `jini/email` | Read authenticated IMAP messages and send approved threaded replies through SMTP | `@jini-ai/agent-plugins/email` |
| `jini/slack` | Receive direct and allowed channel messages over Socket Mode and send approved threaded replies | `@jini-ai/agent-plugins/slack` |
| `jini/whatsapp` | Receive signed message and receipt webhooks, read voice notes, and send approved text or attachments | `@jini-ai/agent-plugins/whatsapp` |
| `jini/discord` | Read direct and allowed server-channel messages over a persistent gateway and send approved replies | `@jini-ai/agent-plugins/discord` |
| `jini/telegram` | Poll private bot messages, read voice notes, and send approved protected text or attachments | `@jini-ai/agent-plugins/telegram` |
| `jini/gmail` | Search and read mail threads, list unread messages, and prepare, revise or send approved drafts | `@jini-ai/agent-plugins/gmail` |
| Calendar month grid | Navigate with labeled controls, inspect full event titles, and theme adjacent-month dates with `--jini-calendar-outside-bg` | `@jini-ai/agent-plugins/calendar/ui/calendar.css` |
| Calendar week start | Mount week and month views with a locale default or a Sunday-through-Saturday override | `@jini-ai/agent-plugins/calendar/ui/calendar.mjs` |
| Calendar host events | Show the host's own read-only events (scheduled publications, say) and get the id back when one is opened, via `hostEvents` and `openHostEvent` | `@jini-ai/agent-plugins/calendar/ui/calendar.mjs` |
| Remote calendar | List remote events, find common free time, and draft, create or update events with host approval | `@jini-ai/agent-plugins/calendar/mcp.json` |
| `jini/signal` | Read private messages and send approved replies through a linked bridge | `@jini-ai/agent-plugins/signal` |
| `jini/calendly` | Embed Calendly booking | `@jini-ai/agent-plugins/calendly` |
| `jini/charts-echarts-agent` | Draw multi-series charts in chat with ECharts | `@jini-ai/agent-plugins/charts-echarts` |
| `jini/charts-recharts-agent` | Draw bar, line and pie charts in chat with Recharts | `@jini-ai/agent-plugins/charts-recharts` |
| `jini/cloudflare` | Publish to Workers or Pages and review DNS changes | `@jini-ai/agent-plugins/cloudflare` |
| `jini/commerce` | Manage products and take one-time payments | `@jini-ai/agent-plugins/commerce` |
| `jini/composio` | Connect external apps via Composio (soon) | `@jini-ai/agent-plugins/composio` |
| `jini/database` | Plan SQL schemas and migrations | `@jini-ai/agent-plugins/database` |
| `jini/design-taste` | Apply a requested visual style | `@jini-ai/agent-plugins/design-taste` |
| `jini/expo-rn` | Build and test Expo apps | `@jini-ai/agent-plugins/expo-rn` |
| `jini/ffmpeg-transcode` | Convert video to MP4 with host-installed FFmpeg | `@jini-ai/agent-plugins/ffmpeg-transcode` |
| `jini/fly` | Deploy the server to Fly.io | `@jini-ai/agent-plugins/fly` |
| `jini/formspree-agent` | Submit forms directly to Formspree | `@jini-ai/agent-plugins/formspree` |
| `jini/github` | Save files, run builds and back up sites | `@jini-ai/agent-plugins/github` |
| `jini/github-pages` | Preview and publish to GitHub Pages | `@jini-ai/agent-plugins/github-pages` |
| `jini/google-forms-agent` | Collect responses through a public Google Form | `@jini-ai/agent-plugins/google-forms` |
| `jini/google-login` | Google sign-in for members or Supabase Auth (soon) | `@jini-ai/agent-plugins/google-login` |
| `jini/google-workspace` | Google Sheets only (soon). Chat tools and form row delivery for selected or app-created spreadsheets | `@jini-ai/agent-plugins/google-workspace` |
| `jini/higgsfield-media` | Generate images and save them in Media | `@jini-ai/agent-plugins/higgsfield-media` |
| Higgsfield OAuth proxy | Discover and call hosted MCP tools over stdio with a host-supplied bearer credential | `@jini-ai/agent-plugins/higgsfield-media/mcp.json` (`local-proxy`) |
| `jini/jev` | Build sorting and scoring features using Jev | `@jini-ai/agent-plugins/jev` |
| `jini/kuinetic` | Apply kUInetic animation effects | `@jini-ai/agent-plugins/kuinetic` |
| `jini/langfuse` | Connect the Langfuse tracing provider | `@jini-ai/agent-plugins/langfuse` |
| `jini/meilisearch` | Index public content for search (soon) | `@jini-ai/agent-plugins/meilisearch` |
| `jini/meta-description` | Draft factual meta descriptions | `@jini-ai/agent-plugins/meta-description/*` |
| `jini/search-visibility` | Site knowledge and search visibility tools | `@jini-ai/agent-plugins/search-visibility`, `@jini-ai/agent-plugins/search-visibility/*` |
| `jini/netlify` | Preview and publish to Netlify (soon) | `@jini-ai/agent-plugins/netlify` |
| `jini/observability` | Find out why an app is slow, failing or crashing from what it recorded | `@jini-ai/agent-plugins/observability` |
| `jini/opentelemetry` | Export traces to an OpenTelemetry backend | `@jini-ai/agent-plugins/opentelemetry` |
| `jini/operations` | Deploy, monitor and recover services | `@jini-ai/agent-plugins/operations` |
| `jini/posthog` | Send product analytics to PostHog | `@jini-ai/agent-plugins/posthog` |
| `jini/railway` | Stage variables and deploy a Railway service (soon) | `@jini-ai/agent-plugins/railway` |
| `jini/react` | Build, theme and review React apps | `@jini-ai/agent-plugins/react` |
| `jini/render` | Deploy and inspect a Render service (soon) | `@jini-ai/agent-plugins/render` |
| `jini/resend` | Send mail and manage domains, broadcasts and contacts | `@jini-ai/agent-plugins/resend` |
| `jini/s3-compatible` | Publish a site to object storage (soon) | `@jini-ai/agent-plugins/s3-compatible` |
| `jini/sentry` | Report site errors | `@jini-ai/agent-plugins/sentry` |
| `jini/shadcn-ui` | Build React interfaces with shadcn/ui and Tailwind | `@jini-ai/agent-plugins/shadcn-ui` |
| `jini/shopify` | Display products with Shopify checkout (soon) | `@jini-ai/agent-plugins/shopify` |
| `jini/meta-description` | Draft factual page meta descriptions | `@jini-ai/agent-plugins/meta-description` |
| `jini/site-compliance` | Flag privacy, cookie and accessibility risks (soon) | `@jini-ai/agent-plugins/site-compliance` |
| `jini/site-import` | Stage a website as drafts for preview | `@jini-ai/agent-plugins/site-import` |
| `jini/slide-design` | Plan and design slide decks | `@jini-ai/agent-plugins/slide-design` |
| `jini/software-engineering` | Guide software development and verification | `@jini-ai/agent-plugins/software-engineering` |
| `jini/spreadsheets` | Analyze granted CSV, TSV, XLS, XLSX and JSON attachments up to 100 MiB, page queries, export results, and serve a workspace spreadsheet page | `@jini-ai/agent-plugins/spreadsheets` |
| `jini/stripe` | Connect the Stripe payments provider | `@jini-ai/agent-plugins/stripe` |
| `jini/supabase` | Set up storage for sign-ups and form entries (soon) | `@jini-ai/agent-plugins/supabase` |
| `jini/ui-ux-design` | Design accessible interfaces | `@jini-ai/agent-plugins/ui-ux-design` |
| `jini/vercel` | Preview and publish to Vercel | `@jini-ai/agent-plugins/vercel` |
| `jini/notion` | Search connected pages and create a child page after approval. | `@jini-ai/agent-plugins/notion` |
| `jini/security-guidance` | Scan supplied text for common security risks and provide remediation guidance. | `@jini-ai/agent-plugins/security-guidance` |
| `jini/web-search` | Search the public web and return canonical source links with observation and expiry metadata. | `@jini-ai/agent-plugins/web-search` |
| `jini/apply-to-jobs` | Read public job feeds and parse application trackers for review. | `@jini-ai/agent-plugins/apply-to-jobs` |
| `jini/home-assistant` | List home automation rooms, devices, and states, and approve exact device controls. | `@jini-ai/agent-plugins/home-assistant` |
| `jini/meetings` | Record private microphone audio and approve transcript access for meeting notes. | `@jini-ai/agent-plugins/meetings` |
| `jini/computer-use` | Inspect and operate one authorized desktop window with explicit approval for input. | `@jini-ai/agent-plugins/computer-use` |
| `jini/weather` | Get a US city forecast with daily highs, lows, and precipitation | `@jini-ai/agent-plugins/weather` |
| `jini/wordpress` | Connect a domain or plan a WordPress.com redirect (soon) | `@jini-ai/agent-plugins/wordpress` |

| Prefix | Subpaths |
|---|---|
|`.`|`admin-surfaces` `ai-engineering/*` `ainsep-browser/*` `calendar/*` `calendly/*` `charts-echarts/*` `charts-recharts/*` `cloudflare/*` `commerce/*` `composio/*` `connect` `core/export-props` `core/folder-zip-error`|
|`.`|`core/provider-plugin-link` `database/*` `design-taste/*` `expo-rn/*` `ffmpeg-transcode/*` `fly/*` `folder-zip` `folder-zip/node` `formspree/*` `github-pages/*` `github/*` `google-forms/*` `google-login/*` `google-workspace/*`|
|`.`|`higgsfield-media/*` `html-fragment` `jev/*` `kuinetic/*` `langfuse/*` `meilisearch/*` `netlify/*` `opentelemetry/*` `operations/*` `plugin-ui` `posthog/*` `railway/*` `render/*` `resend/*` `s3-compatible/*` `sentry/*` `shadcn-ui/*`|
|`.`|`shopify/*` `site-compliance/*` `site-import/*` `slide-design/*` `software-engineering/*` `stripe/*` `supabase/*` `vercel/*` `wordpress/*`|
|`.`|`discord/*` `email/*` `gmail/*` `signal/*` `slack/*` `telegram/*` `whatsapp/*`|
|`.`|`shopify/*` `site-compliance/*` `site-import/*` `slide-design/*` `software-engineering/*` `spreadsheets/*` `stripe/*` `supabase/*` `vercel/*` `wordpress/*`|
|`.`|`shopify/*` `site-compliance/*` `site-import/*` `slide-design/*` `software-engineering/*` `stripe/*` `supabase/*` `vercel/*` `wordpress/*` `diagrams` `diagrams/*`|
|`admin-surfaces`|`client` `connections` `node`|
|`connect`|`executable` `host-deps` `installed-plugin` `new-site-agent-plugin-tokens` `plugin-host`|
|`lifecycle`|`host-tools` `mail` `tools`|
|`react`|`*` `AgentPluginDetailsModal` `agent-plugin-install-port` `installed-skills-composer-source` `use-agent-plugins.hooks`|
|`site`|`activation-effects` `analytics-provider-registry` `auth-schemes` `automatic-agent-plugins` `bundled-contribution-sources` `bundled-id-upgrade` `customize-tool` `deploy-split-activation` `exports/diagnostics`|
|`site`|`exports/runtime` `exports/source` `host-plugin-guidance` `host-signals` `install-tool` `install-upload` `memory` `memory-i18n` `plugin-memory` `provider-plugin-link` `retired-plugin-tool-aliases` `service-ports` `set-enabled`|
|`site`|`soon-lock` `supersession` `tool-catalog` `uninstall-tool` `update-effects`|
|`site/admin-surfaces`|`capabilities` `delivery-bindings` `forms` `handlers` `public-config`|

## tooling · `@jini-ai/provider-plugins`

[README](packages/provider-plugins/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiprovider-plugins)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/provider-plugins/package.json` | Package metadata | JSON asset |
| `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | Page through a conversation timeline or memory evidence by incident, run, or trace ID, including resumed segments. | `readTraceTimeline`, `readTraceMemory` |
| `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | Report p50/p90/p95/p99 timings per request, query, tool call, turn or run, and open the slowest ones into their child spans. | `readTraceTimings`, `readSlowestTraces`, `readTraceTimingExamples`, `createTraceTimingsReader` |
| `@jini-ai/core/contracts/observability` | Store work that was timed somewhere else (a browser page, another process) with its own start and duration. | `recordFinishedOperation`, `ObservabilityPort.recordFinished` |
| `@jini-ai/core/contracts/trace-message` | Carry the active trace context across worker and child messages. | `captureTraceContext`, `runTracedMessage` |
| `@jini-ai/core/contracts/observability-module` | Types for one reusable observability module: signals, store, reader, exporter, routes and page slots. `@jini-ai/observability` and the SQLite trace provider implement them; a shape may still change. | `ObservabilitySignalSink`, `ObservabilityStore`, `ObservabilityReader`, `ObservabilityExporter`, `ObservabilityRouteHost`, `ObservabilityPageOptions` |
| `@jini-ai/provider-plugins/observability-sqlite-trace/load` | Open AI tracing and operational telemetry together in a SQLite file from a packaged provider. | `openSqliteTrace` |
| `@jini-ai/provider-plugins/observability-sqlite-trace/default` | Open the optional SQLite driver and share a retained trace store across operational and AI traces. | `openDefaultLocalTrace` |
| `@jini-ai/provider-plugins/observability-sqlite-trace/load` | Report SQLite trace writer failures as safe diagnostic events, and host incident and shutdown spans through the failureObservability option. | `openSqliteTrace`, `SqliteTraceFailureKind`, `SqliteTraceDiagnostic` |
| `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | Read a run's memory evidence, including explicitly attributed event-log cuts. | `readTraceMemory` |
| `@jini-ai/provider-plugins/observability-sqlite-trace/reader` | Read a stored incident cause from an archived trace database through a read-only connection. | `readTraceTimeline` |
| `@jini-ai/provider-plugins/observability-sqlite-trace` | Retain local trace data by age and live SQLite bytes, including cancelled runs with abandoned tools, and report bounded writer drops. | `sqlite_trace` provider settings `maxAgeMs`, `maxBytes` and factory result `droppedWrites` |
| `@jini-ai/provider-plugins/observability-sqlite-trace` | Sample process memory during AI runs and at run or turn boundaries. | `ai_trace/sqlite_trace` factory option `resourceSampling` |
| `@jini-ai/provider-plugins/charts-recharts/runtime` | Supply a built-in Recharts source from a reviewed release with staged package resolution and table fallback when unavailable. | `createRechartsRuntimeSource`, `RECHARTS_DEFAULT_PROVIDER` |

| Prefix | Subpaths |
|---|---|
|`.`|`ai-trace-langfuse` `ai-trace-langfuse/*` `analytics-posthog` `analytics-posthog/*` `catalog` `charts-echarts/*` `charts-recharts/*` `formspree` `formspree/*` `google-forms` `google-forms/*` `model-proxy-*`|
|`.`|`observability-opentelemetry` `observability-sentry` `observability-sentry/*` `observability-sqlite-trace` `observability-sqlite-trace/*` `payments-stripe` `payments-stripe/*` `plugins/*` `xai` `diagram-dagre/*`|
|`observability-opentelemetry`|`*` `exporter` `port`|
|`xai`|`*` `media` `oauth-port` `preset` `routes`|

## tooling · `@jini-ai/diagnostics`

Deprecated: every entry forwards to [`@jini-ai/observability`](CAPABILITIES-INDEX.md#jini-aiobservability). New code imports that package.

[README](packages/diagnostics/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aidiagnostics)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/diagnostics` | Deprecated path of `@jini-ai/observability/support-bundle`, kept for installed hosts. | `redactText`, `maskLocalPaths` |

| Prefix | Subpaths |
|---|---|
|`.`|`browser-diagnostics` `console-tee` `domain-dns` `local-text` `log-file` `observability` `web-evidence`|
|`observability`|`node` `tool-registrations`|
|`redaction`|`repo-secret-scan` `repo-secret-scan.node` `secrets-only`|
|`server-logs`|`agent-tools` `read-server-logs` `tool-registrations`|
|`tool-audit`|`repo` `repo.memory` `tool-gaps.repo` `tool-registrations`|
|`web-evidence`|`agent-tools` `capture-budget` `capture-clock` `live-url` `page-body` `playwright` `playwright-page-capture` `published-page` `site-path-policy` `testing` `web-screenshot/agent-tools` `web-screenshot/tool-registrations`|

## tooling · `@jini-ai/observability`

[README](packages/observability/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiobservability)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/observability/support-bundle` | Redact paths and text, select process descendants from a snapshot, summarize process memory in bytes and rounded MB, detect growth, and attribute event-loop stalls with a host clock. | `redactText`, `maskLocalPaths`, `selectProcessTree`, `aggregateProcessMemory`, `createMemoryGrowthDetector`, `createStallWatchdog` |
| `@jini-ai/observability/redaction/secrets-only` | Apply secret policy or mask bounded page messages in a host and nonce-approved page script. | `redactSecretShapes`, `redactPageMessage`, `pageMessageRedactorSource` |
| `@jini-ai/observability/support-bundle`, `@jini-ai/observability` | Summarize thrown values with core redaction, bounded messages, and stable codes, or redact an error for an existing tracker, keeping a failed program's stderr tail, exit code and signal. | `safeErrorSummary`, `redactedError` |
| `@jini-ai/observability` | Relay renderer faults to a host-admitted versioned ingress and return receipts for accepted incidents. | `createRendererFaultRelay`, `acceptRendererFault`, `handleRendererFaultV1`, `RendererFault`, `IngressReceipt`, `InvalidRendererFaultError`, `RendererFaultIngressPorts` |
| `@jini-ai/observability` | Batch redacted browser telemetry for a same-origin host. | `createBrowserObservabilityPort` |
| `@jini-ai/observability` | Correlate renderer faults to an operation within the admitted owner and window, then acknowledge the stored incident. | `createRendererFaultRelay`, `handleRendererFaultV1`, `RendererOperationContext`, `RendererFaultScope`, `RendererFaultHandlerPorts` |
| `@jini-ai/observability/log-file` | Flush rotating incident records before acknowledging writes and report storage failures to the caller. | `createDurableIncidentFileSink`, `DurableIncidentFileSink`, `IncidentLogMetadata`, `IncidentWriteError` |
| `@jini-ai/observability/redaction/secrets-only` | Apply the strict secret redaction policy inside a page with JSON-safe rule data. | `pageSecretRedactionRules`, `redactPageSecretText` |
| `@jini-ai/observability/server` | Add observability to an app in one call: open its trace store with no message content by default, sample memory and processor use and notice event-loop freezes. Search for tracing, monitoring, error tracking or performance page. | `createObservabilityServer`, `ObservabilityServer`, `ObservabilityServerOptions`, `InvalidObservabilityExportTarget` |
| `@jini-ai/observability/routes` | Serve what the trace store reads over HTTP from any server, with an optional clear route and a bounded route for browser measurements. | `mountObservabilityRoutes`, `ObservabilityRoutesOptions` |
| `@jini-ai/observability/browser` | Record what a page measures about itself: load, views, long tasks, paint, interaction delay, layout shift and window errors. Browser only. | `recordPage`, `createPageTimings`, `createPagePaintRecorder`, `recordWindowErrors` |
| `@jini-ai/observability/client` | Read those routes from a page. A failed request keeps the server's text, code and error id. | `createObservabilityClient`, `ObservabilityRequestError` |
| `@jini-ai/observability/react` | Show the observability page in React (slow pages and queries, AI models and tokens, jobs, errors); style it with `@jini-ai/observability/react/styles.css`. | `ObservabilityPage`, `ObservabilityPageProps`, `DEFAULT_RANGES`, `ExportSettingsCard`, `ExportSettingsCardProps`, `ExportSettingsControl` |

| Prefix | Subpaths |
|---|---|
|`.`|`browser-diagnostics` `client` `console-tee` `domain-dns` `local-text` `log-file` `node` `react` `react/styles.css` `routes` `server` `support-bundle` `tool-registrations` `web-evidence`|
|`redaction`|`repo-secret-scan` `repo-secret-scan.node` `secrets-only`|
|`server-logs`|`agent-tools` `read-server-logs` `tool-registrations`|
|`tool-audit`|`repo` `repo.memory` `tool-gaps.repo` `tool-registrations`|
|`web-evidence`|`agent-tools` `capture-budget` `capture-clock` `live-url` `page-body` `playwright` `playwright-page-capture` `published-page` `site-path-policy` `testing` `web-screenshot/agent-tools` `web-screenshot/tool-registrations`|

## tooling · `@jini-ai/plugins`

[README](packages/plugins/README.md) · [Exports](CAPABILITIES-INDEX.md#jini-aiplugins)

| Entry point | What it does | Key exports |
|---|---|---|
| `@jini-ai/plugins/glue` | Validate and route host attachments with the server’s `attachGlue` lifecycle. | `validateGlueManifest`, `resolveCallSiteDispatch`, `buildGlueCapabilityGate` |
| `@jini-ai/plugins/host/node/archive-reader` | Bind bounded in-memory ZIP policy and special-entry refusals to an injected streaming reader. | `createPluginArchiveReader`, `PluginArchiveReadPort`, `CreatePluginArchiveReaderRequired` |
| `@jini-ai/plugins/host/node/archive-reader` | List ZIP metadata and stream selected entries from a path or open handle under caller limits. | `openLazyZip`, `ZipLimitError` |

| Prefix | Subpaths |
|---|---|
|`.`|`host` `react/PluginProviderSettingsDialog` `react/plugin-install-port` `site/lipay/manifest` `site/store/manifest`|
|`host`|`hook-refusals` `node` `sql` `tools` `worker`|
|`runtime`|`agent-tools` `built-ins/word-count/count-words` `built-ins/word-count/plugin` `capability-card` `enable-confirmation-ui` `install-consent` `install-source` `install-tool-catalog` `lower-tool-access` `plugin-export`|
|`runtime`|`plugin-host-copy` `plugin-tool-ids` `plugin-tool-messages` `sdk-resolver` `service-ports` `source-tool-catalog` `uninstall-confirmation-ui` `widget-partials`|

## Optional host bindings

- **Command history** — `@jini-ai/vibecoding/core` supplies bounded checkpoints, preview, undo and redo. Persist the history by scope and reauthorize/compare history and resource revisions in the same host transaction that applies replay. No operation in a checkpoint is replayed if any step is irreversible, unverified or stale.
- **Media folders** — `@jini-ai/cms/media` supplies paged folder reads and tools over a host repository. The repository owns scope and permissions, and folder moves must validate the tree and write in one transaction. The Admin library enables its folder bar only with the optional binding.
- **Saved visualizations** — `@jini-ai/agentic/core` stores and renders chart and table snapshots via an injected `ChartStore`. Existing stores can opt into metadata edits and undo. `createMappedChartStore` adapts existing native records through `ChartRecordMapping` and `ChartRecordStore`. The host projects the original IDs and specs and applies field patches in place, preserving its pinned-view and card links. The store provides scoped transactions and prior native records for undo, with a fresh revision on each write. Register `createSavedChartToolRegistrations` with a host policy to expose supported actions through `chart.change`. Folder IDs are opaque host references.
- **Download saves** — `@jini-ai/cms/media` can save a guarded URL or an existing browser capture/blob after approval. Use the optional sink `contentScan` for additional checks. JSON and archives must be named in the destination MIME allowlist. Folder sinks must anchor paths to the approved directory, refuse symlink traversal, and publish atomically without clobbering an existing file.

### Scoped settings, records and integration behavior

| Capability | Entry point | Use |
|---|---|---|
| Read a complete empty HTTP 204 as JSON null | `@jini-ai/integrations/credentialed-http` | `makeCredentialedRequest` in JSON mode |
| Sort JSON keys in RFC 8785 order or reproduce legacy bytes | `@jini-ai/core/records` | `canonicalJson` with the optional key-order setting |
| Track each erasure participant’s status, removal count and retained evidence | `@jini-ai/infra/subject-erasure` | `createSubjectErasure` with a progress-capable repository |
| Store durable settings per owner, workspace and key in SQLite | `@jini-ai/core/settings/sqlite` | `createSqliteOwnerSettings` |
| Switch browser backends atomically while preserving the stop-all latch | `@jini-ai/core/settings/browser-settings` | `createBrowserSettings` with fail-closed reads |
| Read the installed core package version | `@jini-ai/core/package.json` | Package metadata JSON asset |
| Use a shared fallback for empty list slugs and suffix collisions | `@jini-ai/core/agent-handles` | `buildAgentListHandles` with the empty-slug fallback option |
| Mask caller-supplied secrets in diagnostic text | `@jini-ai/core/redaction` | Pass `{ exactSecrets, environmentValues }` to `redactDiagnosticDetail`. |
| Observe closure of an opaque desktop IPC sidecar | `@jini-ai/sidecar/supervisor/node` | Pass the IPC handle to `createChildExitSignal({ child: handle })`. |
| Classify subscription probe evidence with a separate cap per output stream | `@jini-ai/agent-runtime/inventory` | Use `classifyCliAuth` with `probeMode: "subscription"`. |
| Resolve executables using PATH alone with fixed Windows suffixes | `@jini-ai/agent-runtime` | Use `resolveOnPath` with `pathOnly: true` for Windows `.exe`, `.cmd`, `.bat` order independent of PATHEXT. |
| Observe discovery subprocesses and decorate probe results | `@jini-ai/agent-runtime` | Use `NativeDiscoveryPolicy.observeProcess` and the `WrapProbeAgent` wrapper type with detectAgentsStream. |
| Preview paths and undo availability during native turn capture | `@jini-ai/vibecoding` | Call `createNativeTurnCapture(...).preview()` to read checkpointed provenance without finishing. |
| Set the HTML limit for direct screen add and update commands | `@jini-ai/canvas` | Pass `{ screenHtmlMaxLength }` to `createDesignCanvas` to override the 1,000,000-character default. |
| Rebind an authenticated window while preserving its exchange subscription | `@jini-ai/daemon/surface-exchanges/window-binding` and `@jini-ai/daemon/surface-exchanges` | Call `createWindowExchangeBinding(...).rebind()` and pass the binding to `createWindowExchangeDelivery`. |
| Open both SQLite trace contracts with one provider setup | `@jini-ai/provider-plugins/observability-sqlite-trace/load` | Pass `loadProviders: loadPackagedProviderPlugins` to `openSqliteTrace`. |
| Configure the shell session cookie name | `@jini-ai/http-kit/local-access` | Set the shellCookieName option on `LocalAccessPolicy` and `createLocalAccessSecretStore` |
| Lock a local listener down for a desktop host: loopback peers only, no Origin on internal callbacks, sign-in route exemptions | `@jini-ai/http-kit/local-access` | `decideLocalAccess`, `LocalAccessRouteRule`, `hasLocalAccessShellCookie` |
| Forward a rejected async Express route to the error middleware | `@jini-ai/http-kit` | `asyncRoute` |
| Print JSON-line server logs and keep local incident records | `@jini-ai/observability` | `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter` |
| Keep a subscribable server log buffer with host masking and structured-line decoding, and read log files back as entries | `@jini-ai/observability/log-file` | `createLogBuffer`, `readStructuredLogRecord`, `readLogFileEntries` |
| Replace a compatibility confirmation card with an AG-UI interrupt | `@jini-ai/chat/server/ag-ui` | `confirmationChoiceInterrupt`, `createConfirmationDelivery` |
| Supply a host process runner for sandbox-wrapped launches | `@jini-ai/platform/sandbox` | Pass the runner option through `createConfinement` overrides |
| Bound command history in units of the host persistence format | `@jini-ai/core` | Call `createCommandHistoryRecorder` with the measureSize and byteLimit options together |
| Identify malformed cue markup in plain caption files | `@jini-ai/file-processor/captions` | Catch `CaptionMarkupError` with code INVALID_CUE_MARKUP |
| Read a ZIP within the already-checked byte length of a borrowed handle | `@jini-ai/plugins/host/node/archive-reader` | Pass the checkedByteLength option to `openLazyZip` with `LazyZipOptions` |
| List and dismiss pending approval cards by owner and clear cards on activation revocation | `@jini-ai/core/gated-mutations` | `createPendingApprovalStore`, `PendingApprovalCard`, `IssuedApproval`, `IssuedApprovalStore`. Set the issuedApprovals gateway option and supply a reviewed-input digest. |
| Import pending approval cards and their gateway port from the core entry point | `@jini-ai/core` | `createPendingApprovalStore`, `PendingApprovalCard`, `IssuedApproval`, `IssuedApprovalStore` |
| Configure the validated length for a borrowed ZIP handle from the Node host entry point | `@jini-ai/plugins/host/node` | `LazyZipOptions` |
| Enforce an SSE deadline through HTTP response completion | `@jini-ai/http-kit` | Pass `{ deadlineMs, hardDeadline: true }` to `createSseChannel`. |
| Author purpose, usage notes, keywords and discovery metadata in `jini-agent-tools.json` | `@jini-ai/agent-plugins/lifecycle/tools` | Use `defineAgentPluginToolContribution` and `createAgentPluginToolProjection`. |
| Project tool descriptions and search vocabulary | `@jini-ai/agentic`, `@jini-ai/mcp` | WebMCP registrations and MCP catalog entries carry `purpose`, `usageNotes` and `keywords`. |
| Configure manifest, CSS, font and archive budgets through the packageLimits option | `@jini-ai/theming` | Share `ThemePackageLimits` across `checkThemePackage`, browser uploads and the appearance service. |
| Require the exact Bearer scheme and spacing on local access requests | `@jini-ai/http-kit/local-access` | Set `strictBearer: true` on `LocalAccessPolicy`. |
| Hard-kill an injected sandbox runner on a resource breach | `@jini-ai/platform/sandbox` | Set `hardKillOnBreach: true` when the runner reports the leader of a dedicated process group. |
| Append synchronously to caller-owned command history | `@jini-ai/core` | Use `createCommandHistoryRecorder({}, limits).append({ history, step })` and persist the returned stacks with the host action. |
| Inventory installed agent executables and probe only authentication | `@jini-ai/agent-runtime` | Pass the authOnly option to `detectAgents` or `detectAgentsStream`, with optional argsByAgent and classify fields on `AuthOnlyDiscoveryOptions`. |
| Preserve unsupported SQLite trace files byte-for-byte when using the default opener | `@jini-ai/provider-plugins/observability-sqlite-trace/load` | `openSqliteTrace` checks the stored schema before enabling WAL. |
| Use jsdom 26 through 29 for rich HTML PDF rendering and server-side SVG sanitization | `@jini-ai/file-processor/write/pdf/html`, `@jini-ai/cms/media` | `pdfHtmlExporter`, `sanitizeSvg` |
| Register discovery metadata with native browser WebMCP | `@jini-ai/agentic/dom` | Pass `{ purpose, usageNotes, keywords }` with the tool registered through `getAgentModelContext().registerTool`. |
| Open the real SQLite trace database adapter synchronously | `@jini-ai/provider-plugins/observability-sqlite-trace/load` | Call `openSqliteTraceDatabase({ path })` and close the returned adapter when finished. |
| Bound SSE setup time and cancel a pending lookup before headers are sent | `@jini-ai/http-kit` | Set `{ preOpenDeadlineMs }` on `createSseChannel`. Pass the returned preOpenSignal to the lookup and handle SSE_PRE_OPEN_DEADLINE_EXCEEDED with the host response. |
| Set the per-stream capture budget for auth-only agent inventory | `@jini-ai/agent-runtime` | Pass `{ authOnly: { maxBuffer } }` in bytes to either detection API. The default is 1 MiB per stream. |
| Report unknown authentication after a probe fails without a numeric exit | `@jini-ai/agent-runtime` | Pass `{ authOnly: { unknownOnNoExitCode: true } }` to either detection API. |
| Refresh inventory when an agent executable appears or changes | `@jini-ai/agent-runtime` | Both detection APIs invalidate cached inventory when the resolved executable path or file identity changes. |
| Bound SSE setup and streaming with one response lifetime limit | `@jini-ai/http-kit` | Pass the totalDeadlineMs option to `createSseChannel`. Before open, preOpenSignal aborts with SSE_TOTAL_DEADLINE_EXCEEDED. |
| Let a SQLite trace provider validate its own schema | `@jini-ai/provider-plugins/observability-sqlite-trace/load` | Call `openSqliteTraceDatabase({ path }, { validateSchema: false })`. |
| Migrate a legacy hosted MCP grant for a pre-registered OAuth client | `@jini-ai/integrations/api-connections` | Supply authenticated `LegacyStaticIssuance` to `migrateGrant` with guarded discovery. A successful cutover seals `{ kind: "legacy-verified", clientKind: "static" }`. |
| Discover the issuer of a legacy static MCP grant issued without a resource | `@jini-ai/integrations/api-connections` | Supply the MCP server URL in `GrantMigrationDeps.discoveryUrl` for guarded discovery. The resealed grant keeps `resource: null` for refresh. |
| Record separate commands that share a revision ID and clear redo | `@jini-ai/core` | Pass `{ deduplicateById: false }` as the second argument to `createCommandHistoryRecorder`. |
| Read unfinished tag-like text literally in caption cues | @jini-ai/file-processor/captions | Set lenientCueMarkup in ParseCaptionsOptions. Malformed closed tags still raise INVALID_CUE_MARKUP. |
| Choose direct execution and timeout handling for auth-only agent inventory | `@jini-ai/agent-runtime` | Set direct, timeoutMs and killSignal in `AuthOnlyDiscoveryOptions` for either detection API. |
| Answer ordinary cards as the agent with the self-approval test switch off | `@jini-ai/core`, `@jini-ai/agent-door` | With the switch off, `createApprovalProposalStore` and `mountAgentDoor` give agent replies to humanOnly cards and unknown IDs the same approval_self_response refusal. With the switch on, agents can answer any pending card. |
| Await a chat reply on an issued approval card | @jini-ai/core/gated-mutations | Use waitForReply with the owner, plan ID and a host scheduler. Use reply with the owner and plan ID. Each wait settles on its card deadline or activation revocation. |
| Read lenient caption tracks with discarded NOTE blocks and literal brackets | @jini-ai/file-processor/captions | Set lenientCueMarkup. WebVTT NOTE blocks are ignored before NUL validation. Closed nested tags, including those with whitespace, report INVALID_CUE_MARKUP. |
| Handle concurrent pending approval proposals | @jini-ai/core | Set allowConcurrentProposals, read getPendingProposals, and reply by approvalId with the existing agent-response rules. |
| Type undo and redo payloads with a host-defined shape | @jini-ai/core | Use CommandHistoryStep<Payload>. Omitting Payload keeps the JsonValue contract. |
| Carry plugin name, description and tool-title translations with source hashes | @jini-ai/agent-plugins/manifest, @jini-ai/plugin-catalog/catalog | Supply optional i18n and i18nSources in the plugin identity extension. The catalog also reads the published agent plugin i18n-sources.json sidecar. |
| Migrate a legacy static MCP grant using the issuer configured by the host | `@jini-ai/integrations/api-connections` | Pass `GrantMigrationDeps.configuredIssuer` with guarded discovery when the grant has no resource or discovery URL. Exact metadata matches preserve `resource: null` for refresh. |

## capability · `@jini-ai/office`

Notes: `mountNotes` and `NotesPage` take a Markdown editor through their `RichTextEditor` port. Use `RichTextEditor` from `@jini-ai/canvas/document-editor`, with its stylesheet `@jini-ai/canvas/document-editor/style.css`.

| Entry point | Capability | Use |
|---|---|---|
| `@jini-ai/office/docs` | Headless HTML and Markdown transforms, section and selection patches, and document host ports. | `Doc`, `DocRef`, `DocPort`, `DocSnapshot`, `DocSelection`, `DocumentPatch`, `cleanDocument`, `fromMarkdown`, `toMarkdown`, `readDocument`, `patchDocument`, `createDocCommands`, `updateLiveDocument`, `LiveDocOperation`, `LiveDocRequest`, `LiveDocSnapshot`, `DocCommandHost` |
| `@jini-ai/office/docs/styles.css` | Optional token-based document surface and page defaults. | CSS |
| `@jini-ai/office/export` | Saved-revision dispatch, file and chart-image values, revision-checked artifact publication and host file delivery. | `createSavedExporter`, `officeExportAction`, `OfficeFile`, `OfficeChartImage`, `ArtifactRef`, `ArtifactLinkRef`, `Artifact`, `ArtifactQuery`, `ArtifactPage`, `ArtifactPreconditions`, `ArtifactWrite`, `ArtifactRename`, `ArtifactShare`, `ArtifactTrash`, `OfficeArtifacts`, `FileDelivery` |
| `@jini-ai/office/notes` | Revisioned Markdown notes, links, backlinks and search. | `Note`, `NoteStorage`, `createNotes` |
| `@jini-ai/office/export/styles.css` | Opt-in export action and status chrome. | CSS |
| `@jini-ai/office/notes/wire` | Frozen note command and host transport contracts. | `noteDraft`, `noteUpdate`, `noteQuery` |
| `@jini-ai/office/notes/sqlite` | Adapter for existing note and link rows. | `createSqliteNotesStorage` |
| `@jini-ai/office/notes/react` | Notes editor, backlinks and quick-note metadata. | `mountNotes`, `NotesPage`, `QuickNoteDetails`, `TaskArtifactDraft` |
| `@jini-ai/office/notes/styles.css` | Opt-in note chrome. | CSS |
| `@jini-ai/office/export` | File and chart-image values, revision-checked artifact publication and host file delivery. | `OfficeFile`, `OfficeChartImage`, `ArtifactRef`, `ArtifactLinkRef`, `Artifact`, `ArtifactQuery`, `ArtifactPage`, `ArtifactPreconditions`, `ArtifactWrite`, `ArtifactRename`, `ArtifactShare`, `ArtifactTrash`, `OfficeArtifacts`, `FileDelivery` |
| `@jini-ai/office/notes` | Note model name. | `Note` |
| `@jini-ai/office/pdf` | PDF inspection, form and signing types and codec composition. | `createPdf`, `PdfApi` |
| `@jini-ai/office/pdf/pdfjs-browser` | Render interactive PDFs with a host-supplied PDF.js worker. | `createBrowserPdf` |
| `@jini-ai/office/pdf/pdfjs-node` | Inspect, lay out, rasterize and edit PDFs on Node. | `createNodePdf`, `adaptPdfMerger`, `openPdfRaster` |
| `@jini-ai/office/pdf/pdf-lib` | Edit pages, fill AcroForms and render signed copies. | `createPdfLibEdits` |
| `@jini-ai/office/pdf/fonts` | Locate the licensed signature font files. | `pdfSignatureFontFiles` |
| `@jini-ai/office/pdf/fonts/*` | Serve licensed signature typefaces and their licenses. | Assets |
| `@jini-ai/office/pdf/worker` | Load the browser PDF.js worker. | Worker entry |
| `@jini-ai/office/pdf/signing` | Manage PDF signing drafts and publish signed copies. | `createPdfSigning`, `createPdfLibrary` |
| `@jini-ai/office/pdf/signing-sqlite` | Read and write existing SQLite signing records and audit rows. | `signingStore` |
| `@jini-ai/office/pdf/tools` | Register PDF commands with a host tool transport. | `registerPdfCommands`, `registerPdfAgentCommands`, `runPdfCommand` |
| `@jini-ai/office/pdf/styles.css` | Apply the opt-in PDF page and signing theme. | Stylesheet |
| `@jini-ai/office/pdf` | PDF model name. | `Pdf` |
| `@jini-ai/office/slides` | Slide models, saved revisions, history, revision-checked deck deletion, chart range projection and navigation. | `Deck`, `createDeckStore`, `pointsFrom`, `slidesHash` |
| `@jini-ai/office/slides/html` | Render designed HTML with embedded assets, Tailwind and shared chrome. | `createSlideDocuments`, `compileSlideCss` |
| `@jini-ai/office/slides/capture` | Capture an isolated slide with Chromium using the shared screenshot contract. | `createBrowserSlideCapture` |
| `@jini-ai/office/slides/capture-electron` | Capture an isolated slide with the host's Electron window factory. | `createElectronSlideCapture` |
| `@jini-ai/office/slides/pptx` | Render the isolated slide to PNG, PDF or PPTX with editable text. | `createSlideRenderer` |
| `@jini-ai/office/slides/sqlite` | Persist workspace-scoped slide decks and review markups through an injected SQLite port. | `openSlideDecks`, `openSlideMarkups`, `slidesMigrations`, `ensureSchema` |
| `@jini-ai/office/slides/tools` | Register deck tools with host navigation, chat surfaces, Library publication and approval-gated revision-checked deletion. | `registerDeckCommands`, `registerSlideReview`, `registerSlidesTools` |
| `@jini-ai/office/slides/react` | Mount a ready-made Slides editor, presenter and chat embed, rearrange its parts, or build a screen on `useDeckEditor`, with host transport and optional deck delete approval. | `SlidesPage`, `DeckEditor`, `useDeckEditor`, `createDocumentsUi`, `DeckToolbar`, `DeckFilmstrip`, `DeckStage`, `DeckInspector`, `DeckStatus`, `DeckTitle`, `DeckThemeControl`, `DeckExportMenu`, `Presenter`, `DeckEmbed`, `renderDeck` |
| `@jini-ai/office/slides/interact` | Let people move and resize the boxes on an HTML slide, using interact.js: pass it to the Slides editor as `boxGestures`. | `interactBoxGestures` |
| `@jini-ai/office/slides/styles.css` | Optional default Slides styling with Office custom properties. | CSS import |
| `@jini-ai/office/slides/compatibility` | Legacy IPC and chat component identifiers at the host boundary. | `deckChannels`, `chatDeckComponentId` |
| `@jini-ai/office/spreadsheets` | Workbook model name. | `Workbook` |
| `@jini-ai/office/slides` | Slide deck model name. | `Deck` |
| `@jini-ai/office/spreadsheets` | Headless sparse workbook model, A1 range edits, revision history, suggested edits and host-configurable limits. Row and column deletion preserves external workbook references. Hosts can opt into retaining #REF! references after a row or column deletion. Callers can patch an exclusively owned workbook in place. | `WorkbookPort`, `createWorkbookPort`, `WorkbookAdapters`, `patchWorkbook`, `WorkbookPatchOptions`, `readRange`, `bounds`, `SheetLimits` |
| `@jini-ai/office/spreadsheets/xlsx` | CSV and XLSX import, staged copy editing and export that preserves original worksheet styles and protection after tab renames or moves. Defined ranges follow row and column deletions in the exported workbook. | `createNodeSheetCodec`, `encodeWorkbook` |
| `@jini-ai/office/spreadsheets/univer` | Optional browser spreadsheet grid with selection, capture, menu commands, sort, filter, find and replace, links, comments, notes, conditional formats, validation, pictures and tables. | `mountSheetGrid` |
| `@jini-ai/office/editor-toolbar` | Reuse grouped editing controls, responsive overflow and keyboard focus in an editor. A tool item can supply its dialog so it stays open across overflow. | `ToolRow`, `ToolItem`, `ToolRowProps`, `IconButton`, `MenuRow`, `ChromeMenuSpec` |
| `@jini-ai/office/editor-toolbar.css` | Style the shared menu and editing toolbar. | CSS |
| `@jini-ai/office/spreadsheets/react` | The spreadsheet page's File, Edit and Insert menu row; host actions appear only when supplied. | `SheetMenuRow`, `mountSheetMenuRow` |
| `@jini-ai/office/spreadsheets/univer-calc` | Optional headless spreadsheet formula engine. | `calculateWorkbook` |
| `@jini-ai/office/spreadsheets/styles.css` | Optional stylesheet for spreadsheet editor chrome and preview. | — |
| `@jini-ai/office/spreadsheets/univer.css` | Optional structural engine stylesheet and theme aliases. | — |
| `@jini-ai/office/spreadsheets/sql` | Engine-neutral workbook SQL query contract with caller cancellation and result limits. | `WorkbookSqlEngine`, `WorkbookSqlQuery` |
| `@jini-ai/office/spreadsheets/sqlite` | Default Node adapter for read-only workbook queries in an isolated in-memory SQLite database. | `createWorkbookSqliteAnalysis` |
| `@jini-ai/office/spreadsheets/tools` | Spreadsheet tool schemas and saved-editor and Library tool bindings. | `buildSpreadsheetTools`, `registerSpreadsheetTools`, `sheetPatchSchema`, `sheetRequest` |
| `@jini-ai/office/stickies` | Sticky board order, text edits, pinning and task conversion. | `Sticky`, `StickyStorage`, `createStickies` |
| `@jini-ai/office/stickies/wire` | Frozen sticky command and window transport contracts. | `stickyCreateInput`, `stickyPatch`, `stickyWindowBounds` |
| `@jini-ai/office/stickies/sqlite` | Adapter for existing sticky JSON on note rows. | `createSqliteStickies` |
| `@jini-ai/office/stickies/react` | Board and pinned-window components. | `mountStickies`, `StickiesBoard`, `StickyWindow` |
| `@jini-ai/office/stickies/styles.css` | Opt-in board and window chrome. | CSS |
| `@jini-ai/office/storage` | Revisioned storage, shared transactions, source writeback and staged blobs. | `OfficeRef`, `RevisionMatch`, `Versioned`, `PageQuery`, `RowQuery`, `Page`, `HistoryEntry`, `RevisionedStore`, `RevisionedTransaction`, `OfficeTransaction`, `OfficeUnitOfWork`, `SourceRef`, `SourceWriteback`, `SourceWritebackPort`, `BlobRef`, `StagedBlob`, `OfficeAbortSignal`, `OfficeBlobStore`, `OfficeErrorCode`, `OfficeError` |
| `@jini-ai/office/storage/sqlite` | SQLite unit of work and object-store artifact publication with queued blob cleanup. | `createSqliteOffice`, `createSqliteUnitOfWork`, `OfficeSqliteKernel`, `SqliteUnitOfWork` |
| `@jini-ai/office/testing` | In-memory fixtures and shared storage conformance suites. | `createMemoryBlobStore`, `createMemoryFileDelivery`, `MemoryFileDelivery`, `createMemoryUnitOfWork`, `MemoryUnitOfWork`, `bindMemorySourceWriteback`, `createMemoryOffice`, `testRevisionedStoreConformance`, `testOfficeBlobStoreConformance`, `testOfficeArtifactsConformance`, `OfficeConformanceRunner`, `RevisionedStoreConformanceFixture`, `OfficeArtifactsConformanceFixture` |
| Record undo and redo history with host-defined payloads | `@jini-ai/core` | Use `createCommandHistoryRecorder<Payload>` with caller-owned stacks or a `CommandHistoryPort<Payload>`. Omitting Payload defaults to JsonValue. |
| `@jini-ai/office/docs/docx` | Optional Word import and export, with editable DOCX HTML and legacy Word ingestion. | `bindDocx`, `DocxProcessor` |
| `@jini-ai/office/docs/print` | Optional headless PDF render and standalone HTML and Markdown downloads. | `bindPrint` |
| `@jini-ai/office/docs/tiptap` | Optional TipTap document editor with page setup, formatting controls and live selection and revision hooks. | `WordProcessor`, `mountEditor`, `WordProcessorHandle`, `EditorImageSource`, `EditorIcon` |
| Require authenticated human replies on pending approval cards | `@jini-ai/core/gated-mutations` | Set `humanOnly: true` in the second argument to `createPendingApprovalStore`. Pass `source: 'human'` to `reply` from the authenticated host dialog. Agent replies throw `approval_self_response` and replayed replies return false. |
| Parse captions in an app without installing document engines or fonts | `@jini-ai/file-processor/captions` | Import `parseCaptions`. Document adapters load their optional peers on use and report `MISSING_OPTIONAL_PEER:<package>` when a required peer is absent. |
| Use personal CLI settings or opt into app-scoped CLI configuration | `@jini-ai/daemon`, `@jini-ai/server`, `@jini-ai/chat` | `createAgentExecutor` defaults to `inherit-user`. The local daemon persists `cliIsolation` for the app and exposes `get_personal_cli_tools`, `set_personal_cli_tools`, and the **Use personal settings** switch. |
| Observe Codex web search and Cursor native tool calls in run events | `@jini-ai/agent-runtime` | Stream normalized `tool_use` and `tool_result` events through the daemon lifecycle to transcripts and configured AI tracing. |


## Local maintenance

| Capability | Entry point | Use |
| --- | --- | --- |
| Clean stale local artifacts across Jini apps | `scripts/clean-local-artifacts.mjs` | Pass `--repo <path>` to preview and `--apply` after reviewing notes. See [per-app usage](scripts/README.md#local-artifact-cleanup). |
