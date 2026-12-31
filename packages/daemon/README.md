# `@jini-ai/daemon`

The stateful agent daemon runtime: run lifecycle, the durable event-log reference implementation,
the tool-execution boundary, the agent executor that drives real coding-agent subprocesses,
interactive terminal sessions, a routine scheduler, and run-orchestration helpers. This is the
largest, most stateful package in the engine — where `@jini-ai/core` defines the composition
kernel and `@jini-ai/protocol` defines the wire types, `@jini-ai/daemon` is where those become a
running process: a `RunLifecycle` you can `start`/`emit`/`cancel`/`resume`/`stream`, a
`ToolExecutor` that is the *only* thing allowed to invoke a registered tool's handler, and an
`AgentExecutor` that spawns and streams a real agent CLI into that lifecycle.

## Live chats: what an app must pass

Keep one `AssistantHost` for the lifetime of the app. Pass the conversation ID you already use for the transcript.

```ts
await host.startTurn({ agentId: 'claude', prompt }, { conversationId });
```

The host combines that ID with the trusted workspace and principal. Eligible Claude processes sleep after 15 idle minutes. A sleeping chat keeps its local mailbox address for seven days after the last owner turn. Incompatible launches use the ordinary one-shot path. Calls without a conversation ID use a per-turn process unless the host supplies a native session ID in its turn plan and enables live chat.

Apps that call `createAgentExecutor` directly supply `liveChat: { workspaceId, principalId, chatId }` from trusted host state to enable live chat. The legacy `warmChat` alias is also accepted. Keep passing the native session ID as `newSessionId` on creation and `resumeSessionId` on continuation. For a run that should skip live chat, omit both identities or pass `liveChat: false`. At shutdown, call `await executor.closeLiveChats?.({ shutdown: true })` to close both kinds of live chat.

In kernel security mode `host`, process reuse stays on by default while the shared mailbox stays off. Only set `security: { mode: "host", singlePrincipal: true }` when the app serves one principal and trusts other processes on the OS account.

**Multi-principal deployments must set `liveChats: { multiPrincipal: true }` before the first turn.** Put it in `run.executorOptions` for AssistantHost or `agentExecutor` for the local daemon. Processes sharing an OS account can see local peer addresses. Either this flag or `allow: false` disables reuse and the mailbox. An unexpected second principal also drains the executor and locks it for its remaining lifetime.

Use `await host.deleteConversation({ id })` for custom transcript stores. The built-in JSON and SQLite stores also notify the host when you call `remove` directly. Call `await host.close({})` at shutdown.

The builtin run handler forwards `liveChat` from the trusted `resolveRunInput` result. Durable acceptance and recovery supply this identity to the launch callback from committed ownership. A custom dispatcher must forward that value to the executor. Never accept the identity from a request body or prompt.

The Node entry `@jini-ai/daemon/live-chat/node` exports the local inbox and SQLite adapters. The server borrows the kernel database for peer history. AssistantHost stores peer exchanges under `~/.jini/live-chats` per work directory. Each SQLite database retains 1,024 peer exchanges, evicting completed history first. Deleting a conversation removes its exchanges. The MCP CLI imports the same Node entry through its daemon peer dependency.

Package `typecheck` and `build` compile source and tests together; runtime test execution remains a separate command.
Packed-consumer fixtures are local to this package. PostgreSQL test declarations come from the development dependency `@types/pg`.

## Chat behavior tools

Hosts can register `createChatBehaviorRegistrations(port)` from
`@jini-ai/daemon/chat-settings` in their authenticated tool catalog. The port
reads and saves the same settings the host supplies to the chat dialog.
Authorize reads and writes using the supplied principal and run. A write also
requires tool confirmation. Save only the requested key atomically and
return the resulting settings. Omit unsupported settings on read and refuse
writes to them.

Map `stopOnClose`, `alwaysOn`, and `compactHistory` to their existing host
preferences. Map `subagents` to the existing native capability field so the
Full CLI access master and Agent behavior controls share the same value.

## Install

```sh
npm install @jini-ai/daemon
```

`node-pty` is no longer a dependency of this package — it boots and every other capability
(run lifecycle, tool executor, agent executor, routines) works without it. Only
the native adapter at `@jini-ai/server/adapters/node-pty` needs `node-pty` installed.
The session manager wraps a host-built `TerminalService`; the host also owns the PTY loader and the
service's tuning (buffer sizes, flush timing, TTL, shutdown grace):

