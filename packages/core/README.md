# `@jini-ai/core`

The Jini kernel: typed DI tokens, pack composition and lifecycle, the tool registry, redaction,
and origin/API-token auth primitives. It has zero runtime dependencies and is not lifted from
Open Design — it's a from-scratch implementation of the typed composition contract described in
the extraction plan (a deliberate rejection of the "structural dependency bag" pattern, e.g. OD's
`ServerContext`, that decays into dozens of `any` fields). A `Pack` is the one composition unit:
a named bundle of `services`, plus the optional `tools`/`http`/`cli` transports and `dispose`
teardown that belong to those services. `createDaemon` composes a set of packs against a bound
set of tokens, and fails to typecheck if any pack's declared dependency is left unbound.

## Install

```sh
npm install @jini-ai/core
```

The root has no runtime dependencies and never loads settings or Express.
The settings Express adapter lives in `@jini-ai/http-kit/settings`; core declares no Express peer.

## What you get

- **DI tokens** — `token<T>({ id }, { version? })` / `manyToken<T>({ id }, { version? })`, nominal and versioned, plus `bindings({})`
  building a typed `Bindings<BoundIds>` set (`.bind`, `.bindMany`) that tracks which ids are bound
  in its own type parameter.
- **Pack composition** — `definePack({ name, deps, services }, { tools?, http?, cli?, dispose? })`,
  the `Pack`/`PackContainer` types, and `createDaemon({ packs, bindings }, { transports? })`, which
  composes packs against bound tokens and resolves each pack's `services` against a container
  scoped to only that pack's declared `deps`.
