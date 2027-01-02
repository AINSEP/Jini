## 0.7.71

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

## 0.7.70

- Keep native member and analytics operations out of browser startup. Use portable timers and POSIX path checks when inspecting backup projections and connection declarations.

- Share signed event ingestion, transactional application and retry handling with payments. Add a Standard Webhooks verifier.

- Prefer live Bedrock and media provider model lists supplied by host clients. Identify offline choices explicitly and respect successful empty lists.

- Make key cards shorter and easier to use: the "Get a key" address is a real link to the page that makes the key, repeated CLI and provider rows are gone, and an empty status line no longer leaves a gap under the buttons. Card details accept `format: 'link'`, and provider keys accept `helpKind: 'docs'` when only documentation is known.

- Provide saved-token list, verification, request and private entry tools from a small host binding.

- Share incoming event recording and retry helpers through the core Node entry. Preserve the integrations webhook API and keep commerce independent of its adapters.

## 0.7.65

- `typescript` is no longer listed as an optional peer of `integrations`, nor `tsx` of `platform`, so packagers that copy optional libraries leave them out. Nothing to add: the source check in `./webhooks/site/seal-aad-invariant` takes the TypeScript module from the caller, and `tsx` is used only when `platform` runs from its own TypeScript source.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

## 0.7.62

- Faster module loading: the large `exports` maps now use wildcard patterns. The same subpaths resolve to the same files, and private modules stay unimportable. Tools that enumerate `exports` keys directly will now see patterns.

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

## 0.7.58

- Stop a restart, a credential metadata write and a webhook save when their run was cancelled while they were waiting.

- SQLite databases that Jini opens now run at `synchronous = FULL`, so the last commits survive a power cut or an OS crash (better-sqlite3 runs WAL at NORMAL). It costs about 0.3 ms per commit on a laptop SSD. The local daemon stores the level as an app setting, `GET`/`PUT /api/settings/sqlite-durability`, and `createSqliteDurabilityRegistrations` gives the agent the same switch.

- Pausing or resuming a webhook subscription from a tool call stops if the run was cancelled, like the other webhook writes.

## 0.7.49

- Report attached key read failures separately from missing grants, and retain safe credential storage errors and their causes.

## 0.7.48

- Saving a publish key again for another host it serves now updates the saved key instead of adding a second one, and a shared key seen through a read-only view no longer reports a failure after it has saved. Importing a site whose title ends in a period or space works. Switching deployment tabs asks before dropping an unsaved Dockerfile draft. The database copy card names each left-out reason with its own row count and shows the time zone. A form delivery whose shared connection is no longer permitted now says authorization is required and is not retried.

- A late 401 from a call still using an old token no longer erases the token stored by a later reconnect. `reportAuthFailure` takes an optional `failedAccessToken`; hosts should pass the token the refused call used.

- `sendTextNotification` takes `allowAnyHttps` to post `{ text }` to any other public https webhook. It then needs a `fetch` that refuses private addresses; build one with `guardedFetch` from `@jini-ai/platform/http/guarded` (see the webhooks README). Failures are `TextNotificationError` with a `code`.

- - A failed pause or delete on the webhooks tab now shows above the list instead of replacing the whole tab.
  - The delivery log no longer says it lists every attempt; it shows the most recent ones.
  - A Media widget item with no caption of its own now renders the library caption, as the editor's placeholder shows.

- The credential write-files tool now tells the caller why a write could not be prepared (no provider for the address, missing branch, provider error). Before, those failures were plain errors, which reach the caller as a redacted internal error.

## 0.7.47

- OpenAI image dispatch takes two optional host limits: `imageAssetOrigins` restricts where returned image URLs may be downloaded from, and `requireKnownImageBytes` rejects bytes that are not PNG, JPEG or WebP. JPEG and WebP results are now saved with their own extension instead of `.png`.