```ts
import { createTerminalSessionManager } from '@jini-ai/daemon';
import { createTerminalService } from '@jini-ai/platform';
import { loadRealSpawnPty } from '@jini-ai/server/adapters/node-pty';

const terminalService = createTerminalService({ loadSpawnPty: () => loadRealSpawnPty({}) });
const manager = createTerminalSessionManager({ terminalService });
```

With `@jini-ai/server`, pass that loader as `featureOptions.terminal.loadSpawnPty` to
`composeJiniKernel`, or as `loadTerminalSpawnPty` to `createLocalNodeDaemon`.

## What you get

- **Run lifecycle** — `createRunLifecycle`, the `RunLifecycle` interface
  (`start`/`get`/`list`/`cancel`/`onCancelRequested`/`emit`/`finish`/`resume`/`waitForTerminal`/
  `stream`/`rehydrate`), keyed on an opaque `contextRef`, backed by an injected `EventLog`.
- **Event log** — `createInMemoryEventLog`, the reference `EventLog` implementation (the port
  types themselves live in `@jini-ai/protocol` so a storage adapter like `@jini-ai/daemon/store/event-log/sqlite` can
  implement them without depending on this package).
- **Tool-execution boundary** — `createToolExecutor`, the `ToolExecutor` interface
  (`execute`/`resumeConfirmation`/`cancel`/`getAuditRecord`). It is the sole caller of
  `@jini-ai/core/composition`'s `authorizeToolInvocation` — routes and agents only ever see
  `ToolRegistry` descriptors, never a handler, and this is the one path that can run one, gated by
  an injected `ExecutionDelegate` (authorize/confirm) with a resumable confirmation flow.
- **Agent executor** — `createAgentExecutor`, `AgentExecutorError` — wires
  `@jini-ai/agent-runtime`'s registry/launch/stream-parsers into a real `node:child_process` spawn
  that drives `RunLifecycle.emit()`/`finish()`.

  The server preset supplies an app data directory for Codex by default. Direct daemon hosts
  can pass `appDataDir` to `createNativeAgentRuntime` or override the store with
  `codexSessionStoreDir` at runtime composition or binding. Without a root, a staged Codex home
  uses scratch rollouts and SQLite and cannot publish or accept a resume reference. This does
  not change unstaged native launches.
- **Delegated tool bridge** — `createDelegatedToolBridge` lets an agent's protocol ask Jini to run
  a registered tool on its behalf, through `ToolExecutor`.
- **Frontend capability routing** — `createFrontendSessionRegistry` (addresses a run's attached
  browser surface) and `createFrontendCapabilityRegistrations` (projects a frontend capability
  manifest into `ToolRegistry` registrations — the only door into it).
- **Terminal sessions** — `createTerminalSessionManager`, `createTerminalToolRegistrations` — a
  session manager built on `@jini-ai/platform`'s generic ring-buffer engine, plus session-token
  gating. The optional native `loadRealSpawnPty` adapter lives at `@jini-ai/server/adapters/node-pty`.
- **Routines** — `RoutineService`, `createInMemoryRoutineStore` (`routines/`) — a DST-safe
  wall-clock scheduler plus CRUD + run-history store port. A wall time inside a spring-forward gap
  fires at the transition instant, and a repeated fall-back wall time fires once. Pass `store` (the
  routine store) to `RoutineService` if any routine is a `once` routine: the service turns a once
  routine off through it after its run. Without it the routine stays enabled with no next run, and
  the service logs `ROUTINES_ONCE_WITHOUT_STORE` once. A routine's `missedRun` setting is
  `catch-up-one` (the default: one late run for all missed slots) or `skip` (no run, one `skipped`
  run record with the missed count). `grants.actions` lists exact tool calls the owner approved with
  the schedule: a scheduled run makes each one once without a card, and anything else still asks.
  The host forwards the job context's `actionGate` with `scheduled` and `spendGate` on the run's
  `RunRef` (through `resolveRunScope` for delegated tools), using the same instance for every call.
- **Feed watch jobs** — Add `createFeedWatchHandler({ fetch })` to the routine service's
  `handlers` and pass the host's authorized GET port. Create jobs with `kind: 'feed-watch'`,
  `input: { url }`, and routine `delivery.notify: 'new-match'`. The handler reads JSON Feed
  1 or 1.1 by default. Supply `parse` to normalize another format to stable item keys, titles,
  and optional links. Feed order determines the first 200 distinct matches considered per
  run. The routine store keeps the reported-key checkpoint, and the host delivery port
  determines the channels and alert presentation.
