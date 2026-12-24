## 0.7.50

- Clearing the trace history asks once. `observability_clear_trace` now declares `confirmation: 'policy'`, and `applyApprovalPolicy` leaves `requiresConfirmation` off a `'policy'` tool when the host asks for its declared class, so its card replaces the executor's gate.

## 0.7.48

- The browser observability port now drops the oldest queued event when its queue is full, so the newest are kept, and `droppedCount()` reports how many were lost. Queued events are sent with `keepalive` when the page is hidden or unloaded; `dispose()` stops watching for that. A `true` from `reportError` means queued, and a later burst can still push that event out.

- Browser timings are now stored with the duration the page measured, not about 0 ms. Adds an optional `ObservabilityPort.recordFinished`, percentile and slowest-span reports over the SQLite trace file (`readTraceTimings`, `readSlowestTraces`, `trace-run.mjs --timings`), and two read-only assistant tools. `openDefaultLocalTrace` accepts `capture`. SQLite trace provider retention now trims the oldest rows of the whole file, not only those of its own app, scenario and commit, so an older commit can no longer force out the newest rows.

- `describeReportedError` now keeps a redacted tail of a failed program's stderr with its exit code and signal, and `ProgramFailure` carries `exitCode` and `signal`. A diagnostics export also redacts a log's tail before cutting it, so a secret split at the cut is no longer exported in part.

- Request spans join the trace named by a valid incoming `traceparent` header, and all-zero ids are rejected. `RequestTrackingOptions` takes an optional `traceparent`, and `traceIdsFromTraceparent` reads one. An incoming request is recorded even when its header says the caller did not sample it. The OpenTelemetry port now implements `recordFinished`, so finished work keeps its own start and end times and its named parent; its span ports take an optional `startTime` and `endTime`.

- Use the latest successful publish address for an origin when the publish history includes timestamps.

- Resolve live page checks within the recorded publish base path.

- Apply the site-relative path policy to redirects within a publish directory.

- Update HTML parsing and serialization to parse5 8.1.1.

- A `BEGIN PRIVATE KEY` line with no `END` line no longer masks everything after it. Only key-like content following the header is masked, so prose and code samples that mention the header keep their text. A block with an `END` line is masked as before.

- `createStreamingRedactor({ vendorKeys: true })` masks provider key shapes and private key blocks while still returning text during `push`, so a live reply can be cleaned of keys the host does not know. It can be combined with `exactSecrets`. `redactVendorKeys` is the batch form; the vendor key list now lives in core and `redactSecretShapes` uses it. For hosts: a run of 4096 or more key characters that contains a key prefix (for example a long base64 blob starting with `eyJ`) is masked live but not in the batch result; `maxHold` raises that limit.

- Timing reports, the slowest-span list and their examples now read the last 24 hours unless `since` is given (`since: 0` reads everything), use an index on span start times, and a report ranks at most the newest 200,000 rows, setting `truncated` when it left some out.

- The local trace can be emptied: `openAppTrace(...).clear({ before? })` removes all rows, or those from before a time, and returns the disk space while the app keeps writing. New assistant tool `observability_clear_trace`, which asks for approval before it runs; pass `clearTrace` to enable it.

## 0.7.47

- `readLogFileIncidents` reads the log tail back as parsed records, host fields included. A broken or half-written line is counted in `skipped` and never thrown.

- `@jini-ai/diagnostics/log-file` adds `createRotatingTextLogSink` for plain lines, with the same rotation, size limits and file permissions as the JSON sink. The JSON and incident sinks take `fields`, the host's own values, and store them redacted. `createPrivateKeyLineRedactor` is now also exported from `@jini-ai/core/redaction`.

## 0.7.45

- Restore facts that tool descriptions had lost: which tools accept a chat attachmentRef, that a missing observation is not evidence of absence, the failed-commit result shape, and how permanent deletion from Trash works.

## 0.7.44

- Restore everyday search words on the site evidence tool.

## 0.7.32

