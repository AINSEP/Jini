# @jini-ai/http-kit

## 0.7.71

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

- Record failures as they happened.

  - A request can say that it failed after a good status, or that an error status was expected, and can give its own outcome label.
  - A provider attempt that the run got past is saved as recovered.
  - A reported program failure keeps its exit code, signal and redacted stderr, and the SQLite trace saves them.
  - Cancelled work is no longer also reported as an error.
  - A resumed run records its new attempt as a trace linked to the first, and run events name the request that started the run.
  - The browser port announces lost events again when the batch that announced them was not accepted.
  - The SQLite log store counts and reports a record it cannot store instead of throwing, and keeps the first error when a rollback also fails.

## 0.7.70

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Negotiate Brotli and gzip for generated no-store HTML in the Node bridge.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Preserve underlying read, parsing and validation failures without changing public messages. Reserve room for cause codes and locations when recording long stacks.

- Allow hosts to mark a request as failed while preserving its HTTP response code through browser and server tracking.

- Keep the index document out of precompressed asset negotiation.

- Keep request-specific incident storage in Node hosts and share accepted receipts across HTTP and telemetry callbacks.

## 0.7.65

- Add the `@jini-ai/http-kit/async-route` subpath, so a host can import `asyncRoute` without loading the rest of the toolkit.

- Serve built HTML from a precompressed sibling again when the host supplies `openCompressed`. HTML stays `no-store`.

## 0.7.62

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

- Local access takes new host options: `requireLoopbackPeer`, `refuseOriginPaths`, `caseInsensitiveAuthority`, `credentialExemptRoutes`, `jsonBodyPolicy.exemptRoutes` and `requiredRoutes`, `refusalCodes` and `refusalBody`, and exports `hasLocalAccessShellCookie`. Defaults are unchanged. Two refusal codes are added: `ORIGIN_FORBIDDEN` and `PEER_NOT_LOOPBACK`.

- Drain a large server-sent event backlog in linear time.

## 0.7.58

- Opt in to build-manifest caching and negotiated precompressed copies when serving an admitted file with `sendFileResponse`. HTML and files without a matching build hash use `no-store`.

- Leave the error reference out of a message when no incident was recorded, instead of quoting the all-zero placeholder.

- Add an opt-in reader for active trusted plugin pages that declare host navigation metadata.

- Export the request headers the bearer gate recognizes as reverse-proxy forwarding metadata.

- Handle socket errors on refused upgrade requests.

## 0.7.55

- Allow file responses to opt into immutable caching for content-hashed build assets and serve admitted Brotli or gzip variants when the client supports them. HTML stays uncached.

## 0.7.51

- A route whose credential is `mcp-bearer` is no longer admitted by the launcher header alone; the normal bearer check applies. A throwing `admitOpaqueAsset`, `credentialForRequest` or `isUpload` callback now refuses the request with HTTP 500 and the new `CALLBACK_FAILED` code instead of escaping the listener. A throwing `onLauncherRequest` callback is now logged and the admitted request continues. `admitOpaqueAsset` now also receives `fetchSite`. A replacement path from `admitOpaqueAsset` that contains dot segments, plain or encoded, is no longer used.

- Require the launch bearer on routes classified as bearer-only even in Open mode or when public pages and opaque assets are enabled.

- Refuse an invalid local access policy when a security flag is set to a value other than a boolean.

- Configure the shell cookie path and clear the cookie with the same scope used to set it.

- Require a kernel-reported loopback peer and no forwarding headers for access without credentials in Open mode or through public pages and opaque assets. Direct policy callers must supply the socket peer address. Signing in or using the current launch token still works.

- Provide an opt-in JSON content-type policy based on request framing, with exact route exemptions.

- Allow a dedicated launcher credential header and report verified launcher requests to hosts after removing the header.

- Allow hosts to admit and rewrite opaque-origin asset GET requests through an opt-in callback.

- Apply the same pathname checks to an opaque asset request before calling the host and to any replacement path the host returns.

- Let hosts opt in to public non-API GETs, including top-level document links from other sites.

- A page's own telemetry posts no longer fill the trace file. A successful post to the telemetry ingress that takes 50 ms or less leaves no request row and is not exported. A failed or slow one is still recorded. The ingress marks its own answer with the `x-jini-quiet-request` response header, so this works wherever a host mounts it, as long as the host passes response headers on.

- The browser measurement ingress and the timing routes are marked deprecated in favour of `@jini-ai/observability/routes`. Their behaviour is unchanged.

