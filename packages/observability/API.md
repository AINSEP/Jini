# Observability API and migration

Public standalone functions and factories accept a required-argument object followed, when needed, by an optional-settings object. Tracker methods follow the same required/optional object rule. Redaction export names are retained; the clock types now come from `@jini-ai/core/primitives`. The previous positional signatures have no compatibility wrappers.

## Report-safe error summaries

Import `safeErrorSummary` and `redactedError` from either
`@jini-ai/observability/support-bundle` or `@jini-ai/observability`.

```ts
const { code, message, truncated } = safeErrorSummary(
  { error },
  { maxLength: 512, exactSecrets: [credential] },
);
```

The summary applies the conservative `@jini-ai/core/redaction` policy, including
any supplied `exactSecrets` and `extraPatterns`, before capping the message.
`maxLength` defaults to 1024 UTF-16 code units and accepts any nonnegative safe
integer. Invalid limits use the default.

A code comes from the thrown value's own data property `code` when it contains
1 to 64 ASCII characters, starts with a letter, uses only letters, digits,
underscores, periods, or hyphens, and survives redaction unchanged. Fallbacks
are `AGGREGATE_ERROR`, `ERROR`, `THROWN_NULL`, and `THROWN_<TYPEOF>` (for
example, `THROWN_STRING`, `THROWN_OBJECT`, or `THROWN_UNDEFINED`).

The message includes string-valued own `message` fields, primitive values,
and up to 32 total values across the original error, its causes, and aggregate
members. It omits stacks and unrelated object fields and skips accessors and
custom serialization hooks. A cycle contributes a fixed marker. The
`truncated` flag indicates a length cut, a traversal limit, or a failure that
forced the function to discard the message. Supply known credentials through
`exactSecrets` when they have no recognizable shape.

Use `redactedError` when an existing consumer needs an `Error` with its
message and stack redacted. It can return the original error if those fields
already pass redaction. `describeReportedError` uses the provider's
secret-only policy and retains its existing grouping labels and stack frames.

## Root text and memory API

`redactText({ text }, options)` and `maskLocalPaths({ text }, { keepRoots }?)` remain available, along with `RedactionOptions`. Process memory consumers use `aggregateProcessMemory`, `createMemoryGrowthDetector`, `ProcessMemoryReading`, `MemoryKindSummary`, and `MemoryGrowthWarning`. With `judgeHeap: true` the detector also warns of a growing JavaScript heap (`HeapGrowthWarning`, `reason: 'heap-growth'`).

The unused support ZIP, log collection, manifest, download constants, and request-hook APIs were retired. See [w2-117](../../development/cut-log/w2-117.md) for behavior descriptions and restoration commands. JSON redaction remains internal for the shared redactor and its tests.

## New subpaths