- Export `safeErrorSummary` for bounded, core-redacted summaries of thrown values and expose `redactedError` through both diagnostics entry points.

## 0.7.29

- Add the Node-only `@jini-ai/diagnostics/log-file` entry with a bounded log ring, a rotating redacted log file sink, a tail reader that spans rotated files, and one-call console log capture (#160).

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Align screenshot diagnostics with the desktop host.

- The Node `./web-evidence/page-body` entry gets `parse5` from Diagnostics dependencies.

# @jini-ai/diagnostics

## 0.7.6

### Changes

- Redact error events before export and isolate telemetry sink failures.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, Tovu→Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add page capture, live-URL inspection, DNS, server-log tools, and bounded redacted output retention.
- Skip undecodable tool-gap rows without consuming the result limit.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0

## 0.6.22

- Secret scrubbing: scheme names with no value are no longer treated as credentials; multi-word and prefixed labels are covered, Markdown code boundaries are kept.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.16

### Minor Changes

- Add a pure host-fact policy for outbound observability and require explicit export eligibility in
  Sentry and OpenTelemetry provider factory options. Denied runtimes retain local admission while
  Sentry events, spans, native crash uploads and OTLP trace/metric export stay off. Consent remains
  independent. Hosts must supply the policy decision; rebuild and replace installed provider artifacts.

  Migration: Hosts must now pass `exportEnabled: true` in provider factory options to permit export.

## 0.6.13

### Patch Changes

- 8395a5f: `combineObservabilityPorts`: a tracker whose `run()` throws (before or after its callback) or never calls it no longer blocks the application work or later scopes; the callback runs exactly once and its own result or error reaches the caller.
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- 4c95673: Redact selected error codes before export, invalidate stale product-analytics consent approvals,
  and share platform-neutral privacy validation between product analytics and visitor ingestion. Async product-analytics consent now
  requires `consentRevision`: without it a promised approval is dropped (fail closed); synchronous
  consent is unchanged. `combineObservabilityPorts` now wraps a
  single enabled adapter too, so its throws never reach the caller.
- 0b413ae: PROTOTYPE (cloud/observability-1025, not for release): `ObservabilityPort` gains `trackOperation` (feature-level unit of work) and `reportError` (incident report, adapter-redacted). Breaking for hand-written port implementations: both methods are required. Noop stays zero-allocation; `combineObservabilityPorts` fans out to several enabled adapters (none → noop; one or more → each adapter isolated); `describeReportedError` gives error-tracker adapters a redacted, capped type/message/stack.
- 803a949: Observability vendor adapters as provider subpaths: `@jini-ai/diagnostics/observability/opentelemetry` (moved from the first host's core) and `@jini-ai/diagnostics/observability/sentry`, each returning `{ port, dispose }` with optional peer SDKs. Review fixes: attribute strings and `Error.name` redacted and capped; fan-out isolates each adapter's tracker creation and end; Sentry root operations start fresh traces and never call `NodeClient#init()` or channel injection. `withToolCallObservability` exports a fixed label for unregistered tool ids and adds `user.id` (pseudonymous principal).
- 63bacc5: OpenTelemetry and Sentry observability adapters moved out of `@jini-ai/diagnostics` into the `observability-opentelemetry` and `observability-sentry` provider plugins of `@jini-ai/provider-plugins`. Removed: the `@jini-ai/diagnostics/observability/opentelemetry` and `/observability/sentry` subpaths and every `@opentelemetry/*` / `@sentry/node` dev and optional peer dependency. The OTel plugin accepts any OTLP/HTTP endpoint plus generic request headers. Packages bundled into plugin artifacts now ship their LICENSE file.
- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [4c95673]
- Updated dependencies [6ecbdb2]
- Updated dependencies [af776cd]
- Updated dependencies [63bacc5]
- Updated dependencies [212cf50]
  - @jini-ai/core@0.6.13
  - @jini-ai/analytics@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Tool inputs apply a sole near-miss and declared input aliases; plugin-load outcomes are reported; `web_fetch` reads SVG/JS as text; `content_read` suggests its resource first; the browser falls back to system Chrome.
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.5.4 — 2026-10-22

- 2026-10-22: Security queue fixes, complexity refactors, coverage.

## 0.5.3 — 2026-10-15

- The public-page browser capture uses a fixed 1,000,000-char raw-HTML cap instead of `maxChars * 4` (0625844e), so a large style head no longer eats the readable-text budget; `maxChars` still caps the text.

## 0.5.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.5.0).

## 0.5.0 — 2026-10-05

### BREAKING (for hosts that implement the observability ports themselves)

- `ObservabilityPort` gains `trackDbQuery`, `trackOutboundCall` and `trackAgentRun`; `TraceSpanPort` gains `addEvent`, and `setStatus` takes an optional `description`; `TracerPort.startSpan` takes `kind: 'server' | 'client' | 'internal'` and an optional `{ parent }`. Ports built with `createObservabilityPort`/`createOtelObservabilityPort` or the no-op port need no change. `RequestTracker.run` is optional, so request trackers written before scoping still satisfy the port.

### Added

- DB, outbound and agent-run signals: `instrumentStorageKernel` (in place, via a Kysely capture plugin; no SQL text crosses the port), `trackHttpClient`, and `trackFetch` (one outbound span per call of any fetch-shaped function; identity for the no-op port). The OTel adapter redacts: outbound URLs keep scheme/host/port only, inbound targets drop the query and blank secret shapes, errors are exported by type only.
- `isNoopObservabilityPort` and shared frozen no-op trackers, so decorators skip wrapping when observability is off.
- New `./observability/node` entry with `createAsyncLocalSpanScope` (`SpanScopePort` on `AsyncLocalStorage`); without a span scope every span is a root.

### Fixed

- The OTel adapter's `trackRequest` records the `requestId` option as the `http.request.id` span attribute (it was ignored) and returns it on the tracker.
- Internal `@jini-ai/core` dependency is a caret range (`workspace:^`) instead of an exact pin.

## 0.4.0 — 2026-10-02

### BREAKING

- Observability clocks and conservative secret patterns come from core; evidence copy is neutral and adapters remain isolated.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- The OTel adapter's `trackRequest` now honors `{ requestId }`: the id is recorded as the `http.request.id` span attribute and returned on the tracker. It was previously dropped.
- **BREAKING:** Remove local `ClockPort`/`DiagnosticsClockPort`; all clocks use `Clock.nowMs()` from `@jini-ai/core/primitives`. Add core as a package dependency.
- Share the eleven byte-pinned credential patterns with core while retaining all redaction/scanner export names and diagnostics-specific policy. Bundle text and JSON redaction also mask standalone provider credential shapes; ordinary IDs, hashes and paths stay readable.
- Off-origin evidence copy now says "the inspected origin".

- **BREAKING:** All 12 existing root functions now take a required-argument object and, when applicable, a separate optional-settings object. Filesystem, clock, machine snapshot and archive creation use injected ports. `createNodeDiagnosticsPorts({})` supplies the Node/JSZip adapter. Previous positional signatures have no compatibility wrappers; export names and the package version remain unchanged.
- Complete publication metadata for `./redaction/secrets-only`, `./observability`, `./web-evidence`, `./web-evidence/playwright` and `./domain-dns`, with per-entry runtime declarations. The first three subpaths are universal; the root, browser adapter and DNS checks require Node. Existing exports are retained.
- Add current API migration documentation and package-wide source-neutrality and export/barrel contract tests. Application-key redaction rules, telemetry SDK adapters, authorization and transport policy remain caller-owned. The earlier integration step required no new dependency; shared kernel adoption above adds core.

- Add secret-only redaction, explicitly configured observability, bounded browser evidence with an optional Playwright subpath, and public DNS/TLS checks. New APIs use required-argument and optional-argument objects with injected ports; existing root exports and version stay unchanged.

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
