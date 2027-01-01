## 0.7.70

- Attach glue modules through feature activation and contribution admission with reversible setup and detach.

- Combine simultaneous matching approval requests in one single-use card.

- Log synchronous store close failures with their cause and allow shutdown to finish.

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page. Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads. Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.

- A definition can set `keepsSavedModel` to keep a saved model id while offering no free-text entry. It is reported by detection, the inventory and the daemon's agent list, and replaces a check on one agent's id. `validateRuntimeSelection` takes an optional `savedModelId`. With a live list, a newly chosen id that is not on it is refused and the saved one stays valid; the CMS selection write passes it.

- Accept a host-provided surface exchange store when binding approval cards at daemon startup.

- Report fallback decisions through the error port and expose recorder connections, loss categories and the most recent successful write in readLosses. A burst of identical queued errors can share an occurrence count to leave room for distinct failures. For an isolated test server, verifyObservability from @jini-ai/core/errors/testing checks the saved evidence and recorder isolation.

- Separate duplicate usage checks from session cost accounting, keep dispatch eligibility explicit and treat HTML list tags as read-only.

## 0.7.66

- Approval cards follow one rule by name: deletes, payments, and anything sent or posted to other people.

  - No card for comment moderation, message labels and read marks, saving drafts, publishing the site's
    own content by tool name, or turning a renewal off.
  - Approving, unapproving, rejecting, resolving or moderating an email, message or DM still asks: it can
    release or answer a held message.
  - A browser button labelled "Publish page" or similar still asks, because the button can be on any site.
  - A host can pass `isKnownFreeCall` to drop the spend card for one call it has verified buys nothing.
  - `classifyToolCallApproval` accepts `knownFree` and `connectedTool`.

## 0.7.65

- Attachment folders left in the temp directory by a killed process are now removed: at local daemon startup and before each staging. A folder is removed only when this module created it on this host, its owner process has exited, it belongs to the current user and it is at least a day old. Links are never followed. Folders created by earlier releases carry no owner and are left in place. New export: `sweepStaleCliAttachments`.

- The server no longer depends on `@jini-ai/node-adapters`, which it never imports. Hosts that build their OS ports with it must list it in their own dependencies.

## 0.7.62

- `createLocalNodeDaemon` can show the delete and payment approval card. Pass `approvalCards: createApprovalCards({ personForRun, resolvePerson })` from the new `@jini-ai/server/approval-cards` subpath (optional peers `@jini-ai/mcp` and `@jini-ai/ui`), and have the host chat render MCP-UI cards that post to `APPROVAL_CARD_ANSWER_PATH`. Only the signed-in person a card was raised for can answer it. A host that drives its own executor spreads `daemon.approvalPorts` into it.

## 0.7.59

- Changing the SQLite durability level is all or nothing: a failed change leaves every connection on the stored level.

## 0.7.58

- Keep first-token timing with content capture off, record startup stages through the configured trace port, and surface standalone tool failures on their run's trace. The AI run result also indicates when a successful reply had tool failures.

- When boot closes an interrupted run, the configured reporter records the interruption and the run keeps its reference. The chat shows a plain interruption notice and keeps the reference in the diagnostic details.

- A slow or failed CLI `--help` check no longer marks flags as missing and blocks every reply. The flags stay unknown, the next run checks again (15 s limit), and the live session is still started with the delete approval card. A run is still refused when the card can not be wired and `allowDeleteWithoutApproval` is off, and the refusal now states the real cause.

- Retain masked native failure diagnostics, observed child-thread outcomes, and the reason a watchdog or host shutdown ended a run.

- SQLite databases that Jini opens now run at `synchronous = FULL`, so the last commits survive a power cut or an OS crash (better-sqlite3 runs WAL at NORMAL). It costs about 0.3 ms per commit on a laptop SSD. The local daemon stores the level as an app setting, `GET`/`PUT /api/settings/sqlite-durability`, and `createSqliteDurabilityRegistrations` gives the agent the same switch.

## 0.7.54

- Release shutdown tracking when a dispatched run ends or dispatch fails.

- `stop()` on the local daemon now stops the runs its built-in agent executor is still driving, waits up to `runStopTimeoutMs` (default 4000) for them, and records each as failed and resumable, the same way a restart records an unfinished run. Before, a one-shot agent CLI kept working until the process exited. Runs with no executor behind them are not waited for.

