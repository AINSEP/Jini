## 0.7.70

- Record the native completion event and masked, shortened error text for each failed child thread in the existing tool trace. Trace destinations keep their configured error text policy.

- Publish metadata-only Codex image completion events for exec and live runs.

- Keep reported currency and token totals through chat replay, reconcile session snapshots by unit, and count repeated result IDs once.

## 0.7.58

- Allow hosts to record a timing summary on completed runs. Assistant replies keep the summary alongside the saved transcript.

- Retain masked native failure diagnostics, observed child-thread outcomes, and the reason a watchdog or host shutdown ended a run.

- Support host-owned Canvas root IDs and expose a custom view store and tools that validate separate approved bindings and preserve approvals during revision-checked rebases.

- Let hosts opt in to recording a Stop request in the run event stream.

- Keep explicit provider token totals in saved replies and model traces. An ambiguous zero from a runtime that uses it for missing prices remains unknown.

## 0.7.54

- Restore only recent and unfinished runs at start-up. A restart used to read and parse every stored event of every run the log had ever seen, then forget the ones past the retention window. The SQLite event logs now offer `listRunIdsToRestore({ endedBefore })`, and `rehydrate` uses it to leave those runs unread. Nothing is deleted, and a log without the method works as before.

## 0.7.51

- Show the long-chat notice using measured context occupancy when the runtime reports it. Keep the measurement separate from billed input tokens.

- Only use an input count for the long-chat notice when it measures a single call. Older saved counts with unspecified scope no longer trigger false notices.

- The long-chat notice and the context warning no longer read a reply's summed input count as the size of the chat. They use the last model call's size where the agent reports it (Claude, live Codex) and stay quiet where it does not. Token totals and costs are unchanged.

- A failed call's output is no longer saved or exported as its error message. Traces keep error text only when its source marks it as an error message. A tool result carries the new `errorMessage` field for that; without it a failed tool call keeps its class, stage, sizes, name and times but no text. For Gemini CLI tools only the file, search and shell error types carry their message; any other type carries only its type name. A run error whose message is a raw response body, reply text or process output is marked `messageIsOutput`, and that text is saved only under full capture. Error messages kept below full capture are at most 512 characters. A provider's own error message can still quote part of a prompt.

## 0.7.49

- Show each approval card of a batched call with its own outcome, also after the chat is reloaded. A card from an older chat that cannot be matched to an item reads "Cancelled" only when that is certain, and "Done" otherwise.

- Support power and decimal rounding in live formulas and localized currency formatting for their results.

- Read legacy and nested API refusals consistently and preserve incident references from either format.

## 0.7.48

- Include the reserved-action marker in envelope validation errors for render receipt actions.

- A failed Claude result now reaches the host as an `error` event with the CLI's own text, so a spent plan limit no longer shows only as an exit code. When the CLI says when the limit resets, the run's error payload carries it as `resetsAtMs` (epoch milliseconds).

- Codex token usage now describes the reply it is attached to. A live chat reply counts all of its model calls, not only the last one, and also reports `lastCallInputTokens`, which the context-size notices use. A resumed one-shot Codex run can only report totals that include earlier replies; its `usage` event is marked `includesEarlierTurns`, the reply shows the figure labelled as such, and it is not added to other replies' counts.

- Always-on chats no longer report a model or reasoning effort the launched process never received. `live_chat_status` now carries `notApplied`: one entry per requested setting the launch could not apply, with the code `LIVE_CHAT_MODEL_NOT_APPLIED` or `LIVE_CHAT_EFFORT_NOT_APPLIED` and a reason. ACP runtimes select over their protocol and are unchanged.

- Route one-shot render receipts separately from interactive surface answers.

- A rendered visual is reported as drawn only when the renderer says so. Silence is no longer success.

  - The one-shot render tool now returns `renderStatus`: `drawn` or `table` (both `rendered: true`), `failed` (`rendered: false`), or `unconfirmed` as `{ delivered: true, renderStatus: 'unconfirmed' }` with no `rendered` field. The `confirmation` field is gone.
  - A surface asks for a receipt with `surfaceProperties.renderReceipt`; `A2uiSurfaceCard` answers with the reserved action `jini.surfaceMounted`. Surface content may not use that name.

  What hosts must change:

  - Branch on `renderStatus` instead of `!rendered`, which is also true for `unconfirmed`.
  - Bind `ChartDrawReportContext.Provider` (`@jini-ai/ui/charts/react`) as `surfaces.interactiveUi.DrawReportProvider` for `@jini-ai/chat`. Without it, a surface with registry components such as charts stays `unconfirmed`, because the card cannot tell a drawn chart from its data table.
  - Deliver the `jini.surfaceMounted` action to the actions route. Never turn it into a chat message.
  - A custom surface renderer stays `unconfirmed` until it sends the receipt (`buildRenderReceiptMessage`).

## 0.7.47

- The `live_chat_status` event of an awake live chat now carries the `model` and `effort` the CLI process launched with, so a host can show what was used.

## 0.7.44

- The chat shows the daemon's slow-run notice as a status that clears when output resumes or the run ends. A host that registers its own `slow_running` renderer keeps it. The notice no longer splits a sentence or resets the activity line.