- **Run-orchestration helpers** (`run/`) — `runResultFromStatus`, `deriveRunErrorCode`,
  `decideSafeRunRetry`, `classifyProcessExitFailure`, `resumableFromProcessExit`, and the
  `SAFE_RUN_RETRY_STRATEGY`/backoff constants — product-neutral retry/failure classification.
- **Continuation** (`continuation/`) — `createRunByteJournal`, `createDefaultRunStartHandler`, and
  the continuation-transport types that support session resume across reconnects.
- **Legacy data migration** — a one-shot, idempotent data-root migrator
  (`legacy-data-migration.ts`) for moving a daemon's data directory at startup.

### Host-bound delegated operations

Use `createDelegatedOperationHandler({ toolId, dispatch })` as the registered target's handler.
Leave the registration's authorization policy and required confirmation in place. The executor
only reaches the dispatcher after those gates, with the resolved principal, run, normalized input,
operation ID and cancellation signal. The host dispatcher still makes its own target-tool decision
and owns the exact approval, operation storage and replay. It must bind the ID to the authenticated
scope, target and arguments. The ID alone proves no permission or prior approval.

The dispatcher returns `completed`, `pending` or `denied`. A pending result can carry the exact
existing card as an `approval` surface emission if the host does not already publish it. The
bridge sends that card unchanged through the human surface stream and omits it from the MCP receipt.
On the opt-in HTTP path, the `operation` field is the host outcome and `result` is the executor's
callback settlement. Calls without an operation ID keep the legacy response contract. The built-in
executor and tool RPC carry the operation ID. Custom executors must forward it to the registration.

## Usage

```ts
import { createToolRegistry } from '@jini-ai/core';
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from '@jini-ai/daemon';

const eventLog = createInMemoryEventLog({});
const lifecycle = createRunLifecycle({ eventLog });
const registry = createToolRegistry({});
const executor = createToolExecutor({ registry });

const { run } = await lifecycle.start({ contextRef: 'workspace-42' });
await lifecycle.emit({ runId: run.id, input: { event: 'stdout', data: { chunk: 'hello' } } });
await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });
```

### Local calendar days

Use `localDayStart` to get the UTC instant when the calendar date containing `atUtc` began in an
IANA timezone. If midnight repeats, it picks the earlier midnight. If midnight is skipped, it
picks the first instant on that local date. An invalid timezone or input date throws `RangeError`.

```ts
import { localDayStart } from '@jini-ai/daemon';

const start = localDayStart({ timezone: 'Asia/Kathmandu', atUtc: new Date('2026-01-01T04:00:00Z') });
// 2025-12-31T18:15:00.000Z
```

## Default tool access

A run that says nothing about permissions gets all its tools: `AgentExecutor` uses
`permissionMode: 'bypass'` with full CLI access. Approval cards still ask. A run stays limited when
it passes `permissionMode: 'restricted'`, `nativeToolAccess: false` or `disableNativeBuiltins`, or
when the person turned built-in tools off. `cliParity: false` turns off full CLI access alone.
Passing `cliParity: true` also keeps the CLI's own default model and tool loading.

## What's swappable

`EventLog` and `RunLifecycle` are consumed as ports — this package ships the reference in-memory
implementations, but a host wires `@jini-ai/daemon/store/event-log/sqlite`'s durable `EventLog` for persistence, or its
own `RunLifecycle`, as long as it satisfies the same `@jini-ai/protocol`/interface shapes.
`ExecutionDelegate` (authorize/confirm UI) is a transport-supplied seam on `createToolExecutor` —
omit it for a headless caller. `PtySpawn` (terminal sessions) and `RoutineStore` (routine
persistence) are likewise ports with one reference implementation each. The state-machine logic
itself (run transitions, the tool-execution audit trail, retry classification) is fixed.

The agent runtime is one port too. `@jini-ai/daemon/ports/agent-runtime` states `AgentRuntimePort` (definitions, launch,
filesystem policy, model resolution, ACP/PI sessions, stream parsers, startup failures) and re-exports `BaseUrlGuardPort`;
`@jini-ai/agent-runtime`'s `createAgentRuntimeBindings` is the one binding, and the host proves it with
`satisfies AgentRuntimePort`. The provider-facing HTTP routes take two more ports:
`@jini-ai/core/contracts/agents` (`ProviderToolTurnPort`, `BaseUrlGuardPort`, the pinned-fetch types; neutral, so a host
types its bindings without importing daemon). Each has a DI fake under `src/ports/__tests__/` for route and launcher tests.

## Runtime

Node-only.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Assistant host tool visibility