## 0.7.51

- `createErrorReporter` takes an optional `randomHex` source. It mints a separate reference for each failure when the ID port fails; core no longer reads the runtime's random source itself.

## 0.7.47

- A failed CLI `--help` capability probe is no longer permanent. One slow or failed start turned the CLI's optional flags off until the process restarted. The run that hits the failure still runs without them; a later run probes again after a delay that doubles from 5 seconds to 10 minutes. A flag the CLI does not list stays cached as before. Each failed probe is now reported with the agent id, the reason (timeout, exit code or spawn error) and a redacted detail, through the optional `onCapabilityProbeFailure` of `createNativeAgentRuntime` / `createHostedAgentRuntime`. The server preset logs it as a warning.

## 0.7.44

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

## 0.7.28

- Release 0.7.28. No functional change in this package; versions move together.

## 0.7.27

- Local owner chats now keep eligible Claude sessions between turns by default. AssistantHost supplies conversation identity and releases sessions on deletion or shutdown. Durable launch callbacks receive trusted chat identity. Kernel security mode `host` keeps process reuse enabled and locks the OS-account mailbox unless `security.singlePrincipal` is true. Only agents with a live adapter register for peer mail. Multi-principal services must set `liveChats.multiPrincipal: true` to disable reuse and the local mailbox before the first turn.

## 0.7.26

- Screenshots in tool results can leave the run's events. Pass `lifecycle.toolResultMedia: { store }` (an `ObjectStore`), and `RunLifecycle.emit` saves each large inline image to the store and logs, streams and returns a small `{type:'image', mimeType, url, byteLength}` reference in its place. The new `GET /api/runs/:runId/media/:mediaId` route serves the saved bytes. Without the option nothing changes. When a run's event log goes over its byte budget it still drops inline images, but keeps these references.

## 0.7.20

- Forward `defaultReasoning` in the built-in agent and model projections.

- Server installs `@jini-ai/chat` for legacy SQLite import. Hosts opt into the legacy path and supply the database driver as before.

## 0.7.6

### Changes

- Refactor built-in route assembly and isolate feature and route-host failures.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Expose route mounting and host-aware HTTP extensions, recording mounted routes in the registration inventory.
- Preserve Express route behavior, accept injected operating-system ports, and use shared error reporting and redacted logging.

## 0.7.2

### Patch Changes

- @jini-ai/daemon@0.7.2
- @jini-ai/agent-runtime@0.7.2
- @jini-ai/core@0.7.2
- @jini-ai/db@0.7.2
- @jini-ai/http-kit@0.7.2
- @jini-ai/registry@0.7.2
- @jini-ai/sidecar@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/db@0.7.1
  - @jini-ai/http-kit@0.7.1
  - @jini-ai/sidecar@0.7.1
  - @jini-ai/agent-runtime@0.7.1
  - @jini-ai/daemon@0.7.1
  - @jini-ai/registry@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [2364f89]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0
  - @jini-ai/db@0.7.0
  - @jini-ai/agent-runtime@0.7.0
  - @jini-ai/chat@0.7.0
  - @jini-ai/daemon@0.7.0
  - @jini-ai/http-kit@0.7.0
  - @jini-ai/registry@0.7.0
  - @jini-ai/sidecar@0.7.0

## 0.6.19

- Redact exception logs with the shared core redactor while preserving correlation IDs and error codes.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.15

### Minor Changes

- BREAKING (`@jini-ai/server/owner-store`): the owner store is now a read-only legacy reader. Shared keys are project
  references in the host, so nothing writes, migrates, grants, syncs or revokes an owner store any more. Removed:
  `openOwnerStore`, `OwnerStoreService`, `exportOwnerStore`, `restoreOwnerStore`, `OwnerRevocationPendingError`,
  `OwnerUnreconciledError`, `OWNER_REVOCATION_AUTO_ATTEMPTS` and their types. Added: `countLegacyOwnerStore`
  (entry/grant counts, no key), `readLegacyOwnerStore` (decrypted entries plus recorded destinations, opened with
  SQLite's read-only mode and never migrated) and `readLegacyOwnerBackup` (authenticates and validates a v1 or v2
  backup exactly as restore did, without writing). `OwnerStoreRecoveryError`, `OwnerStoreBackupError`,
  `OWNER_WORKSPACE_ID` and `ownerContext` stay. `@jini-ai/db/owner-store` drops the unpublished
  `0001_owner_revocations` step (`ownerRevocationsDdl`, `ownerRevocationsMigration`); `0000_owner_store` stays.

  Migration: hosts that opened an owner store import its entries into their own store through the reader.