| Subpath | Runtime | Public behavior |
|---|---|---|
| `redaction/secrets-only` | universal | `redactSecretShapes({ text, policy })`; also exports `SECRET_PATTERNS`, `PEM_PATTERN_NAME` and policy/rule types. The policy redactor preserves paths and ordinary error prose. Use `redactPageMessage` and `pageMessageRedactorSource` for untrusted page messages. |
| `observability` | universal | Telemetry configuration, provider fanout, span ports, instrumentation, and the no-op tracker. |
| `observability/tool-registrations` | universal | `contributeObservabilityTools({}, options = {})` and `createObservabilityAgentToolCatalog({})`: the `observability_run_self_test` contributor over the host's injected `runSelfTest` (e.g. `createObservabilityServer(...).selfTest`), gated by `system.write`. It saves a made-up error locally, reads it back and checks masking; nothing is sent outside. Also the read-only `observability_read_timings` and `observability_read_slowest` over an injected `traceTimings` reader, gated by `system.read`. |
| `server-logs/tool-registrations` | universal | `contributeServerLogsTools({ serverLogs }, options = {})`: the read-only `system_read_server_logs` contributor, gated by `system.read`; reads `deps.serverLogs` when given, else the host-bound `serverLogs` source. |
| `web-evidence` | universal | Bounded observation collector, same-origin helpers, the own-site path guard (`resolveSameOriginPath` with an injected pathname policy), the bounded body reader, the cookie-shape projection, browser/origin/policy ports and browser-serialized DOM structure capture. DOM capture itself runs in a page. |
| `web-evidence/page-body` | node | Opt-in HTML/text/find projection via `readPageBodyOptions({ input }, optional = {})` and `shapePageBody({ body }, options = {})`. Exports `DEFAULT_MAX_BODY_BYTES` (20,000), `MAX_MAX_BODY_BYTES` (1,000,000), `PageBodyOptions` and `ShapedPageBody`. Requires the host to install `parse5@7.3.0`; the universal evidence entry does not load this leaf. |
| `web-evidence/playwright` | node | Optional adapter opened with `openPlaywrightSiteEvidenceBrowser({}, options)`. Core evidence imports never load Playwright. |
| `domain-dns` | node | Hostname validators, record types, `DomainDnsInputError` and `createDomainDnsChecks(deps)`, over injected authorization, resolver, TLS and expected-host ports. |
| `local-text` | node | `redactLocalText({ text }, { homeDir, platformPath })`: the shared redactor plus the literal home directory masked as `~`; a filesystem-root home masks nothing. |
| `console-tee` | node | `installConsoleTee({ buffer }, { target, source, redact, onFailure })` and `createRedactedOutputSink({ sink, redact }, limits)`: redact-then-capture for console output and child-process streams, over a structural `ConsoleTeeBuffer` port. A failing redactor emits fixed placeholder text; a failing buffer never stops the original console call. |
| `log-file` | node | `createLogBuffer(options)`, `createRotatingLogFileSink({ filePath }, options)`, `readLogFileTail({ filePath }, options)` and `installConsoleLogFile({ filePath }, options)`. See [local log capture](README.md#local-log-capture) for limits and lifecycle. |

```ts
import { redactSecretShapes } from '@jini-ai/observability/redaction/secrets-only';
import { resolveObservabilityConfig, createNoopObservabilityPort } from '@jini-ai/observability';
const safeError = redactSecretShapes({ text: 'password=example-secret', policy: {} });
const config = resolveObservabilityConfig(
  { serviceName: 'example-service', tracerName: 'example-http' },
  { endpoint: 'https://collector.example.com' },
);
const disabledTracking = createNoopObservabilityPort({});
```

Application credential formats belong in required `policy.additionalRules`; rule replacements receive `{ match }` and must be idempotent. Secret-only redaction and the root text redactor intentionally retain different policies. Telemetry configuration never reads environment variables. Hosts assemble providers and own inbound request IDs and completed-request logging.

`collectPageEvidence({ workspaceId, originRegistry, openBrowser, observationPolicy, paths }, options)` requires the host's redaction policy. `options` may supply clock, consent selector and accessibility settings. The origin port takes `{ workspaceId }`, the browser factory takes `{}`, and browser methods take `observe(request, options)` and `close({})`. Same-origin helpers take `{ raw }`, `{ origin }`, `{ baseUrl, path }` and `{ baseUrl, candidateUrl }`. `collectPageStructure(limits)` takes an object of required bounds and runs inside the browser; its body must stay self-contained for serialization.

`openPlaywrightSiteEvidenceBrowser({}, { moduleLoader, launchOptions })` accepts a structural loader port. With no loader it dynamically loads the host's optional `playwright` installation; missing library or browser yields an availability result. This package adds no Playwright dependency and performs no browser installation.

`readPublicDomain({ value, errorPrefix })` and `readPublicDnsName({ value, errorPrefix })` validate before network effects. `createDomainDnsChecks({ authorize, resolver, listExpectedHosts, probeTls })` returns `lookupDns({ domain }, { types }?)`, `checkDns({ domain }, { expectedHost }?)` and `tlsStatus({ domain })`. Transport adapters must enforce public-only egress. CMS registration, HTTP middleware, permission names and environment configuration remain host adapters.

## Verification status

This integration pass did not run tests, typechecks, builds or packing, per owner directive. The repository's `integration-diagnostics-report.md` records exact deferred commands and the application rewire ledger. There are no new dependencies or lockfile requirements.

## Shared clock and redaction contracts

Import `Clock` from `@jini-ai/core/primitives`; `ClockPort` and `DiagnosticsClockPort` are removed. Evidence collection uses `clock.nowMs()` without an empty argument. Hosts own inbound request correlation and completed-request logging.

`redactSecretShapes` and `redactText` retain their argument and result shapes. `SECRET_PATTERNS` and `PEM_PATTERN_NAME` remain available from `./redaction/secrets-only` as the existing scanner vocabulary backed by core's `SECRET_SHAPE_PATTERNS`. All eleven regex sources remain unchanged. Diagnostics imports the catalog only, preserving its own replacement and disclosure policies; it never calls core `redactSecrets`. Text redaction also catches the eleven standalone credential formats, while identifiers, hashes, paths and model names remain readable.

Off-origin redirect messages identify "the inspected origin"; the origin boundary and discarded-content behavior are unchanged.

## Tracker facade

`createTracker` from `@jini-ai/observability/node` composes optional existing
`ProductAnalyticsPort` and `ObservabilityPort` providers. `createNoopTracker` is available from
the universal `observability` entry; the `Tracker` contract types live in
`@jini-ai/core/contracts/site/diagnostics-observability`. Supply analytics after the existing
consent guard and site attribution have been applied; the facade does not apply them twice.

```ts
const tracker = createTracker({ productAnalytics, observability }, { warn });
tracker.capture({ name: "post_created", userId }, { properties });
tracker.error({ error }, { context: { route: "/posts/:id" } });
const result = await tracker.trace({ name: "deploy", run: async (span) => {
  const result = await deploy();
  span.setOutcome({ outcome: "published", failed: false });
  return result;
} }, { attributes: { target: "production" } });
tracker.metric({ name: "publish.duration", value: 150 }, { kind: "histogram", unit: "ms" });
tracker.metric({ name: "queue.size", value: 3 }); // gauge by default
```

Missing providers are inert. Provider faults are contained and emit one fixed warning per
facade; provider error text is never logged. Callback failures still reject with the original
application error, reported through the existing redaction/deduplication owner. Deduplication is
scoped to a tracker instance and request/trace occurrence, and starts only after at least one
provider accepts the report. Failed/noop delivery remains retryable; unscoped calls are independent.
The optional second `trace` argument selects the existing lifecycle: `{ request: { method, path,
requestId? } }`, `{ agent: { runId, conversationId?, agentName? } }`, or operation attributes.
Overloads give each callback its corresponding typed `setOutcome` payload. The facade ends
the lifecycle after the callback settles; its first explicit outcome wins unless the callback
throws, which overrides success with failure. Canceled, interrupted and explicit failure
outcomes keep their own labels.


`capture` keeps the analytics port's required `userId`: consent and pseudonymous identity remain
owned by that port. Event `properties` belong to the optional second object. `error` takes the
error in the required object and its optional `context` in the second. Old positional signatures
have no aliases or compatibility wrappers.

`metric({ name, value }, { kind?, unit?, attributes? })` fans out through `ObservabilityPort.metric`.
Kinds are `counter` (increments), `gauge` (latest value, the default), and `histogram` (distribution).
Names, units and attribute keys/values must be fixed, low-cardinality labels; never pass user text.
Missing providers and no-op helpers discard measurements. Throwing/rejecting providers are isolated.
The diagnostic test probe sends a counter and includes a `metric` receipt only when that
provider declares `supportsMetric: true`; callable noop methods do not imply acceptance.

The OpenTelemetry provider plugin lazily starts a private SDK meter on the first finite measurement.
It exports OTLP/HTTP JSON to the configured collector base plus `/v1/metrics`, independently of a
`tracesEndpoint` override. Direct adapter callers use the trace URL with `/v1/traces`
replaced by `/v1/metrics` unless they supply the shared collector base in `options.endpoint`;
a custom trace-only path falls back to `/v1/metrics` at the same origin.
Headers/auth, service identity and resource attribution are shared with tracing; no environment
credentials or global meter registration are used. Export happens every 60 seconds and at disposal,
with a 30-second export timeout; disposal stops both pipelines. `metricReaders` replaces the default
metrics exporter for tests (including `[]` to suppress export). Non-finite values and metric
names longer than 255 characters are ignored. Attributes admit at most 64 bounded label keys;
operation/metric string values retain the 256-character redaction cap. OTel spans also enforce
64 attributes and 1,024-character string values at the SDK boundary. Request targets prefer
route templates; unmatched paths strip query/fragment and replace id/email/token-like segments.
The shared helper takes `redactRequestTarget({ path }, { routePattern? })`.
Sentry inherits the no-op measurement method: its configured adapter owns errors and traces.
PostHog only registers product analytics, so metrics are no-ops for that plugin; measurements are
never recast as product events and do not bypass the existing analytics consent owner.


### Outbound observability eligibility

`observabilityExportAllowed(facts, options = {})` is the pure decision shared by hosts. Facts are
`forceEnable`, `development`, `packagedDesktop` and `deployedProduction` (optional booleans).
An explicit debugging override wins; otherwise development denies, a packaged desktop or deployed
production allows, and missing evidence denies. This decides eligibility only and never grants consent.
Hosts interpret environment/packaging facts and pass the resulting boolean as the observability
provider factory's `exportEnabled` option. Labels, DSNs and release strings are not launch evidence.

`readPageBodyOptions` validates `find`, `textOnly` and `maxBytes` in that order and retains omitted option keys as `undefined`. `shapePageBody` retains raw byte clipping, while visible text and find snippets clip at UTF-8 boundaries. Find offsets are UTF-16 positions, counts cover the full shaped source, and at most 20 snippets share the byte budget. HTML traversal omits script, style, noscript and template subtrees and remains iterative for deeply nested input.

## Page messages

Embed only the fixed expression returned by `pageMessageRedactorSource()` in a nonce-approved script. Pass text as data at event time. Never stringify a thrown object. Validate the sender and event on receipt, then call `redactPageMessage({ text, limit: 500 })` again on the host before logging or displaying the result. A page can bypass its own redactor.

The limit must be a nonnegative safe integer. Both sides scan at most 4,096 UTF-16 code units and cap output at the smaller of the limit and 4,096. Messages may lose surrounding prose, especially after headers, data URLs or unclosed quotes. Keep trusted stack coordinates separate from the message.