`createAssistantHost` from `@jini-ai/daemon/host` accepts optional
`tools.catalogFor({ runId, principal, scope, registry }, optionalArgs)`. The exported
`RunToolCatalogFor<Scope>` port returns a `ToolCatalogQuery` or a promise for one. It runs once
during run preparation, before agent dispatch, using the host's trusted run identity and captured
scope. Its registry contains immutable local descriptors plus any descriptors supplied by
`tools.prepareRun`.

When supplied, `catalogFor` replaces `tools.catalog` for that run. Return `null` from `describe`
to omit a tool: search, describe, MCP concrete publication, and the run's execution view all
respect the omission. A returned catalog cannot add tools outside the captured registry. Guidance
entries are exposed only when all their targets are visible. A rejected catalog preparation fails
the turn closed and releases prepared tools; it never falls back to the default catalog.

Without `catalogFor`, the existing `tools.catalog` enrichment behavior remains, including
descriptor fallback for prepared remote tools. Visibility is captured for the lifetime of the run;
ongoing authorization remains the owning executor's responsibility. Discovering a tool never
grants permission to execute it. The bridge resolves both discovery routes from the live run
bearer and releases the shared view when the run ends or the host closes.

`tools.reviewFederatedApproval({ runId, principal, scope, tool }, optionalArgs)` optionally
classifies each remote descriptor from `prepareRun`, before `catalogFor` sees it. The exported
`ReviewFederatedToolApproval<Scope>` port returns the existing `ToolApprovalMetadata['class']`
union (or a promise): `edit` for a generic external write, or a specific class such as `delete`,
`publish`, `restore-over-existing`, `replace-secret`, or `escalation`. Classification tables and
review decisions belong to the host; Jini does not infer them from remote hints or descriptions.

With this port supplied, Jini replaces remote approval metadata with the reviewed class and
`confirmation: 'policy'` in the immutable run descriptor. Search and describe preserve that same
class, including ranked and fallback search results. Undefined leaves the tool unclassified and
refuses its calls before forwarding, even if it claims to be read-only. An invalid class or a
rejected review fails preparation closed and releases the prepared tools. A reviewed write also
vetoes the remote descriptor's read-only marker. Local registrations retain their own policies.

Omitting the port preserves existing hosts. Positive review is classification, not authorization
or a human decision: the owning executor still applies permissions and its input-sensitive
approval policy. Review is captured for this run; changed policy requires a new run or revocation
by the owning executor. This uses the existing run view and catalog, with no second registry.

The same host accepts optional `componentCatalog: ComponentCatalogQuery` (also exported from
`@jini-ai/daemon/host`). Supply a query over the manifests the renderer actually mounts, with
`propsSchema` already converted to JSON Schema. The bridge mounts the existing
`/api/components/search` and `/api/components/:id` routes behind its live-run bearer and
same-origin guards. Search returns manifest summaries; describe preserves the injected full
schema. Catalog errors use the route reporter without falling back to another catalog. For Canvas pages, pass the query from `createCanvasCatalog` to share the runtime A2UI schemas with both routes and the MCP tools.

Without `componentCatalog`, neither component route is mounted and the host sets
`mcpJsonInjection.componentCatalog` to `false`. The existing launch-entry builder carries this
as `JINI_COMPONENT_CATALOG=0`, so the MCP child omits `search_components` and
`describe_component`. With a catalog the flag is `1`. Generic executor hosts may also set the
optional injection flag themselves; HTTP preparation receives it alongside the existing startup
metadata and should pass it to `assembleRunToolHost`. Omitting the flag on those older hosts
preserves their existing MCP surface. Tool discovery and execution still use the run tool view.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0.

## Storage concern subpaths

The root remains driver-free. `./store/event-log/sqlite` exports the unchanged cursor/dedupe/replay
adapter. `createSqliteEventLog({ db, clock }, { maxEntriesPerRun })` borrows the host handle, ensures
its dedicated schema idempotently, never changes pragmas, and has a harmless `close({})`.
`openSqliteEventLog({ file, open }, options)` owns a host-acquired handle, sets WAL, cleans up failed
setup, and closes once. Owned acquisition uses only `openSqliteEventLog`; borrowed creation takes `{ db }`. No ambient driver is loaded.