## 0.6.13

### Patch Changes

- cbce255: Apply AI-trace capture policy to errors, contain tracing and sink failures, preserve canonical
  usage and stop reasons, accumulate request usage snapshots, scope tool identities per request,
  and finalize traces from committed terminal events including inactivity watchdog completion.
  Provider/session trace mappers now receive object arguments.
  A trace whose stream subscription is refused or rejects after `run_started` is now finished from
  the run's real terminal state (`waitForTerminal`, in the background) instead of being dropped.
  `RunLifecycle.waitForTerminal` takes an optional `{ signal }`: aborting it rejects with the reason and
  unregisters the waiter. The traced lifecycle gains `dispose()`, which releases open traces without
  finishing them and cancels those background waits; the server kernel's `close()` calls it after the
  agent runtime stops, so a retained kernel keeps no recorder or waiter.
- 506196f: BREAKING (host import path): the owner-store composition moved from `@jini-ai/db/owner-store` to the new
  `@jini-ai/server/owner-store` entry, so `@jini-ai/db` no longer reaches `@jini-ai/platform` or its own
  sibling domains (guard L1 / SI-domain). Moved: `openOwnerStore`, `OwnerStoreRecoveryError`, `OwnerStoreService`,
  `OWNER_WORKSPACE_ID`, `ownerContext`, `exportOwnerStore`, `restoreOwnerStore`, `OwnerStoreBackupError` and the
  `OpenOwnerStore*` / `OwnerStoreDatabase` / `OwnerGrant` / `OwnerPutInput` / `OwnerSyncTarget` types. Behaviour is
  unchanged. `@jini-ai/db/owner-store` keeps `OWNER_STORE_LEDGER`, `ownerStoreMigrations`, `ownerStoreDdl` and
  `ownerStoreMigration`.

  Migration: import those names from `@jini-ai/server/owner-store` and add `@jini-ai/server` (same version as
  `@jini-ai/db`) to the host's dependencies; that entry uses the optional `@jini-ai/db`, `@jini-ai/platform`
  and `kysely` peers. `OwnerStoreService` additionally accepts an optional `repo`; existing kernel-only
  constructions still work.

- 2e4591b: Require the optional @jini-ai/db peer at ^0.6.15 so accepted releases contain the owner-store exports.
- Updated dependencies [7479159]
- Updated dependencies [9138c3b]
- Updated dependencies [aa8de3d]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [03dec0a]
- Updated dependencies [506196f]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13
  - @jini-ai/db@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- 4f52784: Stop advertising agents `AgentExecutor` cannot run.

  The built-in `agents` feature scanned every runtime definition, but `AgentExecutor` rejects some of
  them (`antigravity`, whose deferral is documented in that module). A consumer could therefore offer a
  user an agent that failed the instant it was selected, with the mismatch visible nowhere.

  - `@jini-ai/daemon` exports `isAgentExecutorSupported(def)` and `assessAgentExecutorCompatibility(def)`.
    `run()` now consumes the latter instead of re-checking the conditions itself, so the discovery-time
    answer and the run-time guards cannot drift apart. Error messages are unchanged.
  - `@jini-ai/server`'s `agents` feature applies the predicate by default, and exports
    `isExecutableDetectedAgent` for hosts that want it directly.

  `antigravity`'s definition remains in `@jini-ai/agent-runtime` — the predicate is advisory, and a
  non-`AgentExecutor` launch path can ignore it. An id with no registered def is kept rather than
  dropped, so a host supplying its own `detector` is unaffected.

  Note for anyone implementing something similar: the predicate deliberately takes the full
  `RuntimeAgentDef`, not a projected `DetectedAgent`. That projection omits `maxPromptArgBytes`, and the
  argv-bound defs (`aider`, `deepseek`) qualify solely through it — judging the projection would have
  dropped two working agents while fixing one broken one.