- A request span can carry its database work: how many calls and how long they took (`db.query_count`, `db.query_time_ms`). A host that measures them passes them when the request ends, or calls `markRequestDatabaseWork` with the tracking middleware. Slow requests and a trace's steps show "Database calls" and "Database time" when present, and the export sends the two numbers.

## 0.7.48

- Browser timings are now stored with the duration the page measured, not about 0 ms. Adds an optional `ObservabilityPort.recordFinished`, percentile and slowest-span reports over the SQLite trace file (`readTraceTimings`, `readSlowestTraces`, `trace-run.mjs --timings`), and two read-only assistant tools. `openDefaultLocalTrace` accepts `capture`. SQLite trace provider retention now trims the oldest rows of the whole file, not only those of its own app, scenario and commit, so an older commit can no longer force out the newest rows.

- Request spans join the trace named by a valid incoming `traceparent` header, and all-zero ids are rejected. `RequestTrackingOptions` takes an optional `traceparent`, and `traceIdsFromTraceparent` reads one. An incoming request is recorded even when its header says the caller did not sample it. The OpenTelemetry port now implements `recordFinished`, so finished work keeps its own start and end times and its named parent; its span ports take an optional `startTime` and `endTime`.

- `createBrowserObservabilityHandler` serves the browser observability ingress from a plain `node:http` server, with the same validation, origin guard, body limit and receipts as the Express route.

## 0.7.47

- The close-live-chat route also takes `chatIds`, `principalId` or `everyone: true`. Closing another person's chats is refused unless the host supplies `canCloseOthers`. A `principalId` in the body is now read, where it used to be ignored. `@jini-ai/daemon` exports `toLegacyWarmPeerRecord` for hosts that keep the older peer-turn record shape.

- Looking up an installed plugin no longer reads every superseded revision on disk. A plugin with a readable shipped copy has only that copy indexed, and a plugin page file reads only the plugin it belongs to. A host that builds `findTrustedPluginPackages` itself should forward the new optional `pluginId`; passing the lifecycle's function through already does.

- Plugin pages can opt into versioned page-file addresses with `versionedAssets`, served with an immutable private cache header. A request naming a revision other than the active one is refused.

## 0.7.45

- Add `build-identity` entry points so a host can warn a person whose open tab runs older code than the server: an uncached route in `@jini-ai/http-kit/build-identity`, and `StaleBuildNotice` / `useBuildIdentity` in `@jini-ai/ui/build-identity`.

- With `preserveHostErrorRouting`, a host `onError` that rethrows the error it was given no longer gets it recorded twice: the host's Express handler owns it. An error that `onError` replaced is still recorded.

## 0.7.29