`./store/agent-sessions` exports `AgentSessionStore`, `AgentSessionStoreError` and
`createInMemoryAgentSessionStore`. `./store/agent-sessions/{sqlite,pglite,postgres}` export the named
`createSqliteAgentSessionStore`, `createPgliteAgentSessionStore` and `createPostgresAgentSessionStore`
factories with `{ kernel }` plus optional `{ clock }` (`Clock.nowMs()` from core, defaulting to system wall time). They borrow an already-migrated kernel, join its
transactions, and use the unchanged `assistant_agent_sessions` mapping. PGlite supports embedded
and owner-socket kernels. Extra host tables are accepted. No schema/bootstrap/pragma/close occurs
at construction. SQL failures retain a cause under `AgentSessionStoreError({ code: 'unavailable' })`.
`./store/agent-sessions/kernel` exports `createAgentSessionStoreForKernel({ kernel, clock })`, which
selects one of those three adapters by `kernel.transport` (no I/O at construction).

The SQLite entry also preserves rich legacy `agent_sessions` functions and exports
`LEGACY_AGENT_SESSIONS_DDL`. These records include hashes/model/cwd/message cursors and belong to
the local legacy model; they are separate from the simple session-id port.

Database/Kysely/drivers are optional peers and are needed only by the selected concern. Hosts import
and inject their own drivers. Real Postgres session tests require `JINI_DAEMON_TEST_POSTGRES_URL`
targeting a disposable `jini_daemon_test_*` database; `pnpm run test:postgres` fails when it is unavailable.

## Design decisions

- [Remote tool execution records into the owning run](docs/decisions/DR-001-remote-tool-event-recording.md).

- [Agent subprocess environment is an explicit allowlist](docs/decisions/DR-002-explicit-subprocess-environment.md).

## Optional HTTP surface

`@jini-ai/daemon/http` exports daemon route packs, attachment storage, frontend control,
workspace-root resolution and the live route manifest. Hosts supply the route reporter.
The Express credential middleware (`createDaemonAuthMiddleware`, `createRunOwnershipMiddleware`,
and `createOwnedRunListHandler`) lives in `@jini-ai/http-kit/middleware`. Install
`@jini-ai/http-kit` and `express` in the route-mounting host. `@jini-ai/daemon/read-only-tools` owns the fail-closed
execution gate; compose it around the bare executor, beneath recovery decorators, since an
outer wrapper cannot intercept references those decorators already hold.
See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/daemon/API.md) for route, credential, audit, surface and session contracts.

## Wiring

- **Process-memory daemon secrets** (`@jini-ai/daemon/run-credentials`'s
  `adoptAndEnsureDaemonSecret`): the host injects its env record, a module-memory `holder`, the
  env-var name (product-specific) and its credential `crypto`, and may inject `readOperatorSecrets`
  (its secret-file resolver). Jini adopts the operator value once, deletes it from env so spawned
  children never inherit it, and preserves or mints without rotation.
- **Agent session store by kernel** (`@jini-ai/daemon/store/agent-sessions/kernel`'s
  `createAgentSessionStoreForKernel`): a host that opens its chat database on more than one
  dialect passes its already-migrated chat `kernel` (any of `better-sqlite3`, `pglite`,
  `pglite-socket`, `node-postgres`) and its `clock`; the selector picks the matching adapter. The
  host keeps the kernel's lifetime and the `assistant_agent_sessions` migration.