- 4f52784: Add a `sidecar-strict` security mode and per-run MCP credential propagation.

  For a daemon whose threat model is **another process running as the same OS user** rather than a
  remote attacker, the existing `jini-local` mode is a no-op: `registerApiBearerAuthMiddleware`
  short-circuits for any loopback peer before it reads the `Authorization` header, and a `127.0.0.1`
  bind keeps remote hosts out while doing nothing about a co-resident process. A consumer that spawns a
  Jini daemon holding real authority — starting agent runs, executing tools against a real database —
  previously had to write its own middleware.

  - `@jini-ai/http-kit` gains `requireStrictBearerToken`: fail-closed 503 when the named token env var
    is unset, 401 on mismatch, **no loopback exemption and no disable flag**. Its `tokenEnvVar` is
    required with no default, so this package never names a host's secret.
  - `composeJiniKernel` gains `security: { mode: 'sidecar-strict', host, tokenEnvVar, exemptPaths? }`.
    Purely additive — `host` and `jini-local` are unchanged by construction, since the modes are arms of
    a discriminated union. The strict gate mounts ahead of the JSON body parser, so a caller it rejects
    never has its body parsed.
  - `@jini-ai/daemon`'s `McpJsonInjectionOptions` gains `credential?: (runId) => string | Promise<string>`
    — a **resolver, not a string**, because injection options are built once before any run exists and a
    boot-wide shared secret would defeat the point of scoping a credential to a run. It is delivered to
    the child as `JINI_DAEMON_TOKEN`.
  - `@jini-ai/mcp`'s `jini-mcp` reads that variable and attaches `Authorization` to every daemon call.
    Optional throughout: with no credential, request headers and `.mcp.json` output are byte-identical
    to before.

  Also generalized: both existing bearer gates now compare tokens in constant time (`timingSafeEqual`)
  and share one header-parsing helper, closing a timing side channel and removing a duplicated regex.

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.6.4 — 2026-10-22

- 2026-10-22: Kernel composition and feature-activation updates, security fixes, complexity refactors, coverage.

## 0.6.3 — 2026-10-14

- Express 5 accepted: the optional `express` peer is now `^4.21.0 || ^5.0.0` (1442d875), so an Express 5 host no longer hits ERESOLVE.

## 0.6.2 — 2026-10-13

- Widen the optional `@jini-ai/chat` peer to `^0.5.8 || ^0.6.0` (it rejected the published chat 0.6.0).

## 0.5.1 — 2026-10-08

- Align pack contributions, bindings, HTTP mounting, retry classification, executor settings and
  event-log cleanup with the current core/daemon object argument contracts.
- Compile server tests and fixtures; update their API calls and explicit SQLite opener wiring,
  and keep packed memory-boot support within the server source root.

- Keep SQLite composition at the server concern entries; the deprecated sqlite barrel no longer forwards these APIs. Relocate backend-config and missing-opener assertions to server storage tests.

## 0.5.0 — 2026-10-02

### BREAKING

- Assembly imports follow domain-owned HTTP and core composition surfaces; bundled runtime modules are declared free of import-time side effects.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

### BREAKING — explicit composition security

- `ComposeJiniKernelConfig.security` is required. Omitted or unknown modes now throw before
  resources open; supported-mode middleware order is unchanged.
- Built-in routes consume daemon/http and reconciled route/catalog argument objects.

- Align legacy SQLite integration fixtures with the object arguments of chat, daemon and project stores.

## 0.4.0 (unpublished release candidate)

- Storage composition consumes chat/daemon/registry/db directly. SQLite hosts must supply an opener; implicit driver loading is removed.

# @jini-ai/node-host

## 0.2.1

### Patch Changes

- Add top-level `main`/`types` fields alongside the existing `exports` map. A consumer on
  TypeScript's classic `moduleResolution: "node"` (node10) — which ignores `package.json#exports`
  entirely — could not resolve this package's types at all (`TS2307: Cannot find module`) even
  after the previous exports-map fix restored `require()` at runtime; type resolution and runtime
  resolution are separate algorithms. Verified against a real external consumer (whose
  tsconfig uses this legacy resolution mode): adding these two fields, with its tsconfig completely
  unchanged, made the error disappear. Also fixes absolute-path `require()` (distinct from a bare
  specifier, which already worked) for the same reason — `main` was previously absent.

  Purely additive: every modern resolver (Node's own runtime `exports` resolution, TypeScript's
  `bundler`/`node16`/`nodenext`) prefers `exports` over `main`/`types` when both are present, so
  this changes nothing for a consumer already on a modern resolver.