- Add `quoteImageCost` to the media catalogue: a price range with its source and check date for DeepInfra FLUX.2 Pro, Qwen Image 3.0 Pro and OpenAI gpt-image-2 requests, and `unknown` when the published rates do not settle the price.

## 0.7.45

- Replacing a saved access token clears the cached publish check made with the old token.

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Support draft and local screenshot captures.

- Publish authored examples for webhook commands.

- Install the JSON Schema validator used by the saved-request adapter.
- The package installs `@jini-ai/platform` for the Node media-provider adapter. Host-selected database drivers remain optional.

# Changelog

## 0.7.6

### Changes

- Simplify credential-vault reads and screenshot handling, and isolate hosted sign-in test mocks.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add reusable webhook delivery and external MCP connection services with shared keyring and page-capture contracts.
- Keep settled webhook deliveries closed during lease reclaim and close own-site servers when their origins are invalid.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Minor Changes

- 46039c5: Expose API-connection host storage, loader, identity, shared-consumer and BYO credential
  ports. Move the scoped hook HTTP and BYO-client resolution behind host-supplied credential
  projection and refusal ports, preserving saved labels and exact host behavior through shims.
- ce9e9dc: Expose the injected API host and connection sign-in flow from integrations/api-connections,
  and the persisted plugin-state store from the universal agent-plugins/admin-surfaces entry.
  Hosts bind their existing storage, state, callbacks, links, app identity and wording.
- 1838089: Add the core-vault-only AdminSurfacePluginStatePersistence contract and API-host runtime
  ports for an already-built state store, callback inbox/path, loopback receiver and exact
  host messages. Sign-in links and model-facing refusal wording are host-supplied.
- b2017d9: Restore the bring-your-own OAuth client's previous error behaviour in `resolveByoClient` (`@jini-ai/integrations/api-connections`). `ApiConnectionByoCredential.allowedOrigins` is now a deferred function (`() => readonly string[]`) that `resolveByoClient` calls only after the credential read has resolved, outside the read's "unreadable" catch. A failure while projecting a saved credential's origins (for example a malformed saved base URL) once again rejects with the host's raw error instead of being reported as an unreadable credential; read failures, wrong-origin and missing-client-id refusals are unchanged. Hosts implementing `ApiConnectionByoCredentials.read` return `allowedOrigins: () => origins` instead of the array.
- 63e11c5: Add the `@jini-ai/integrations/credentialed-http/sets` entry: credential-set validation and CRUD
  over a host-supplied vault (`CredentialSetVaultRepo`, create/update/delete/list/describe/resolve
  operations, canonical credential-set error classes) and its host-input contracts. Every owner,
  metadata, category, scope, error and wording value is a required host input. The existing
  `./credentialed-http` entry is unchanged.
- 27063ef: Add the type-only entry `@jini-ai/integrations/api-connections/hosted-mcp` with the hosted MCP sign-in contracts (device authorization store, sign-in dependencies with a host-supplied shared-owner type, and the sign-in service).
- f1e5364: `@jini-ai/integrations/api-connections` no longer imports `@jini-ai/oauth` or `@jini-ai/platform`: hosts pass a required `oauth: ApiConnectionOAuthCapabilities` (real OAuth exports) to the API host, service deps and `createSignInHandoffs`, and a required `isVaultConflict` classifier to `createVaultOAuthTokenStore`; `parseApiConnectionDescriptor` takes a required `callbackFieldRules` input.
- 50f6e4c: Add `createHostedMcpSignInService`, `createDeviceAuthorizationStore` and `createSharedExternalMcpOAuth` (+ shared sign-in owner ports) to `@jini-ai/integrations/api-connections/hosted-mcp`: the hosted MCP sign-in service on injected `HostedMcpSignInPorts`.

### Patch Changes

- ed7901c: Expose credential-tool orchestration through a core-only host contract and required vocabulary/card/operation ports.
- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [2364f89]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0
  - @jini-ai/db@0.7.0
  - @jini-ai/oauth@0.7.0

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