- **Tool families** (`@jini-ai/daemon/http`'s `createPrefixToolFamilyPort`): a host whose tools
  form a `<familyId>.<name>` namespace passes `delegatedToolRoutes` deps
  `families: createPrefixToolFamilyPort({ registry, familyId, selectorKeys })`. The host injects
  the run-scoped `registry` (only `list` is read), its product `familyId`, and the input
  `selectorKeys` agents use to name a card. Omit `families` when the host has no groups.
- **Page-click approval context** (`@jini-ai/daemon`'s `pageApprovalOptions` /
  `createPageApprovalContext`): when registering each frontend capability, the host passes
  `pageApprovalOptions({ toolId, execute, navigationQuery })` as the approval policy's options.
  The host injects the same audited `execute` used for the frontend invocation and its own
  `navigationQuery` string (a `page.find_elements` query that matches no element, so the
  revision read stays cheap). Only `page.click` gets a context port.
- **Page batching** — The frontend control registers `page.batch` when there
  are page capabilities and no existing batch tool. Give it ordered steps
  shaped as `{ toolId, input? }`. It returns the outcome of each attempted
  step and stops at the first failure. The normal tool policy applies to the
  batch and each step retains its original authorization and approval gates.
- **Per-run active screen** (`@jini-ai/daemon/http`'s `createRunActiveContextStore`): the host
  records each run's validated page context at run start (`record({ runId, pageContext })`),
  forgets it at run end, and serves `store.read()` from its own token-guarded `GET /api/active`
  mount. The host injects its page-context type as the store's type argument (anything with a
  `path` and optional `entry { kind, id, title }`) and the `now` clock seam when testing.
- **Lost frontend bindings** (`@jini-ai/daemon/http`'s `createLostFrontendBindings`): the host
  creates one per frontend control with `createLostFrontendBindings({ messages })`, calls
  `noteBindError(context)` from `createFrontendControl`'s `onBindError`, and registers each
  frontend tool as `wrap({ registration })`. The host injects `messages` — its own wording for
  `lostBinding` (the tab outlived a daemon restart), `unboundDetail` and `detachedDetail` (the
  detail of the recoverable `FrontendDisconnectedError`); `maxRuns` (default 256) is optional.
- **Per-call daemon context** (`@jini-ai/daemon/daemon-call-context`): the host's tool-RPC route
  parses the daemon's opaque wire `context` with `parseDaemonCallContext({ value })` and runs the
  call inside `runWithDaemonCallContext({ context, fn })`; host tool readers call
  `readDaemonCallContext()` (`undefined` means not a daemon call, e.g. a BYOK turn). Nothing is
  injected; the host owns the route path and wire field name.
- **Retained-state RPC parser** (`@jini-ai/daemon/core-rpc-schema`'s
  `createDaemonCoreRequestSchema({ cliConsentKeys, settingsNamespaces })`, `daemonToolConsentSnapshot`;
  wire types in `@jini-ai/core/contracts/site/daemon-core-rpc`): the host injects, as required
  fields, the complete set of consent keys a run may allow and the settings namespaces
  `getEffective` may read, then parses its authenticated RPC body with the returned schema. The host
  owns the route, its bootstrap snapshot and its run-store bindings.
- **BYOK meta-tool results** (`@jini-ai/daemon/byok-meta-tool-result`): a host BYOK tool surface
  maps `ToolExecutor.execute` outcomes with `mapToolExecutionResult({ result, toolId })`, normalizes
  `execute_delegated_tool` input with `resolveDelegatedInput({ raw })`, and returns `ok`/`err`
  results straight to `@jini-ai/agent-runtime/providers/tool-turn`'s `ProviderToolExecutor`.
  The host owns its meta-tool descriptors and registry; nothing is injected.
- **Surface callback decisions** (`@jini-ai/daemon/http`'s `parseSurfaceCallbackRequest`,
  `executeSurfaceRedemption`, `surfaceRedemptionReply`, `isTypedSurfaceAnswer`,
  `surfaceNotPendingBody`): a host's MCP-UI callback route keeps its own server-framework shell
  (principal header, response writing, exchange delivery/streaming) and calls these for body
  validation, allowlist refusal (400/403) and Shape-2 result shaping, writing the returned
  `{ status, body }`. The host injects `admit` (its redeemable-tool allowlist and typed-answer
  policy) and an `idGenerator` for the synthetic redemption run id.
- **A2UI action decisions** (`@jini-ai/daemon/http`'s `readA2uiAction`, `deliverA2uiAction`,
  `a2uiNotPendingBody`): every hop that accepts an A2UI post (daemon route, local-first proxy)
  validates with `readA2uiAction({ rawBody })`, delivers with `deliverA2uiAction({ store, ... })`
  on the `a2ui` channel and answers a miss with the 409 body. The host injects its
  `SurfaceExchangeStore` and owns the route path and principal header.
## Wiring (tool-access-lowering)

- `stopRunsForToolAccessChange` takes the host's `revoke`/`cancel`/`waitForCleanup`/`notice` ports; a host that cannot confirm the affected answers stopped throws `ToolAccessLoweringError` (from `@jini-ai/core/tool-access-change`) so its routes map it to `TOOL_ACCESS_STOP_FAILED`.

### Simplified host attempt audit

`createAssistantHost` from `@jini-ai/daemon/host` accepts optional
`tools.attemptAudit: HostToolAttemptAudit`. Supply a durable `sink` implementing
`ToolAttemptAuditSink` (also available from
`@jini-ai/core/contracts/site/daemon-tool-audit`), `now(): string`,
`newAttemptId(): string`, `readErrorId({ result })` and `onSinkError(error)`.
Return `undefined` from `readErrorId` when no diagnostic ID is attached.
The host supplies `identity.auditWorkspaceId`; run IDs and principal IDs come from
its existing run tool views and authenticated bridge, never request identity headers.

The binding uses the shared `@jini-ai/daemon/tool-audit` wrappers over the final
scoped catalog and executor. It records search results, describe hits/misses, and
requested/settled local and prepared remote execution attempts, including policy
refusals. Snapshot construction does not create discovery rows. Input details
retain keys/array sizes; search details retain query length and result IDs.
Raw input values, queries, output and error messages are omitted. Tool IDs,
input key names and host-provided error IDs must themselves be safe to persist.

Sink failures go to the injected reporter and do not change discovery, authorization
or execution results. This is diagnostic history, not an external effect receipt.
Catalog writes use the shared synchronous catalog wrapper's asynchronous append;
the host owns draining its sink before closing storage. Requests rejected before
catalog/executor invocation (such as invalid credentials, malformed requests or
unknown tools rejected by the HTTP route) remain transport diagnostics. Existing
conversation tool-gap persistence remains independent. Omit the port to preserve
existing behavior and storage requirements.

### Run ID during turn planning

`createAssistantHost` from `@jini-ai/daemon/host` reserves a `runId` before preflight
and passes it to `turn.plan({ input, scope, signals, workDir, runId })`. Planning runs
after signal collection and before MCP preparation and durable run admission. Use the
ID to correlate planning with the eventual run, but do not treat it as proof the turn
started. If planning or preflight fails, the run is not admitted. A successful
`host.startTurn` returns the same ID.

### Engine capability queries

`@jini-ai/daemon/host` exports `describeEngineCapabilities` and the
`EngineCapabilities`, `EngineToolCapability`, and `EngineCapabilityToolIds` types.
Every assistant host also exposes `host.capabilities({ agentId }, { runId? })`.
The definition supplies native image delivery and the existing MCP delivery strategy.
Missing image declarations remain `unknown`; no model-name inference is applied.

Classify the host's existing feature entry points with
`tools.capabilityToolIds: { attachments?, dataCards?, externalWebTools? }`.
Each value is a list of alternative tool IDs that supply that feature. A live-run query
intersects these IDs with the same authoritative run view used by search, describe,
publication, and execution. Hidden tools are never reported as available. Metadata
does not grant authority or replace execution policy/approval checks.

```ts
const engine = host.capabilities({ agentId: selectedEngine });
// Show image delivery and any personal MCP setup requirement before sending.
const scoped = host.capabilities({ agentId: selectedEngine }, { runId });
// Scoped host features now have available/unavailable states and visible tool IDs.
```

Without a run, declared host features remain `unknown` until scope preparation.
An explicit empty feature list means `unavailable`; omitting a classification means
`unknown`. Unknown engines, missing/retired runs, engine/run mismatches, and closed
hosts return `null`. Metadata describes delivery/discovery support, not a CLI
connection-health receipt. For a host that already owns a scoped descriptor snapshot,
the pure `describeEngineCapabilities({ def }, { toolIds, visibleToolIds })` helper
provides the same projection without creating a run or another catalog.

### Opt-in pending review contribution

`buildReviewQueueTools` from `@jini-ai/daemon/host` adds a read-only list tool only
when `enabled: true`. Supply a host-selected tool ID, current authorization and a
read-only provider scoped by `{ principal, run, signal }`. The provider returns
pending items with a source link and explicit nullable owner/date; the result adds
`state: 'pending'`. Register with `tools.build` and let the existing `catalogFor`
hide it outside the selected review scope. Calls use the usual ToolExecutor,
run cancellation and attempt audit. The contribution cannot approve or create tasks.
Authorization is rechecked after the provider returns, before disclosure.

## Conversation references and one-chat grants

`@jini-ai/daemon/conversation-references` supplies framework-neutral references to existing
Library files (`library-file`), source notes (`source-note`) and generated drafts
(`generated-draft`). Each reference has an opaque host ID and a revision. A saved
`ReferenceCitation` contains that reference plus its `grantId`; a review card resolves it through
`references.resolve({ scope, citation })` using the viewer's authenticated conversation scope.
Render the returned `source` only for `status: 'resolved'`. `unavailable` covers missing, revoked,
foreign, deleted and revision-changed references without returning source metadata or content.

Construct `createConversationReferences` with a `ReferenceGrantStore`, `verifySelection`, `read`,
`mintId` and `now`. All host hooks are injected. The host's picker calls
`issue({ scope: { principalId, conversationId }, selectionId })` only after user selection;
`verifySelection` must verify the selection receipt against that exact owner/chat and current
source access. Notes created by the current chat also require a verified selection. Creating a
note, knowing its ID, or holding another chat's citation does not grant access.

Register the read tools through the existing host composition, with `Scope = ReferenceScope`
(or adapt the host's richer scope to these two fields):

```ts
import { buildConversationReferenceTools, type ConversationReferenceToolPorts } from '@jini-ai/daemon/conversation-references';

// Pass build to createAssistantHost in the tools configuration.
const build = ({ scopeOf }: { scopeOf: ConversationReferenceToolPorts['scopeOfRun'] }) => [
  ...buildConversationReferenceTools({ references, scopeOfRun: scopeOf }),
  ...otherLocalTools,
];
```

Admit `chat_references_list` and `chat_reference_resolve` through the host's existing
`tools.catalogFor` policy. The normal run view, ToolExecutor, delegated tool bridge and per-engine
MCP delivery remain the only discovery/execution path. Tool input contains neither principal nor
conversation claims. Grant issuance and revocation are host APIs and are never model tools.

Use `revoke({ scope, grantId })` for Stop sharing; it removes the grant from subsequent listings
and resolution, including already prepared run views. Resolution checks the grant again after an
asynchronous source read. The host reader must recheck source access/revision and return bounded
text plus safe, authenticated display links. Keep file bytes and CLI directory permissions on the
existing attachment delivery path: copying content into a model or granting filesystem access
cannot be undone by revoking a reference.

Grants survive turns because they belong to a conversation, not a run. For persistence across
host restarts, inject a durable `ReferenceGrantStore`. The included
`createInMemoryReferenceGrantStore({})` is a reference adapter, not durable storage. Durable
adapters must preserve unique immutable grant IDs and revoked tombstones, and atomically scope
reads/revocation by both principal and conversation. A changed revision requires a new user
selection and grant. Host UI/routes, authenticated Library readers, storage adapters and review
card rendering remain host wiring.

Federated attachments can use the daemon's attachment lookup followed by
`readResolvedAttachmentBytes` from `@jini-ai/daemon/http`. The reader accepts a
path already resolved by the run's attachment store and reads at most one byte
beyond the federation size limit so the caller can detect an oversized file.

Always on chats are enabled by default for runtimes with a live transport.
Codex uses app-server and releases its process after the configured
`liveChats.idleMs` interval, 15 minutes by default.

## CLI isolation

One-shot and live-chat CLI launches default to `cliIsolation: 'inherit-user'`.
The local daemon stores the **Use personal settings** switch under `cliIsolation` in
the app's data directory and reads it at launch. Use `get_personal_cli_tools` and
`set_personal_cli_tools({ enabled })` from an agent, or GET/PUT
`/api/settings/personal-cli-tools` from the local app. A change retires idle
live-chat processes immediately and active ones when their current turn ends.
The next turn starts a process with the updated setting.

Embedded executors can pass `cliIsolation: 'app'` or supply a settings reader
through the same option. Apps using `createAssistantHost` can pass their persisted
app settings port as `run.personalCliTools`. The returned `host.personalCliTools`
port updates the same preference as the agent tools and retires live processes
after a change. Both modes use the supplied app workspace. If the caller
passes the operator's home, the executor substitutes a private workspace, so
memory keyed to the previous working directory may be absent. CLI-reported native
and MCP tool calls appear as observed events in the transcript and configured AI
trace. Personal tools run outside app approval cards unless the host passes `personalToolApproval`
to `createAgentExecutor`. Then Claude Code, Codex and OpenCode ask before a call that spends, posts,
sends or deletes, and a run that keeps no chat process takes a live session for that one turn (an
OpenCode ACP run asks over its own connection). Cursor and Antigravity can not ask. A launch that
can not ask reports `personal_tool_approval_unsupported`; no answer, or a failing port, refuses the
call. When OpenCode falls back to `opencode run`, the added `ask` rules stay in place, so it refuses
the tools that need approval and reports `personal_tool_approval_refused` instead. See
[CLI isolation](../agent-runtime/README.md#cli-isolation) for runtime details.

### Continuing without personal tools

Hosts using `requestRunToolConsent` can supply `planWithoutPersonalTools` to check whether
the same prepared message can run with personal tools disabled. Merge the provided
`runOverride.nativeCapabilities` over the selected agent's current capabilities and use the
regular launch planner to check isolation. The consent port receives a `continueAction` only
when that restricted plan can run.

Render **Continue without personal tools** as its own button alongside **Cancel**. For the
continue button, return `{ confirmed: true, choice: continueAction.id }`. For Cancel or
dismissal, return `{ confirmed: false }` and leave the prepared message unsent. On a
`withoutPersonalTools` result, submit the same message once with the returned override merged
into its run policy. Run admission must enforce the override. The selected agent's stored
permissions are unaffected.