- Updated dependencies
  - @jini-ai/core@0.1.2
  - @jini-ai/daemon@0.2.1
  - @jini-ai/agent-runtime@0.2.1
  - @jini-ai/sqlite@0.1.2
  - @jini-ai/http@0.2.1
  - @jini-ai/sidecar@0.1.2

## 0.2.0

### Minor Changes

- e181b22: Enforce flat-package domain/runtime/admission metadata, invert optional capability dependencies,
  inject failure-contained run-stream encoders, clean up provisional replay subscribers, and add a
  neutral node-host HTTP-extension composition seam.
- 0d15314: Add a neutral Composer footer slot for host-owned controls, forward an optional host-selected model through every AgentExecutor runtime transport, expose daemon-owned live agent/model discovery with an explicit rescan route, and recognize Claude Code's partial-stream `message_delta` turn boundary so successful stream-json runs close cleanly.

### Patch Changes

- Add a `"default"` export condition to every published package's `exports` map — every one of
  them lacked it, which meant `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED` for any
  CommonJS consumer (found via a real external integration attempt; Node needs `require(esm)`
  support, i.e. Node >=22.12, for this to resolve).

  `@jini-ai/agent-runtime`:

  - **New**: `RuntimeBuildOptions.permissionMode` (`'bypass' | 'restricted'`) lets a caller opt a
    run OUT of the auto-approve-every-permission-prompt flag every def with one
    (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`) previously pushed
    unconditionally, with no way to turn it off. Omitting it keeps today's default (bypass)
    behavior unchanged.
  - **New**: `ClaudeStreamEvent`, `CopilotStreamEvent`, and `QoderEvent` are now real exported
    discriminated unions instead of `Record<string, unknown>` — a real external consumer guessed a
    nonexistent field name (`event.text` instead of the actual `event.delta`) against the old
    untyped sink and silently lost every streamed token with no compile or runtime error.
  - Fixed a doc/implementation mismatch in `claude-stream.ts`: the module doc claimed `tool_result`
    events carry `{ tool_use_id, content, is_error }`; the actual emitted shape is
    `{ toolUseId, content, isError }`.

  `@jini-ai/daemon`: `AgentExecutorRunInput.permissionMode` forwards the new
  `RuntimeBuildOptions.permissionMode` through to `buildArgs`, so a host can actually reach the new
  opt-out from the daemon's real run-input surface, not just from `@jini-ai/agent-runtime` in
  isolation.

  `@jini-ai/agentic`: `setAtPointer` no longer throws on a malformed (e.g. missing leading `/`)
  `updateDataModel` path — degrades to a no-op like its sibling `getAtPointer`, matching this
  package's own "a bad binding must not crash the renderer" contract. That path is agent-authored
  wire data with no error boundary above it in any host, so the uncaught throw could unmount an
  entire chat UI from ~40 bytes of malformed input.

  `@jini-ai/chat-react`: a local (client-resolved) A2UI button action is no longer a silent no-op —
  `A2uiSurfaceCard` now surfaces the resolved value. New `ExtEventErrorBoundary` confines a
  `kind: 'ext'` event group's renderer to its own card instead of letting a render/effect-phase
  throw from agent-controlled content unmount the whole chat root (there was no error boundary
  anywhere in this package or its hosts before this).

- Updated dependencies
- Updated dependencies [e181b22]
- Updated dependencies [0d15314]
  - @jini-ai/core@0.1.1
  - @jini-ai/sqlite@0.1.1
  - @jini-ai/sidecar@0.1.1
  - @jini-ai/http@0.2.0
  - @jini-ai/agent-runtime@0.2.0
  - @jini-ai/daemon@0.2.0

## Unreleased — C2 injected storage

- Required a host opener for SQLite composition and standalone daemon boot; memory remains driver-free.
- Replaced old storage imports with daemon/registry/db concern subpaths, preserving shared health ownership.
- Added explicit backend-config, legacy bootstrap and local-project storage entries.