- Add opt-in `opaqueOrigin: "bearer-only"` to local-access for sandboxed previews that send `Origin: null`. These requests require a valid bearer token and still go through the Host, JSON and Sec-Fetch-Site checks. The default is `"refuse"` (#159).

## 0.7.20

- Add `defineCloseLiveChatRoute` for closing an "Always on" chat.

- Require the host's Express 4 or 5 for the default route helper. Do not install a separate copy.

## 0.7.6

### Changes

- Route unexpected HTTP and streaming failures through safe, structured error responses.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add request-context, reply, raw-route, and error-reporter support for reusable JSON route specifications.
- Merge Vary headers across middleware and route responses and omit bodies for 204, 205, and 304 responses.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2
- @jini-ai/platform@0.7.2
- @jini-ai/protocol@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/platform@0.7.1
  - @jini-ai/protocol@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0
  - @jini-ai/protocol@0.7.0

## 0.6.22

- The internal error response says in plain words what happened instead of "an internal error occurred".

## 0.6.19

- Tests: the route adapter's app fixture is a real `express()` app typed as `Express`, replacing the `app as any` casts.
- Extend the exception-log class guard to core, CMS, agent runtime, MCP, DB, chat, plugins and UI, including JSX and structured logs; reject caught values aliased to `message`.

- Redact exception logs with the shared core redactor while preserving correlation IDs and error codes.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.16

### Patch Changes

- Remove the GitHub Copilot CLI agent: its def, `createCopilotStreamHandler`/`CopilotStreamEvent`,
  account model discovery and the `@github/copilot-sdk` optional peer, the MCP installer's `copilot`
  slug, and its icon. A saved `copilot` agent id no longer resolves (`getAgentDef` returns `null`).
  CopilotKit/AG-UI is unrelated and unchanged.

  Drop peers no runtime entry loads: `express` from core and http-kit (type-only imports; type
  consumers keep `@types/express`), `vue` from ui-kit, `react-dom` from vibecoding.

## 0.6.13

### Patch Changes

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [cbce255]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13
  - @jini-ai/protocol@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12
- @jini-ai/protocol@0.6.12

## 0.6.11

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11
  - @jini-ai/protocol@0.6.11

## 0.6.10

### Patch Changes

- 8ff5653: Add the attachment upload capability: `POST`/`DELETE /api/attachments` plus a disk-backed store.

  Composer file and image uploads were something every host had to build for itself. Getting it _working_
  is easy; getting it right is not, and the parts that are easy to skip are the parts that matter — a
  renderer must never learn a filesystem path, a claimed file must be provably the same file that was
  uploaded, and the bytes must be gone when the run ends. This is that whole capability, extracted from a
  working host implementation rather than designed fresh.

  `createDiskAttachmentStore({ uploadDirectory, ... })` satisfies the `AttachmentStore` port with every
  quota defaulted (10 files / 50 MB per message, 100 files / 200 MB per store, one-hour retention).
  `registerAttachmentRoutes(app, { store }, adapter)` mounts the two routes, with a per-registration
  concurrent-upload limit, a streaming byte cap, and the same-origin guard on by default.

  What the store guarantees, all of it re-derived server-side and none of it taken from the client:

  - the wire `path` is an opaque `attachment:<uuid>` capability, never a filesystem path — `claim()` is
    what exchanges one for a real path, and only once per attachment;
  - `kind` is sniffed from the leading bytes (`detectAttachmentKind`), so a renderer cannot decide whether
    its upload reaches the agent as an image;
  - the display name is a sanitized basename; the _stored_ name is a fresh UUID;
  - `claim()` re-verifies `dev`/`ino`/`size` and `realpath` against what registration recorded, so neither
    the file nor a parent directory can be swapped for a symlink in between;
  - quota decisions happen with no `await` between the check and the commit, so concurrent uploads cannot
    both reserve the last slot;
  - the upload directory is emptied on construction — files from an interrupted previous process cannot be
    authenticated, so they are not adopted.

  Run-lifecycle wiring stays host-owned, matching `createRunScopedContextStore`'s precedent: a host calls
  `store.claim(...)` in its own `onRunStarted`, threads the result into `AgentExecutor.run()`'s existing
  `imagePaths`/`extraAllowedDirs`/`uploadRoot`, and calls `store.cleanupRun(runId)` in a `finally`. The
  module doc carries that ~10-line pattern. There is no generic run hook to auto-wire into, and inventing
  one here would be worse than documenting the ten lines.

  Two things found while extracting, both now handled rather than inherited:

  - **A body parser silently eats uploads.** The route streams the raw request, so an app-wide
    `express.json()` — which `compose-jini-kernel` mounts for every daemon — consumes the body of any
    upload whose content type it claims. Dropping a `.json` file was enough to trigger it, and it surfaced
    as the useless "attachment is empty". The route now detects an already-drained stream and reports it as
    the host misconfiguration it is.
  - **Two redundant integrity checks that could never fire.** A `path.relative` containment test sitting
    behind a `dirname(filePath) === batchDirectory` check added nothing (parent-directory equality is
    strictly stronger and implies containment), and an `isSymbolicLink()` check behind `!isFile()` on an
    `lstat` result can never be the deciding one, since `lstat` reports exactly one file type. Both were
    removed with the reasoning recorded inline. The accepted-input set is unchanged; the integrity decision
    itself moved into a pure, exported `isUnchangedAttachment` so each condition — including a device
    change, which no filesystem test can stage — is directly verifiable.

- 601fad5: Removed the `agui-stream` run-stream route: `RUN_STREAM_ROUTE_PATH`, `registerRunStreamRoute`, and
  `handleRunStreamRequest` are no longer exported, and the route no longer mounts.

  The route was named `agui-stream` from when Jini's own run-event protocol was mistakenly branded as
  AG-UI; the TypeScript symbols were renamed to `GenUi` on 2026-07-27, but the URL was deliberately left
  un-renamed on the assumption it was a wire contract an already-deployed client might be calling. A
  2026-08-18 audit found zero callers anywhere — no client in this repo or in the first host ever requested it,
  `examples/reference-web`'s daemon only registered the route without anything ever calling it, and
  `@jini-ai/http-kit` has never been published to npm, so no external integrator could depend on it either.
  Rather than carry a dead, confusingly-named route indefinitely, it was removed outright.

  `@jini-ai/agentic`'s `gen-ui` module (`createGenUiEncoder` and the six `GenUi*` event types) is
  unaffected — it remains part of that package's public surface independent of this route.

- 4f52784: Publish a route manifest so a reverse proxy stops hand-copying path strings.

  A host proxying a Jini daemon in another process needs that daemon's route list to forward anything,
  and with no published inventory the only way to build one was to copy path strings by hand. A
  hand-copied list falls behind the moment a family gains a route — which has already happened in a real
  consumer, whose proxy shipped without `GET /api/runs` and left the daemon's list endpoint 404-ing at
  the host's own router.

  `JINI_ROUTE_MANIFEST`, `routeFamilyManifest(family)`, and `manifestRoutesForFamilies(families)` expose
  `{method, path}` per feature family as inert data, readable without mounting anything.

  The manifest declares **no method or path literals** — every entry is derived from the same
  `JsonRouteSpec` constant the family's `register*Routes` mounts, so a path change moves the manifest with
  it. A paired test mounts each declared family's real registrar and asserts the manifest matches, so the
  one remaining failure mode (a family gains a route nobody lists) fails a test instead of a consumer.

  That test earned its keep immediately: it found that the `runs` family mounts a spec-less streaming
  route, `/api/runs/:runId/events`, that a hand-copied proxy list could easily miss. `RUN_EVENTS_ROUTE_PATH`
  is now exported so it never has to be restated as a literal.

  Scope is honest: the manifest covers the families a sidecar consumer proxies, not all 19 the package can
  mount. `routeFamilyManifest` returns `undefined` for an undeclared family rather than an empty array, so
  "not described here" is never mistaken for "has no routes".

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

- 8ff5653: `GET /api/tools/:id` answers 404 for an unknown tool id, not 400.

  `toolCatalogDescribeRoute` (the route `@jini-ai/mcp`'s `describe_tool` proxies) reported a
  well-formed request naming a nonexistent catalog entry as `VALIDATION_FAILED` / **400**, because its
  `handle` reached for the same `validationError` helper its `parse` step uses — where 400 genuinely is
  correct. The result was that a caller could not tell "you sent a malformed request" apart from "that
  tool does not exist", which are the two things a status code is supposed to separate.

  The three sibling route families in this package with the identical "the referenced resource isn't
  there" case — `memory.ts`'s `memory not found`, `routines.ts`'s `routine not found`, and `media.ts`'s
  `media task not found` — all already answered 404. This was the one family out of step, so this is a
  behavior correction toward an existing in-package convention rather than a new one.

  Now `NOT_FOUND` / **404**, with the message unchanged (`no catalog entry for tool id "<id>"`).
  `parse` failures on this route — a missing `:id` path segment — are still 400.

  **Behavior change for callers**, hence the minor bump: anything that branched on 400 to detect an
  unknown tool id must branch on 404 instead. Client code that only distinguishes success from failure
  is unaffected. A wire-level test now pins the observed status code for the not-found case, the
  malformed case, and the cross-origin case, so the two cannot silently converge again.

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [3fe4d14]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10
  - @jini-ai/protocol@0.6.10

## 0.4.3 — 2026-10-22

- 2026-10-22: Completed-request logging off by default (one compact line when enabled), coverage.

## 0.4.2 — 2026-10-14

- Express 5 accepted: the optional `express` peer is now `^4.21.0 || ^5.0.0` (1442d875), so an Express 5 host no longer hits ERESOLVE.

## 0.4.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.0).

## 0.4.0 — 2026-10-02

### BREAKING

- Domain settings and daemon route packs moved to cms/http/settings and daemon/http. Origin validation is canonical in core and the read-only tool gate belongs to daemon.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.7.44

- `registerBrowserObservabilityRoute` now replies `{ accepted, receipts }`. `receipts` holds one `{ ingressId, errorId }` per stored browser error, in batch order; `errorId` is passed to `reportError` as `context.incidentId`.

### Build compatibility

- Align HTTP pack test registrars with core's second-argument contributions API
  and supply the required origin environment variable names in the guard fixture.

### BREAKING — capability-owned HTTP

- Daemon route packs, helpers and the live route manifest move to `@jini-ai/daemon/http`.
- Read-only policy moves to `@jini-ai/daemon/read-only-tools`; delegated policy facades and
  `./read-only-tools` / `./run-credentials` entries are removed.
- Runtime dependencies no longer include daemon or agent-runtime. Generic request, response
  and origin primitives are public for capability-owned packs.

### HTTP transport consolidation

- BREAKING: Move settings routes, contracts and CMS adapters from `./settings` and the
  root barrel to `@jini-ai/cms/http/settings`; remove the CMS dependency.
- BREAKING: Origin helpers now use core's `{ config, env }` API. Guard contexts require
  explicit environments and host-selected allowed-origin, web-port and bind-host variable names.
  Bearer middleware requires its environment and token configuration in argument one.
  Strict bearer options contain only path exemptions; ambient environment defaults are removed.
- BREAKING: Remove the compat `sendApiError` and root `sendCompatApiError` writer.
  Use `sendApiError({ res, status, error })` with the retained error constructors.
- BREAKING: Rename verified-origin's `OriginContext` to `VerifiedOriginRequestContext`;
  rate limiter clocks implement core `nowMs()` instead of `nowIso()`.
- Reuse core `Result` and bind core's timing-safe comparison port to Node crypto under
  the existing public `timingSafeTokenMatch` name.
- BREAKING: DB tool registration reads only operations from argument one; policy,
  confirmation and timeout come exclusively from argument two.
- Preserve async limiting and invalid-key rejection. Regression and parity tests written;
  verification deferred by owner directive.

### HTTP contract corrections

- Fix delegated-tool read-only preflight forwarding so unverified registrations
  retain the shared fail-closed refusal.
- Reject query, fragment and backslash delimiters in local daemon authorities
  before URL parsing can discard or reinterpret them.
- Finish the DB, memory and tool-catalog argument conversion, including route
  handlers and helper/port calls. Native event-emitter methods retain their ABI.
  DB factory options now work in argument two; inline options remain supported.
- Return isolated route-inventory entries and use the documented default of 20
  for negative routine-history limits instead of clamping them to 1.
- Correct pack callback, route-spec construction and attachment rejection docs;
  classified server failures remain redacted. Regression tests are written but
  unrun under the owner's directive. No version bump.

### Integration of extracted subpaths

- Complete the Node export/runtime map and root barrels for `./rate-limit`,
  `./middleware`, `./read-only-tools`, `./settings`, `./verified-origin`,
  `./run-credentials`, and `./observability`. Settings uses the existing CMS
  contracts through a new `@jini-ai/cms` dependency; lockfile reconciliation is pending.
- Add Express adapters for daemon authorization, delegated-body binding, ownership
  and scoped listing over injected policies, plus request tracking over injected hooks.
- Reconcile protocol error helpers, core read-only classification, payment options,
  media-generation options and cancellation context forwarding. No version bump.

### BREAKING

- Existing public functions, factories, constructors, route handlers and local
  ports now use required argument objects and optional argument objects. Call
  handlers with `({ input, deps }, { signal? })`; call registrars with
  `({ app, deps, adapter })`. Export names and response/event formats remain unchanged.
  The earlier signature-compatibility note above predates this conversion.
- Payment ports accept charge fields followed by optional description; media
  engines accept `{ surface, model }` followed by generation options. Read-only
  ID generators accept `{}`. Verified-origin errors take `{ message }`.
- Protected `db-ops.ts`, `memory.ts` and `tool-catalog.ts` previously required
  their owner-lane conversion; the HTTP contract corrections above complete it.
  This source integration has not been tested or built; resolve the remaining
  consumer handoff in `INTEGRATION-http-kit.md` before publishing.

- Add `./rate-limit` with fixed-window budgets, periodic stale-key eviction,
  required clock/async counter-store ports, and explicit client-IP trust policy.
- Add `./middleware` with a parsed-JSON byte limit and required host response wording.
- Add `./read-only-tools` with required registry, executor, denial-ID and message
  ports. Consolidate route and nested-dispatch checks into one fail-closed rule;
  existing delegated-tool names, signatures and messages remain compatible.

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
  - @jini-ai/protocol@0.1.2
  - @jini-ai/core@0.1.2
  - @jini-ai/daemon@0.2.1
  - @jini-ai/agent-runtime@0.2.1
  - @jini-ai/platform@0.1.2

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
  - @jini-ai/protocol@0.1.1
  - @jini-ai/core@0.1.1
  - @jini-ai/platform@0.1.1
  - @jini-ai/agent-runtime@0.2.0
  - @jini-ai/daemon@0.2.0