### Patch Changes

- 506196f: BREAKING (host composition): two native effects are now injected by the host instead of loaded from a sibling
  domain (guard L1 / SI-domain clean-up). No default is provided because a default would reintroduce exactly
  that edge.

  - `@jini-ai/vibecoding` node: `openFileTreeProject` (and the node store/paths inputs) require
    `filesystem: ProjectFilesystemPort` (`createReader`, `withFileLock`, `writeFileAtomicAsync`,
    `writeJsonFileAtomicAsync`). Bind the existing `@jini-ai/platform` implementations in the host's composition root (see the `ProjectFilesystemPort` doc example).
    Hosts that only use `@jini-ai/vibecoding/html*` are unaffected.
  - `@jini-ai/integrations` saved requests: `SavedRequestDeps` requires `executeCredentialedRequest`;
    pass `makeCredentialedRequest` from `@jini-ai/integrations/credentialed-http` so auditing and redaction stay bound
    to that owner.

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- `probeCredentialConnection`: a GET-only credential probe on `credentialed-http`.
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- 39b3f97: Name the update operation when refusing edits to a disabled (deleted) webhook subscription.
- 9b30143: Add `@jini-ai/integrations/saved-requests`: a declarative fixed-target HTTPS interpreter
  with closed bounded input schemas, query/JSON-body value bindings, host-resolved credential
  IDs and revision/origin binding, and typed positive output selection marked as untrusted.
  Reuse credentialed HTTP authentication, redaction and audit over platform guarded egress
  with no redirects, private-address denial, 64 KiB response/decompression caps and a 10s
  deadline. Requires the existing optional platform and JSON-schema peers for this subpath.

  Add the opt-in `makeCredentialedRequest` option `responseFormat: "json"` for decoded JSON
  secret redaction, including refusal of credential-bearing keys/numbers and incomplete JSON.

- dc6efe5: Composio and the media-provider gateway collapse from two sibling packages under
  `packages/integrations/` into subpaths of one package: `@jini-ai/integrations/composio` and
  `@jini-ai/integrations/media-providers`. An npm package name allows only one slash, so the literal
  import paths the repo owner wants require exactly this shape — one package with two subpath
  exports, not two packages grouped under a shared directory.

  This closes out two moves that happened earlier the same day. Composio was folded into
  `@jini-ai/admin` as `./server` on 2026-08-01, then un-folded back into its own package under its
  original published name, `@jini-ai/composio` (see the now-superseded
  `composio-un-retirement.md`) — that un-retirement was never itself published, so no registry
  version exists under that name beyond the pre-fold `0.2.1`. `@jini-ai/media` was separately renamed
  and relocated to `@jini-ai/integrations-media-providers` (see the now-superseded
  `media-providers-rename.md`); that rename was likewise never published — its own text notes the
  version stays at `0.1.2` on disk pending a real release. Both collapse directly into this package's
  two subpaths without ever taking an independent consumer-facing release under either intermediate
  name.

  **Breaking: `better-sqlite3` becomes an optional peer dependency of `./media-providers`, not a
  regular dependency.** The concern that originally kept these as two separate packages — a
  composio-only consumer being forced to install `better-sqlite3`, a native compiled addon — no
  longer applies once both integrations share one package, because `better-sqlite3` is only ever
  reached through a dynamic `await import('better-sqlite3')` inside `createSqliteMediaTaskStore`;
  every other `./media-providers` export (the dispatch engine, capability registry, in-memory task
  store, `renderStub`) never touches it. A consumer who calls `createSqliteMediaTaskStore` must now
  `npm install better-sqlite3` themselves; everyone else installs nothing extra. This mirrors
  `@jini-ai/admin`'s `react`/`react-dom` optional-peer convention.

  No production logic changed — every file moved as-is from
  `packages/integrations/{composio,media-providers}/src/**` into
  `packages/integrations/src/{composio,media-providers}/**`. `examples/reference-web`, the one real
  consumer of `./media-providers` in this workspace, is updated to the new import specifier.

  **The standalone published names `@jini-ai/media` (`0.1.2`) and `@jini-ai/composio`
  (`0.1.0`, `0.2.0`, `0.2.1`) are retired for good** — neither is versioned forward under its own
  identity again. `@jini-ai/composio`'s deprecation was already flagged as a release
  follow-up in `fold-composio-into-admin.md` (from the 2026-08-01 fold) and, as far as this workspace
  shows, never acted on; it is restated here since it is still outstanding. `@jini-ai/media`'s
  deprecation was not previously flagged anywhere. Whoever runs the next release should run both:

  ```
  npm deprecate @jini-ai/media "Renamed and merged into @jini-ai/integrations; import from '@jini-ai/integrations/media-providers' instead."
  npm deprecate @jini-ai/composio "Merged into @jini-ai/integrations; import from '@jini-ai/integrations/composio' instead."
  ```