- **Pack lifecycle helpers** — `registerPackTools` (walks composed packs' `tools()` into a shared
  `ToolRegistry`) and `disposePacks` (best-effort reverse-order teardown; one pack's `dispose`
  failure never blocks another's, recorded as `PackDisposalFailure`).
- **Tool registry** — `createToolRegistry({})` and the `ToolRegistry`/`ToolDescriptor`/`ToolPolicy`/
  `ToolHandler`/`ToolRegistration`/`ToolAuthorizationContext`/`AuthorizationDecision` types. The
  registry's public surface (`register`/`has`/`list`) exposes descriptors only — handlers and
  policies are never publicly retrievable, so holding a `ToolRegistry` reference lets you enumerate
  what's available but never run a tool yourself; only `@jini-ai/daemon`'s `ToolExecutor` can.
- **Principal** — the minimal `Principal` interface (`id` + optional `roles`) a tool call or run is
  performed on behalf of.
- **Security/auth primitives** — `redact` (PII/secret redaction, including Luhn-checked card
  numbers), `api-token-auth`, and `origin-validation` (same-origin decision tree, private-IP/
  loopback classification), each genericized to take env-var names as config rather than hardcoded
  product constants.

## Translation checks for Tovu, DoItForMe and Open Marketing

`@jini-ai/core/text` provides the same framework-free checker for all three hosts.
It accepts `{ locale: { englishKey: translatedValue } }` catalogs and returns
`{ issues: [{ rule, locale, key, expected?, actual? }] }`. It checks missing keys,
blank values, values identical to English, mismatched `{name}` placeholder sets,
dead keys and optional source hashes. Identical-value allowances never suppress other rules.
Repeated placeholders are allowed; names are case-sensitive and order does not matter.
Placeholder syntax matches `interpolate` (`{word}`, including digits and underscores).

```ts
import { checkTranslations } from '@jini-ai/core/text';

const report = checkTranslations({
  catalogs: { en: { Save: 'Save', URL: 'URL' }, es: { Save: 'Guardar', URL: 'URL' } },
}, {
  locales: ['es', 'fr'], // Include the host's entire inventory to detect absent locales.
  allowSameAsEnglish: { URL: ['es', 'fr'] },
});
// report.issues: missing Save and URL in fr; neither is hidden by the allowlist.
```

English is authoritative: pass `english: { Save: 'Save' }` in the first argument
when the catalog omits `en`. Otherwise its own `en` block is used. No union of
translations is inferred: that would retain removed keys forever and miss keys
absent from every translation. An injected English map overrides an old `en` block.
Keys absent from that map are dead *within that catalog*; detecting unused source
code strings still requires a host-owned source inventory. The checker does not
judge translation quality or extract rendered JSX copy.

Turn a catalog into a Vitest test in one call:

```ts
import { it } from 'vitest';
import { defineTranslationTest } from '@jini-ai/core/text';
import { COPY } from './feature-i18n';
import { ENGLISH, LOCALES, SAME_AS_ENGLISH } from './translation-policy';

defineTranslationTest({ it, catalogs: COPY, english: ENGLISH }, { locales: LOCALES, allowSameAsEnglish: SAME_AS_ENGLISH });
```

`it` is injected; Jini never imports Vitest. Use one call per independently scoped
catalog. Tovu can pass its existing `SAME_AS_ENGLISH` unchanged. If Tovu's common
copy rescues missing feature translations, the host must assemble the effective
feature catalog first, preserving its explicit active English inventory. Check
common copy separately. Existing Tovu checks for unused allowances, unrecognized
modules and package-owned dictionaries remain host policy; this helper does not
discover dependencies or replace those checks automatically.

### CLI (Node built-ins only)

The installed package supplies `jini-i18n-check`. Use Node **22.18+** for native
loading of strip-safe `.ts` catalogs. Native Node import rules apply: extensionless
imports, `.tsx`, TypeScript path aliases and host-specific module formats need an
injected host loader. No parser, transpiler, glob library or test runner is bundled.

```sh
jini-i18n-check --root . --glob '**/*-i18n.ts' --locales es,id,de,zh-CN,zh-TW,pt-BR,ru,fa,ar,ja,ko,pl,hu,fr,uk,tr,th,it,hi,ur,bn --english i18n-english.json --allowlist i18n-allowlist.json
```

Run the command in each host repository; share the checker through the package:

| Host | Catalog scope and policy |
| --- | --- |
| Tovu | Use `--root apps/admin`; manifest and loader paths are relative to that root. Pass the non-English `ADMIN_LOCALES` codes and a JSON representation of `SAME_AS_ENGLISH`. Use the Vitest helper for modules that already load through the admin's Vite setup. Explicitly include imported Jini dictionaries in host tests or a loader, as the old suite does. |
| DoItForMe | Run from the host root with its own `--glob`, English inventory, locale inventory and reviewed allowance JSON. Use `defineTranslationTest` with its exported feature catalogs in Vitest. |
| Open Marketing | Run from the host root with its own `--glob`, English inventory, locale inventory and reviewed allowance JSON. Use `defineTranslationTest` with its exported feature catalogs in Vitest. |

The default glob is `**/*-i18n.ts`; repeat `--glob` for additional patterns such as
`'**/*-i18n.tsx'`. Native discovery excludes `node_modules`, `.git`, `dist`, `build`,
`coverage` and `__tests__`. It inspects exported dictionaries and translator
`.dictionary` properties, including default exports, deduplicating object aliases.
It does not invoke exported factories. A matched module without an inspectable
catalog, a failed import, malformed policy or missing English authority is an error.
For helpers/factories matching the pattern, narrow the glob or provide a loader
that returns an inspectable dictionary bound with the host's dependencies.

Allowlist JSON uses English keys, then reviewed locale codes:

```json
{ "URL": ["es", "fr"], "Plugin": ["es", "de"] }
```

`--english FILE` maps every checked catalog ID (`relative/path-i18n.ts#exportName`,
using `/` on every platform) to its authoritative English block:

```json
{ "src/feature-i18n.ts#COPY": { "Save": "Save", "URL": "URL" } }
```

Omit `--english` only when every inspected dictionary has its own `en` block.
When a manifest is supplied it must have an entry for every checked catalog;
the CLI does not silently omit checks for missing entries. Catalog aliases use
the first export name in alphabetical order as their ID.

Optionally pass `--hashes FILE` with `{ "catalogId": { "locale": { "englishKey":
"sourceHash" } } }`. In code, pass this inner locale map as `sourceHashes`.
Generate hashes with `hashEnglishSource({ source: englishValue })` **when a
translation is reviewed**; regenerating them during checking would hide staleness.
The default fingerprint is versioned FNV-1a over UTF-16 code units
(`fnv1a32-utf16:…`), a drift detector rather than a security hash. Hosts with an
existing fingerprint format can inject `hashSource` into the pure function.
Missing hash records fail as stale when hash checking is enabled. A changed
English key ordinarily produces both a missing key and a dead key; hashes also
detect edited source values under a stable key.

`--loader FILE.mjs` imports a trusted host adapter exporting
`async loadCatalogModule({ file })`, which receives an absolute catalog path and
returns its module exports. Connect the host's existing module runner there for
aliases, composed factories or injected UI bindings. Catalog modules and loaders
execute as ordinary host code. For fully injected tooling use
`runTranslationCheckCli({ argv, ports })` from `@jini-ai/core/dev-tools/i18n-check`;
the Node adapter is `createNodeTranslationCheckPorts({ write })` from
`@jini-ai/core/dev-tools/i18n-check-node`.

Exit codes: **0** clean, **1** translation issues, **2** configuration/loading
failure. Reports continue after per-file failures. `--locale CODE` chooses report
labels in English or any of the 21 translation locales above; `--locales` chooses
which catalogs to check. `--help` lists flags. `formatTranslationReport({ report },
{ locale })` exposes the same plain formatter to hosts.

## Usage

The root exports baseline security vocabulary: `AGENT_FAILURE_SECRET_SHAPE_RE`,
`CREDENTIAL_FILE_DENY_SEGMENTS`, `LOCAL_OWNER_PROXY_MARKER_PREFIXES`, and
`LOCAL_OWNER_PROXY_MARKER_HEADERS`. Consumers apply these in their existing failure-redaction,
guarded-file, and local-owner admission policies; the existing redactors are unchanged.

```ts
import { bindings, definePack, createDaemon, token, createToolRegistry, registerPackTools } from '@jini-ai/core';

interface Logger {
  log(required: { message: string }): void;
}

const LoggerToken = token<Logger>({ id: 'app.logger' });

const loggerPack = definePack({
  name: 'logger',
  deps: [],
  services: () => ({ logger: { log: ({ message }: { message: string }) => console.log(message) } }),
});

const consumerPack = definePack({
  name: 'consumer',
  deps: [LoggerToken],
  services: (c) => ({ logger: c.get({ token: LoggerToken }) }),
});

const bound = bindings({}).bind({ token: LoggerToken, impl: { log: ({ message }: { message: string }) => console.log(message) } });

const daemon = createDaemon({
  packs: [loggerPack, consumerPack] as const,
  bindings: bound,
});

const registry = createToolRegistry({});
registerPackTools({ registry, packs: [loggerPack, consumerPack], daemon });
```

Every callable takes a required object and, when needed, a separate optional object. Factories
with no required values take `{}`. Registry lookups use `registry.has({ toolId })` and
`registry.list({})`; registration already takes the required `{ descriptor, handler, policy }`.
Pack tools/disposal callbacks receive `{ services }`; HTTP and CLI callbacks receive
`{ app, services }` and `{ reg, services }`. A pack's services factory still receives its scoped
`PackContainer` port object directly.

Auth and origin helpers require `{ config, env }`, with `env` supplied by the host. For example,
`apiTokenFromEnv({ config, env: environmentSnapshot })`. `isLocalSameOrigin` additionally requires
`req` and `port`. Malformed-origin diagnostics go through the optional `{ logger }` port, whose
`warn({ message })` method the host supplies. No process environment or console logger is read.
Redaction takes `{ input }` and optional `{ exactSecrets, extraPatterns }`, and `ToolInputError` takes `{ message }` plus optional `{ cause }`.
Tool handlers receive required execution context first and optional `{ emitSurface }` second.

## Entry points

| subpath | what's behind it |
|---|---|
| `./env/describe-env-for-diagnostics` | `describeEnvForDiagnostics({ schema, env })`: pure env-name descriptions with explicit value display, presence-only secrets and unknown names, URL credential stripping and secret-shape redaction. For host-owned diagnostics. |
| `./fetch` | Framework-neutral query contracts and `FetchQueryCache`; inject transport callbacks, `Clock`, scheduler and connectivity/focus ports. No React, DOM or TanStack dependency. |
| `./net` | Literal host classification (loopback, blocked and deployed API hosts) and the `FETCH_TIMEOUT_MS` classes. Pure, no Node imports. |
| `./contracts/capabilities` | Agent capability vocabulary (`CapabilityDef`, input-schema types) and the pure `findCapability`/`findCapabilityInputError`/`availableCapabilities` helpers. |
| `./contracts/observability` | The vendor-neutral observability vocabulary: `ObservabilityPort`, its request/DB/outbound/agent-run/operation trackers, `ErrorReport`, `TraceIds`, the product-analytics port (`ProductAnalyticsPort` and its event types, `BrowserAnalyticsContribution`) and the frozen disabled port (`createNoopObservabilityPort`, `isNoopObservabilityPort`). Guards, fan-out and vendor adapters live in `@jini-ai/diagnostics` and `@jini-ai/analytics`. |
| `./contracts/blob` | Backend-agnostic blob storage port and `StorageError`. |
| `./contracts/admin-module` | `adminPort` token and the admin module contract types (`defineAdminModule`, `AdminModule`, `AdminDescription`, port map types). Admin hosts and plugin authors import it from core; `@jini-ai/admin` consumes it. |
| `./contracts/runtime` | Fs-lock, atomic-writer, process, command, pty, http and guarded-reader port types plus pure helpers (`planCommandInvocation`, `omitEnvironmentKeys`, `collectProcessTreePids`). Node implementations live in `@jini-ai/platform`. |
| `./contracts/runtime/testing` | Test-only in-memory fakes of the runtime ports (`fakeFileLock`, `fakeAtomicWriter`, `fakeProcessControl`, `fakeHttpFetch`, `fakeGuardedHttp`): each records the arguments it was given, in order, and does no I/O. For tests of other packages; never import from production code. |
| `./records` | `canonicalJson({ value })`, async WebCrypto `canonicalArgumentDigest({ args, crypto })`, and `CanonicalJsonError`; recursively sorted Unicode code-point keys, strict JSON validation, and lowercase SHA-256 hex. |
| `./contracts/storage` | Library-neutral storage kernel (`StorageKernel<Handle, Schema>`, generic over the host's query handle), row/value helpers, SQLite client shapes and the migration-step type. Kernels and drivers live in `@jini-ai/db`; the command/event vocabulary is `./contracts/events`. |
| `./contracts/agents` | The agent-runtime vocabulary, types only: `RuntimeAgentDef` and its closure, the model catalog and provider-model shapes, native-tool policy and run-plan types, launch results, `PromptAugmenter`, plus the data-only `RuntimeSelectionError`. `@jini-ai/agent-runtime` implements it; `@jini-ai/daemon` consumes it through `AgentRuntimePort`. No Node imports. |
| `./contracts/ai-trace` | The AI trace vocabulary and its pure helpers: `createAiTraceRecorder` (takes `now`), `normalizeAiUsage`, classification, capture with secret redaction, and the sinks. Used by the daemon, analytics and the provider plugins. No Node imports, no timers. |
| `./contracts/forms`, `./contracts/charts`, `./contracts/plugin-sdk` | What form-collection, chart and plugin providers implement. Types and pure helpers only. |
| `.` | The public surface above: tokens, packs, daemon composition, tool registry (descriptors only), principal, redact, auth primitives. |
| `./composition` | **Not part of the public contract.** Exposes `authorizeToolInvocation` (resolves a registry's tool and runs its authorization gate — a security-sensitive value export, but one that only ever hands back a handler alongside an `'allow'` decision) plus type-only `AnyPack`/`RequiredTokenIds`/`MissingTokenIds` re-derivation helpers. Its sole intended consumers are `@jini-ai/daemon`'s `ToolExecutor` and `@jini-ai/server`'s `createLocalNodeDaemon`. Node's resolver will happily let any consumer import it — the boundary is enforced by `scripts/check-engine-boundaries.ts`, not by the exports map — so external adopters should treat it as off-limits regardless. |

## What's swappable

Everything a pack declares as a `deps` token is a swap point by construction: bind any
implementation that satisfies the token's type via `bindings({}).bind(...)`, and `createDaemon`
resolves it into that pack's `PackContainer` with no other change. `ToolPolicy.authorize` is
likewise a seam you supply per tool registration. The kernel logic itself (composition ordering,
the missing-binding compile-time gate, the tool registry's append-only enforcement) is fixed and
not meant to be replaced.

## Runtime

Universal — no Node/browser-specific APIs.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0.

## Additional entry points

`./contracts/server` also holds the route vocabulary (`Result`, `jsonRoute`, `readJsonBody`, `readQuery`, `createSseStream`, origin checks). `./contracts/server/testing` is an in-memory `Server`; `./contracts/server/conformance` checks any `Server` adapter; `./contracts/server/verified-origin` is the canonical-origin registry.

`./contracts/server` exports `DeclaredPageHosts`, `SecurityHeaderSet`, `CSP_REPORT_ONLY_HEADER`, `isDeclaredOrigin`, `addDeclaredHostsToPolicy`, `withDeclaredHosts`, and `isSameOriginBrowserWrite`: pure report-only CSP declared-host helpers and a host-only browser-write predicate with Fetch Metadata checks.

The entries below also have named exports from the package root. Each is universal
and has no runtime dependency. Importing the root and a subpath shares the same
class and factory identities.

| Subpath | API and required ports |
|---|---|
| `./gated-mutations` | `plan`, `confirm`, `execute`, `authorizeForHooks`; authorization, clock, ID generation, complete opaque token generation, TTL, token store and mutation hooks. Includes token lifecycle and composite actor-reference helpers. |
| `./approval-batch-chain` | `createChainedBatchHandler({ prepare, run, targetKey, successor }, { maxItems, targetNoun })`; direct batch whose same-target items apply in order, each pinned to the version the batch's own previous write reported (`run` returns `{ output, committed }`; `successor` is synchronous, no I/O). |
| `./model-facing-tool-errors` | `forbiddenRule`, `reclassifyToolError`, `withModelFacingErrors`, `withModelFacingRegistrationErrors`, `callerSafeErrorMessage`; callers own ordered error allowlists and fallback wording. |
| `./tool-call-text` | `unknownToolSentence`, `toolFamilySentence`, `toolCallText`; the one wording of an unknown-tool answer, of a group-of-tools answer, and of how to call a tool (wire name or gateway form), shared by the daemon route and the MCP host. |
| `./tool-input-repairs` | `clampDeclaredBounds`, `assertRepairKeywords`, `missingArgumentGuidance`; opt-in `clamp: true` on a bounded numeric property (applied by `normalizeToolInput` on every registry path); `obtainFrom: "<tool id>"` on a required property (read by the typed MCP validator and the delegated-tool routes). |
| `./contribution-registry` | `createContributionRegistry({ keyOf })`; instance-owned replacement by key, with detached array snapshots. |
| `./naming` | `deriveAvailableName`, `deriveDuplicateName`, `MAX_SUFFIX_ATTEMPTS`; required collision predicate, suffix formatter and exhaustion message policy. |
| `./agent-handles` | `agentHandle`/`agentHandleProps`/`buildAgentListHandles`, the `data-agent-*` attribute names and handle grammar, `FieldDescriptor`. Pure data, no DOM. |

Contribution registries use `register({ contribution })`, `list({})` and `clear({})`.
Approval clock/ID ports use the shared zero-argument `Clock.nowMs()` and
`IdGenerator.newId()` getters. Token generation and `hooks.computePlan` still receive
an empty required object. `AuthorizeFn` takes `{ principalId, permission, workspaceId }` with optional
`{ entityType, entityId }` in the second object. The memory token adapter uses
`new InMemoryTokenStore({})` and `count({})`;
its persistence methods already accept named objects. Marker errors use
`new TokenExpiredError({ message }, { cause })` (and the same shape for the other
approval/actor marker errors). `ForbiddenError` also requires a `reasonCode`.
Error class identity, existing messages and authorization/redemption ordering are
preserved. The host supplies transaction/locking policy and hashes the full intent.

```ts
import { createContributionRegistry } from '@jini-ai/core/contribution-registry';
import { deriveDuplicateName } from '@jini-ai/core/naming';

const registry = createContributionRegistry({
  keyOf: ({ contribution }: { contribution: { domain: string } }) => contribution.domain,
});
registry.register({ contribution: { domain: 'example' } });
const snapshot = registry.list({});
registry.clear({});

const existing = new Set(['Example', 'Example 2']);
const duplicateName = await deriveDuplicateName({
  sourceName: 'Example',
  isTaken: async ({ candidate }) => existing.has(candidate),
  withSuffix: ({ base, suffix }) => `${base} ${suffix}`,
  exhaustionMessage: ({ base, maxAttempts }) => `No name available for ${base} after ${maxAttempts} attempts`,
}, { maxAttempts: 1000 }); // 'Example 3'
```

Naming's optional `onExhausted({ base, maxAttempts })` port must throw. Approval token
stores must insert without overwriting issuance and atomically redeem/expire tokens;
`InMemoryTokenStore` provides that contract for tests and requires host retention policy
for long-lived use. There is no application layout, environment name or storage default.

The existing kernel APIs have also changed to object arguments. Update token/binding
calls, pack contributions, handler emitters and explicit environment snapshots before
using this unreleased version; see [CHANGELOG.md](./CHANGELOG.md) for BREAKING notes.

## Wiring

`@jini-ai/core/contracts/server` owns `defineJsonRoute` and `JsonRouteAuthorize`. A handler calls
`authorize({ permission, entityType }, { entityId })`; the optional `JsonRouteAuthorizeScope`
reaches the spec's `ports.authorize` as its second argument, and an id-free call reaches it with
the required arguments alone. Hosts mount specs through `@jini-ai/http-kit`'s `mountJsonRoute`.

`entityType` is optional: a permission that names no entity kind (list roles) calls
`authorize({ permission })`, and the port then receives no `entityType` key. `RouteInputContext`
carries two optional, opt-in fields the host adapter fills: `headers` (only the names a spec asked
for, lower-cased) and `facts` (`RouteRequestFacts`: `clientAddress`, `userAgent?`, `host?`, resolved
by the host; Jini never defaults the client address). A handler that needs its own status, response
headers or an empty body returns `routeReply({ status, body?, headers? })` (`route-reply.ts`);
`isRouteReply` tells it from an ordinary value. Core's own web-`Request` `jsonRoute` does not yet
fill `headers`/`facts` or honour `routeReply`; only the http-kit Express adapter does.

## Design decisions

- [Confirmation checks have a fixed order and atomic redemption](docs/decisions/DR-001-gated-mutation-check-order.md).

## Shared kernel contracts

Import `Clock`, `IdGenerator`, `UUID`, `ISODateTime`, `JsonPrimitive`, `JsonValue`,
`JsonObject`, `JsonArray`, `HttpRequest`, `HttpResponse`, `RequestRedirect`, `HttpClientPort`,
`Logger` and `Result` from `@jini-ai/core/primitives`. They are canonical structural types;
UUIDs and timestamps remain unbranded strings. The HTTP contract includes binary response
bytes, redirect provenance, socket idle budgets and an optional total deadline. Platform
supplies the guarded HTTP implementation; core defines the port only.

Default adapter is `createConsoleLogger({ prefix })`; `createSystemClock()` and
`createRandomUuidGenerator()` live in `@jini-ai/platform/system`. Clock/ID getters take no arguments. Time helpers are
`toIsoDateTime({ epochMs })` and `nowIso({ clock })`. The UUID adapter requires a host
cryptographic UUID implementation and fails if unavailable. The console adapter routes
info/warn/error with optional `{ meta, error }` to the same console severity.

`@jini-ai/core/contracts/events` holds the type-only command/event/outbox vocabulary: `DomainEvent`, `EventBusPort`,
`OutboxPort`, `OutboxRecord`, `TransactionalRepoPort`, the change-set records and `ChangeSetRepoPort`, the command
envelope types, `AuthorizeFn` and `ExecuteCommandFn`. Hosts supply the implementations; `@jini-ai/cms/core` supplies the
`executeCommand` gateway.

Agent-tool catalogs import `AgentToolSideEffect`, `AgentToolActorClassRule` and
`AgentToolDefinition` from the core root. Delete is a separate side-effect classification;
domains may tighten the shared interface, including making `inputSchema` required.

`@jini-ai/core/text` exports `sanitizeUntrustedText({ text }, { maxLength? })` and
`SanitizeTextOptions`. This terminal-boundary policy strips C0/C1 and ANSI control
sequences, masks labeled/opaque credentials and caps the complete output at 500 characters
by default. Correlation IDs and the delegated-tool route remain visible. This sanitizer
keeps its existing policy; the telemetry redactor additionally masks PII.

`@jini-ai/core/text` also exports `formatByteSize({ bytes }, { locale?, megabyteLabel? })`: 1024-based, whole B/KB and one decimal from MB up.

`redactSecrets` and `redactSecretsWithCounts` cover the core, CLI and provider rule union.
Exact secrets are literal strings (including regex metacharacters), applied longest first;
null/undefined/empty entries are ignored. Extra patterns are `{ name, regex }` entries, cloned
and made global so caller `lastIndex` state is unchanged. `SECRET_SHAPE_PATTERNS` exports
the eleven unchanged diagnostics vendor regexes; diagnostics retains its secret-only policy.
Core's full redactor is conservative and can mask long ordinary identifiers as opaque tokens.

`timingSafeTokenMatch({ presented, expected, timingSafeEqual })` encodes UTF-8, rejects unequal
byte lengths, and calls the required native byte comparator with `{ left, right }`.
Node hosts inject `({ left, right }) => crypto.timingSafeEqual(left, right)`; this keeps the
universal root free of Node imports while preserving native timing guarantees. No JavaScript
equality fallback is provided. The root does not expose `authorizeToolInvocation`; that gate
and the pack binding derivation types live at `@jini-ai/core/composition`.

Origin classifiers implement the dev-browser LAN allow-list. They allow private addresses
for local development; use `@jini-ai/platform/net` for SSRF classification. Origin validation
uses only an injected environment snapshot and optional `Pick<Logger, 'warn'>` diagnostics.

## Agent tool registration

The root exports `AgentToolDefinition`, `AgentToolSideEffect`, `AgentToolActorClassRule` and
the shared registration kit: catalog indexing, named input readers, schema-bearing refusals,
independent risk gates, registration assembly, risk-map merging and human-confirmed handlers.
This wiring is domain-independent. A domain may require `inputSchema` through an intersection
with `AgentToolDefinition`; it must still independently classify the effects its handlers perform.

Use `indexCatalogById({ catalog })`, `requireInputRecord({ input })`,
`requireString({ input, key })`, `optionalString({ input, key })`, and
`withSchemaOnRejection({ toolId, catalog, isShapeRejection: ({ error }) => predicate(error), fn })`.
`buildDomainRegistrations(required, { unwiredToolIds })` refuses metadata/schema drift and
unclassified or accidentally unwired tools. Domain-specific authorization decisions and denial
classes remain in the domain or host; registration policy is pass-through after those gates.

## Pure path containment

`@jini-ai/core/primitives` exports `pathContains({ root, target }, { caseSensitive?, separator? })`.
Both paths must already be absolute; the host resolves cwd-relative paths and
symlinks. The helper performs lexical segment normalization without importing
Node or reading a working directory. Equality counts as contained. Directory
prefix siblings and traversal escapes are rejected; a legal `..name` segment is
allowed. Windows hosts pass `{ caseSensitive: false, separator: "\\\\" }`; POSIX hosts
retain the default slash separator so backslashes in directory names remain literal.

## Generic settings

`@jini-ai/core/settings` owns scoped definitions, defaults, values, revisions, change feeds,
boot-time definition registration, dictionaries and agent tools. Hosts inject settings storage,
active-principal lookup, authorization, clocks and IDs; no CMS or database adapter is required.
The keys, scopes, permissions and tool IDs are unchanged by the relocation.

`@jini-ai/core/settings` also exports the neutral route policy contracts and
`createCmsSettingsService` / `createCmsSettingsChangeFeed` (factory names retained for compatibility).
`@jini-ai/http-kit/settings` exports `registerSettingsRoutes`, Express contracts and error mapping.
Hosts provide route paths, readiness, principal resolution, scheduler, service and feed ports.
Registration returns a disposer that closes active feeds.

`@jini-ai/cms/settings` remains a compatibility entry for the neutral core settings owner.
The former core and CMS `./settings/express` entries have been removed.

`@jini-ai/core/text` also exports `redactOAuthUrls({ text, pattern, replacement })`: replaces every match of a provider-owned pattern and leaves all other bytes intact (a non-global pattern replaces only its first match). The caller owns the pattern and the replacement.

## Wiring

`./contracts/site/agent-plugins-lifecycle`, `./agent-plugins-manifest`, `./chat-core` and
`./diagnostics-observability` own their declarations; `@jini-ai/agent-plugins`, `@jini-ai/chat` and
`@jini-ai/diagnostics` import them from here rather than keeping copies.

`./tool-metadata/<domain>` ships product-neutral tool metadata maps; a host aggregates them with its
own maps (for example Tovu keeps `custom-credentials`, whose search vocabulary names providers). A
test in `src/tool-metadata/__tests__/provider-neutral.test.ts` refuses provider names here.

`./settings` guarded reads: `readEffectiveFailClosed({ settingsRepo, getEffective, settingsReady,
namespace, key, scopeContext, project, denied, deniedWarning, warn }, { readFailure })` resolves one
setting fresh and denies on any failure; the host injects its namespace/key, the projection, the
refusal value, its safe diagnostic copy and logger (`readFailure: "throw"` for HTTP readers).
`readUserLayerObject({ settingsRepo, namespace, key, workspaceId, principalId, notReadyMessage })`
reads one principal's raw user-layer object for read-modify-write patches; the host injects the
not-ready copy.

Read cards (`tool-read-cards.ts`, root export): a host collapsing paired get/list read tools into
one card passes the source registrations' own published schemas and handlers to
`unionInputSchema({ getSchema, listSchema, idProperty }, { sharedOnlyKeys })` (the host injects its
peer-read selector, e.g. `site`) and `dispatchByIdPresence({ idProperty, get, list }, { batchGet })`,
and renames its source selector to a canonical one with `renameSchemaSelector` (schema) and
`renameInputSelectors` (input, as a `ToolInputNormalizer` and in the handler). Card ids,
permissions, copy and which tools pair up stay with the host; `rewriteSchemaDescriptions` and
`valueAtPath` serve its retired-id rewrite and list lookups.

`httpOriginOf({ value })` (`origin-validation.ts`) parses an operator-configured public URL to its
origin without throwing; the host injects the value (its own env var).
## Wiring (tool-access-change)

- `@jini-ai/core/tool-access-change`: the host supplies its own `NotifyToolAccessChanged` effect and throws `ToolAccessLoweringError` (from `@jini-ai/core/tool-access-change`) when it cannot confirm affected answers stopped; nothing else to inject.

## Wiring (primitives/lazy-proxy)

`createLazyProxy({ factory })` (`@jini-ai/core/primitives`) needs nothing injected; the host passes the
factory that opens the real instance on first use.

### Wiring: daemon RPC and client-directive wire types

- `@jini-ai/core/contracts/site/daemon-core-rpc` (type-only): the request union and consent shapes of the daemon's retained-state RPC; the host parses with `@jini-ai/daemon/core-rpc-schema`, injecting its consent keys and settings namespaces.
- `@jini-ai/core/contracts/site/client-directives` (type-only): `ClientDirective` (`tool_confirmation` | `ui_surface`), the human-only client channel union a host streams beside the transcript; the host's capability policy decides which tools may raise which directive.

## Wiring (tool-result content block)

`@jini-ai/core/contracts/tool-result-block` declares `ToolResultContentBlock`, the one text/image block shape a tool result carries to a model provider. The daemon's BYOK meta-tool mapping produces it and the agent runtime's provider adapters consume it; both import this declaration rather than keeping a copy. Type-only.

`./tool-metadata/deploy-ops` and `./tool-metadata/site-backup` export factories instead of a const map,
because two of their search queries name host-owned words: the host calls
`createDeployOpsToolMetadata({ siteKeyEnvName })` and `createSiteBackupToolMetadata({ archiveLabel })` once in
its aggregator and its registration files import that bound map.