## 0.7.20

- Add the `live_chat_status` agent event for "Always on" chats. Hosts that switch on event `type` should ignore types they do not know.

## 0.7.18

- Aligns the protocol peer version with the provider distribution. No wire changes.

## 0.7.17

- Version aligned with core for the provider-plugins bundle; no API change.

## 0.7.16

- Version aligned with core for the provider-plugins bundle; no API change.

## 0.7.15

- Version aligned with core for the provider-plugins bundle; no API change.

## 0.7.14

- Version-only release, kept in step with @jini-ai/core 0.7.14 so @jini-ai/provider-plugins 0.7.14 can declare a matching `^0.7.14` peer. No source changes since 0.7.13.

## 0.7.13

- Version-only release, kept in step with @jini-ai/core 0.7.13 so @jini-ai/provider-plugins 0.7.13 can declare a matching `^0.7.13` peer. No source changes since 0.7.12.

## 0.7.19

- Keep the wire contracts aligned with the provider distribution.

- Define delegated operation receipts that distinguish pending and denied operations from completed effects.

## 0.7.6

### Changes

- Simplify wire error metadata decoding and MCP UI resource validation.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Consolidate agent-handle, MCP-UI, and A2UI vocabulary under shared protocol and core contracts.
- Add the unknown-tool error contract and update schema integration for Zod 4 through its compatibility entry.

## 0.7.2

## 0.7.1

## 0.7.0

## 0.6.17

### Patch Changes

- Version bump only.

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
- 63bacc5: OpenTelemetry and Sentry observability adapters moved out of `@jini-ai/diagnostics` into the `observability-opentelemetry` and `observability-sentry` provider plugins of `@jini-ai/provider-plugins`. Removed: the `@jini-ai/diagnostics/observability/opentelemetry` and `/observability/sentry` subpaths and every `@opentelemetry/*` / `@sentry/node` dev and optional peer dependency. The OTel plugin accepts any OTLP/HTTP endpoint plus generic request headers. Packages bundled into plugin artifacts now ship their LICENSE file.

## 0.6.12

## 0.6.11

### Patch Changes

- Mid-run message relay for MCP-bridged engines (Codex, ACP, Antigravity): `registerMessageRelayRoutes` on `@jini-ai/daemon/http`; mid-run messages queue instead of interrupting, and recovery waits on an uncertain probe.

## 0.6.10

### Patch Changes

- 3fe4d14: Add optional delegated tool-result correlation metadata and the shared v1 marker codec. Existing wire payloads remain valid.

## 0.4.5 — 2026-10-22

- 2026-10-22: decodeApiError reads legacy and canonical error envelopes, flat server error message, agent-plugin usage events.

## 0.4.2 — 2026-10-08

- Host clean-up release: code the first host moved into Jini, plus the Jini clean-up (see the commit log).

## 0.4.1 — 2026-10-06

- `status` events carry an optional `sessionId` (agent CLI session/thread locator) so hosts can checkpoint before the terminal event.
- `@jini-ai/core` dep is `workspace:^`.

# @jini-ai/protocol

## 0.4.0 — 2026-10-02

### BREAKING

- Import primitive JSON/time types from core/primitives; the protocol no longer redeclares or re-exports its old JSON vocabulary.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Depend on `@jini-ai/core` for canonical JSON primitives. Wire payloads and all Zod schemas
  remain unchanged; error-details and run-context callers now import the shared types directly.
- BREAKING: Remove `JsonPrimitive`/`JsonValue` declarations and re-exports from protocol.
  Import JSON types from `@jini-ai/core/primitives` instead. No compatibility aliases.

- Reject resolved registry verification metadata unless verified is explicitly true, and clarify
  MCP content-array forwarding in the human-surface isolation rationale. Regression tests are
  written, not run (owner directive).

### Integration completion

- Complete the previously deferred `EventLog` conversion. The earlier pending note
  below describes the initial handoff and is superseded by this entry.
- BREAKING: `append({ runId, event, data }, { dedupeKey? }?)`,
  `replay({ runId, afterCursor })`, `listRunIds({})`, and `drop({ runId })` replace
  the mixed/positional port signatures. Add root-exported `EventLogAppendOptions`.
- The root remains the only JavaScript entry, with explicit universal runtime metadata.
  Update usage docs and add event-log type-contract and package-wide neutrality tests.
  No dependency or version changes; wire payloads remain unchanged.

### BREAKING

- Convert existing helpers to required argument objects: `createApiError({ code,
message }, optionalArgs)`, `createApiErrorResponse({ error })`,
  `isTerminalRunState({ state })`, `encodeRunContextRef({ payload })`, and
  `decodeRunContextRef({ contextRef })`. Names and wire payloads are unchanged;
  positional compatibility adapters are not provided.
- Convert `RegistryBackend` methods and `RegistryBackendFactory.create` to
  required objects, splitting list/search/resolve/publish options into the second
  object. See `API-CONVENTION.md` for migration shapes and consumer follow-ups.
  `EventLog` conversion remains pending because its source file belongs to an
  in-progress change by another worker.

## 0.1.2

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

## 0.1.1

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