- dc6efe5: Add `@jini-ai/integrations/media-providers/catalog` — a browser-safe entry exporting only the
  vendor catalogue (`providers.ts`) and its types (`types.ts`).

  The existing `./media-providers` entry is `jini.runtime: "node"` and its barrel statically pulls in
  `node:crypto`/`node:fs`/`node:path` (`staging.ts`), `node:dns` (`dispatch/ssrf-guard.ts`), and
  `undici` (`dispatch/providers/openai.ts`). A browser consumer that only needs the provider list to
  render a credentials screen — the first host's admin SPA is the first — previously had no way to get it
  without dragging the whole dispatch engine into its bundle.

  `providers.ts` imports only types from `types.ts`, and `types.ts` imports nothing, so the pair is
  genuinely dependency-free; the new entry is marked `"universal"` in `jini.entries`. Verified by
  importing the built subpath from a directory containing nothing but this package's `dist/` and
  `package.json` — 11 exports, 25 vendors, no dispatch symbols reachable — while
  `./media-providers` fails with `ERR_MODULE_NOT_FOUND` on `@jini-ai/core` in the same environment.

  `__tests__/catalog.test.ts` walks the transitive source graph and asserts it contains exactly
  `catalog.ts`/`providers.ts`/`types.ts` with zero bare import specifiers, so re-exporting anything
  node-bound from this entry fails a test rather than a downstream bundle.

  Additive only — no existing entry, export, or type changed.

- ea8d883: Refuse subscription updates after soft deletion, before target validation or repository writes.
- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.4.3 — 2026-10-22

- 2026-10-22: Webhook delivery deadlines, leases and fencing; media-provider model-id collision refusal; provider contributions.

### Minor Changes

- media-providers: vendors are one-unit provider contributions (`{ provider, models, adapters }`) on the
  shared `@jini-ai/core/provider-registry` (contract `media`). `createMediaProviderRegistry()` (built-ins
  are the default contribution set; plugins `contribute`, refused not thrown) implements both
  `VendorAdapterLookup` and the new `MediaModelCatalog`. `createMediaDispatchEngine` takes an optional
  `catalog`, so plugin models validate; omitted, behaviour is unchanged. Registry keys map `-` to `_`;
  public provider ids are unchanged.

## 0.4.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.0).

## 0.6.19

### BREAKING

- `CredentialedRequestDeps.clock` now takes core `Clock.nowMs()`. Verification and request audit timestamps use `nowIso({ clock })` at the existing sampling points; request, audit and response behavior are unchanged.

### Fixed

- Media-provider DI tokens and browser catalog tests use the current object argument contracts.
- Policy/generation test fixtures retain literal types; SVG tests supply the full render context.
- Async video tests inject the existing HTTP client fixture instead of the removed raw fetch option.
- Restore native WAV header writes at offsets 0, 8, 12 and 36; preserve the original PCM bytes and add header regression assertions.

## 0.4.0 — 2026-10-02

### BREAKING

- HTTP, clocks, IDs and JSON types use core contracts; filesystem locks and SSRF classifiers use platform. Composio error protection and host messages no longer couple domain packages.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased — integration removal

### BREAKING

- Composio integration removed: delete the connector source/tests, the public subpath,
  legacy type resolution and associated catalog/persistence messages. Future support
  belongs in an Agent Plugin bundle with a manifest and hosted MCP endpoint.

## Unreleased — canonical contracts

### BREAKING

- Remove `./http-ports`, the credentialed-http/webhooks HTTP type re-exports and the local DTO declarations; import core primitives directly and use `HttpClientPort.send({ request }, { redirect? })`, with body inside request.
- Webhook clock/ID/JSON/time types and Composio JSON types come from core; webhook clocks expose `nowMs()`.
- Composio prose takes optional `messages`, exported as `defaultIntegrationsMessages`, instead of required `productName`.
- Remove local Composio lock and media hostname classifiers; import shared platform locks/network classifiers.

### Changed

- Composio retains 2000ms timeout, 10ms polling and no age/dead-owner stealing. Shared locking adds owned-create cleanup and inode/device snapshot checks.
- Native fetch ABIs and media egress paths remain unchanged; provider-host policy retains existing loopback allowance.

## Unreleased

- Add `./credentialed-http`: resolver, HTTP, scheme-registry and audit ports; origin binding,
  Basic/Bearer/self-describing schemes, redacted responses and injectable auth diagnostics.
- Add `./webhooks`: subscription lifecycle, envelope/repository ports, delivery retries and
  HMAC signing with required wire vocabulary and caller-supplied time.
- Existing subpaths and versions are unchanged. No default plugin loading or new dependencies.

### Integration merge and API convention

- New independent subpaths: `./credentialed-http` and `./webhooks`; transport contracts
  come from core primitives. Retain Composio and media-provider/catalog entries.
- Export structural `ComposioConnectorProviderPort`, `ConnectorStatusServicePort`
  and `ConnectorObjectOutputProtectionResult` through the Composio barrel.
- **BREAKING:** Composio public functions, provider/service constructors, service
  methods, configuration/credential stores and errors use required and optional
  argument objects; positional overloads are absent. Hosts can supply catalog `messages`.
  Credential guards narrow the required object's `value`. Error constructors take
  `{ code, message, status }`, then optional `{ details, options }`.
- **BREAKING:** Media catalog/video helpers, renderers, policies, staging, dispatch
  factories/registries/adapters/parsers, DNS lookup ports and async-operation stores
  use required and optional argument objects. Runtime entry points carry ports and
  operation fields in object one; `clock` is the optional callback and recovery
  keeps numeric `now`. Environment credential resolution requires `providerId` and `env`.
  The protected task-store/SQLite factory conversion remains with its active owner.
- **BREAKING:** Shared HTTP sends take `{ request }` with optional body inside the request;
  redirect controls occupy object two. Webhook `markFailed` puts optional `{ deadAtIso }`
  in object two. Credential-store setters take
  `{ credentialStore }`. Extracted credential/webhook error constructors take
  `{ message }` and optional `{ options }` without changing messages or error identity.
- Correct the Composio output overload so only object inputs promise object results;
  preserve scalar, array and null outputs. Immediate connections commit validated
  credentials/account labels without reassigning constant caller options.
- Write merge regression and package-surface tests; strengthen the whole-source
  neutrality guard to reject product names in comments as well as imports/defaults.
  Verification deferred by owner directive. No version bump or dependency changes.

- **BREAKING:** Credentialed-request audit sinks take `{ entry }`; the injected console
  logger takes `{ line }`. Stored entries and emitted diagnostic lines retain their formats.
