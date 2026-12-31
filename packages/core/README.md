# `@jini-ai/core`

The Jini kernel: typed DI tokens, pack composition and lifecycle, the tool registry, redaction,
and origin/API-token auth primitives. It has zero runtime dependencies except the pinned `stemmer` (Porter stemming for tool search) and is not lifted from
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

## Usage

The root exports `AGENT_FAILURE_SECRET_SHAPE_RE` for consumers' failure-redaction policies.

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

## Writing a tool

Declare domain tools with `defineTool` and pass the result to the existing registration path.
For a native registry tool, use `id` instead of `name` and pass the definition as the
registration's `descriptor`. The handler and policy remain part of the registration.

```ts
import { arg, defineTool } from '@jini-ai/core';

const readNote = defineTool({
  name: 'read_note',
  purpose: 'Read a saved note by ID.',
  description: `Read the contents of one saved note.
Use when: The user wants the body or version of a known note.
Don't use when: The note ID is unknown. Use list_notes to find it.
Arguments: Use the ID returned by list_notes.
Returns: Read body for the text and version for a later edit.
Side effects: Reads the saved note and leaves it unchanged.
Fails when: The note is missing or the caller lacks read permission.`,
  authorization: { permission: 'notes.read' },
  sideEffects: 'none',
  inputSchema: arg.object({
    description: 'The note to read.',
    properties: {
      noteId: arg.string({ description: 'Saved note ID.' }, { minLength: 1 }),
      includeHistory: arg.optional(arg.boolean({ description: 'Include past revisions.' })),
    },
  }),
  inputExample: { noteId: 'note-123' },
});
```

- Write a purpose in the user's words, up to 160 characters. Search indexes it and shows it in
  each hit's `description`. Legacy tools use their existing description for hit text. Search
  returns five hits by default, and `describe_tool` gives the full description and schema.
- Write an opening sentence followed by the six headings in the example, in that order. Cite the
  handler or operation when documenting return fields, side effects and refusals. Use the
  agent-facing `ToolInputError` message or the actual result fields when describing failures.
  Keep `metadata.summary` for approval consequences.
- Describe every property, including nested properties, and give one usable `inputExample`.
  The builders emit JSON Schema for strings, booleans, numbers (including integers), string
  enums, arrays and objects. Object properties are required unless wrapped in `arg.optional`.
  Keep sibling tools separate unless their arguments and risk are identical.
- Use `checkToolDescription` to report issues on existing declarations. The repo guard tracks
  legacy findings in `scripts/tool-description-debt.json`. Remove the corresponding allowances
  as you migrate a declaration. Use `defineTool` for generated copy so it is checked at creation.

For shipped examples, see the [domain DNS tools](../devops/src/dns/site/tools.ts),
the [DNS change tools](../devops/src/dns/site/dns-tools.ts), the
[mail DNS tools](../devops/src/dns/site/mail-dns-tools.ts), and the
[source-control tools](../devops/src/source-control/site/agent-tools.ts).

## Entry points

| subpath | what's behind it |
|---|---|
| `./fetch` | Framework-neutral query contracts and `FetchQueryCache`; inject transport callbacks, `Clock`, scheduler and connectivity/focus ports. No React, DOM or TanStack dependency. |
| `./net` | Literal host classification (loopback, blocked and deployed API hosts) and the `FETCH_TIMEOUT_MS` classes. Pure, no Node imports. |
| `./contracts/capabilities` | Agent capability vocabulary (`CapabilityDef`, input-schema types) and the pure `findCapabilityInputError` helper. |
| `./contracts/observability` | The vendor-neutral observability vocabulary: `ObservabilityPort`, its request/DB/outbound/agent-run/operation trackers, `ErrorReport`, `TraceIds`, the product-analytics port (`ProductAnalyticsPort` and its event types, `BrowserAnalyticsContribution`) and the frozen disabled port (`createNoopObservabilityPort`, `isNoopObservabilityPort`). Guards, fan-out and vendor adapters live in `@jini-ai/observability` and `@jini-ai/analytics`. |
| `./contracts/observability-module` | Draft types for the reusable observability module: extra signals, AI cost with its source, the store, reader, exporter and route ports, and the page's tabs, panels and host-supplied slots. Types only; `@jini-ai/observability` and the SQLite trace provider implement them. |
| `./contracts/blob` | Backend-agnostic blob storage port and `StorageError`. |
| `./contracts/admin-module` | `adminPort` token and the admin module contract types (`defineAdminModule`, `AdminModule`, `AdminDescription`, port map types). Admin hosts and plugin authors import it from core; `@jini-ai/admin` consumes it. |
| `./contracts/runtime` | Fs-lock, atomic-writer, process, command, pty, http and guarded-reader port types plus pure helpers (`planCommandInvocation`, `omitEnvironmentKeys`, `collectProcessTreePids`). Node implementations live in `@jini-ai/platform`. |
| `./contracts/runtime/command` | Pure command invocation planning without loading other runtime contracts. |
| `./contracts/runtime/process` | Process snapshots, stop results and pure process-tree traversal. |
| `./contracts/runtime/startup-timing` | Startup tracing and timing without loading other runtime contracts. |
| `./contracts/runtime/testing` | Test-only in-memory fakes of the runtime ports (`fakeFileLock`, `fakeAtomicWriter`, `fakeProcessControl`, `fakeHttpFetch`, `fakeGuardedHttp`): each records the arguments it was given, in order, and does no I/O. For tests of other packages; never import from production code. |
| `./tool-search-ranker` | The one tool-search ranker every catalog uses: `createToolSearchIndex({ rows }, { fields, engine })`, `parseToolSearchQuery`, the analyzer (`splitSearchWords`, `stemSearchWord`), and the `ToolSearchEngine` port with its built-in BM25F engine (`bm25fToolSearchEngine`). The ranker owns tokenizing, query stopwords, the phrase/NEAR bonus, `matchedTermCoverage` and registration-order ties; an engine only scores analyzed terms, so a library adapter can replace BM25F without changing those. Pure, no dependency. |
| `./tool-catalog-memory` | `createMemoryCatalog(entries, { engine })`: an in-memory tool catalog ranked by `./tool-search-ranker`. |
| `./records` | `canonicalJson({ value })`, async WebCrypto `canonicalArgumentDigest({ args, crypto })`, and `CanonicalJsonError`; RFC 8785 UTF-16 key order for canonical JSON, legacy Unicode code-point order for argument digests, strict JSON validation, and lowercase SHA-256 hex. |
| `./contracts/storage` | Library-neutral storage kernel (`StorageKernel<Handle, Schema>`, generic over the host's query handle), row/value helpers, SQLite client shapes and the migration-step type. Kernels and drivers live in `@jini-ai/db`; the command/event vocabulary is `./contracts/events`. |
| `./contracts/agents` | The agent-runtime vocabulary, types only: `RuntimeAgentDef` and its closure, the model catalog and provider-model shapes, native-tool policy and run-plan types, launch results, `PromptAugmenter`, plus the data-only `RuntimeSelectionError`. `@jini-ai/agent-runtime` implements it; `@jini-ai/daemon` consumes it through `AgentRuntimePort`. No Node imports. |
| `./contracts/ai-trace` | The AI trace vocabulary and its pure helpers: `createAiTraceRecorder` (takes `now`), `normalizeAiUsage`, classification, capture with secret redaction, and the sinks. Used by the daemon, analytics and the provider plugins. No Node imports, no timers. |
| `./contracts/forms`, `./contracts/charts`, `./contracts/diagrams`, `./contracts/plugin-sdk` | What form-collection, chart, diagram and plugin providers implement. Types and pure helpers only. |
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

`./contracts/server` also holds the route vocabulary (`Result`, `jsonRoute`, `readJsonBody`, `readQuery`, `createSseStream`, origin checks). `./contracts/server/testing` is an in-memory `Server`; `./contracts/server/conformance` supplies the reusable server conformance suite with an injected test runner; `./contracts/server/verified-origin` is the canonical-origin registry.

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
| `./tool-command-validation` | The input schema is the call contract. Missing examples never block calls, and invalid examples are dropped from discovery with a separate host diagnostic. |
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
`JsonObject`, `HttpRequest`, `HttpResponse`, `RequestRedirect`, `HttpClientPort`,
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

`interpolate({ template, vars? })` fills `{token}` placeholders with string or number
values. An omitted map returns the template unchanged. Missing, null, and undefined
values leave the original placeholder in place. An empty string or zero is substituted.

`escapeHtml({ text }, options?)` and `escapeXml({ text }, options?)` accept
`EscapeMarkupOptions`. Without a context, both escape `&`, `<`, `>`, and both quotes.
Use `context: 'text'` to preserve both quotes or `context: 'attribute'` for a
double-quoted attribute value, which preserves single quotes. The default
`entities: 'named'` keeps HTML's `&#39;` and XML's `&apos;` for the apostrophe.
Use `entities: 'decimal'` to write each character selected by the context as a
decimal reference such as `&#38;`.

`@jini-ai/core/text` also exports `formatByteSize({ bytes }, { locale?, megabyteLabel? })`: 1024-based, whole B/KB and one decimal from MB up.

`redactSecrets` and `redactSecretsWithCounts` cover the core, CLI and provider rule union.
For JSON tool results, use `redactValue({ value }, { redactPii, exactSecrets })` from
`@jini-ai/core/redaction` before emitting the result. It redacts keys and strings in the value's
JSON form, including custom `toJSON` output and ISO Date strings, without overwriting entries when
redacted keys collide. BigInt values become decimal strings and cycles become `[Circular]`.
A root value with no JSON representation returns `null`. If conversion throws, the payload is replaced with `[Unserializable]`.
For `exactSecrets`, strings of twelve or more characters match anywhere.
Shorter strings require a whole token in JSON keys and values. In plain text,
non-hexadecimal secrets of six to eleven characters also match inside tokens.
Avoid using short numeric or hexadecimal credentials that may be echoed inside
another word. Plugin stdio treats all nonempty vault values as secrets except
`NODE_ENV` and `LANG`. Reserve those names for non-secret settings.

In quoted schema diagnostics such as `Unknown key: "extra"`, short field names
up to 19 characters can remain visible unless they resemble known credential
formats or match an explicit secret. Keep credentials out of field names.
Numeric phone, card and social security fields are masked when PII masking is
enabled. Identical numbers in unrelated fields retain their numeric type.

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

## Approval cards

A tool's `metadata.approval.confirmation` is a declaration. It does not raise a card by itself.

- `'policy'`: the host must wrap the registration with `applyApprovalPolicy`, imported with
  `import { applyApprovalPolicy } from "@jini-ai/core"`. With no wrapper (or other host gate) the
  tool runs with no card.
- `'plan'`: the tool's own flow is expected to ask. Check the registration you install: a direct
  registration of the same tool can run with no card.
- `'direct'`: no card unless the host has a rule for the tool, or its handler asks.

`projectToolMetadata` returns `policyConfirmationIds` (`'policy'`, `'plan'` and any entry with a
`rule`) so a host can find the tools to gate. Separately, `ToolExecutor` asks for every descriptor
with `requiresConfirmation: true`; plugin-contributed tools get it for any value but `'direct'`.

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

`@jini-ai/core/settings` also exports neutral route policy contracts and
`createCmsSettingsService`. `@jini-ai/http-kit/settings` exports the shared error responder
and its mapping type. The mounted routes and resumable event feed live in CMS admin HTTP.

`@jini-ai/cms/settings` remains a compatibility entry for the neutral core settings owner.
The former core and CMS `./settings/express` entries have been removed.


## Wiring

`./contracts/site/agent-plugins-lifecycle`, `./agent-plugins-manifest`, `./chat-core` and
`./diagnostics-observability` own their declarations; `@jini-ai/agent-plugins`, `@jini-ai/chat` and
`@jini-ai/observability` import them from here rather than keeping copies.

`./tool-metadata/<domain>` ships product-neutral tool metadata maps; a host aggregates them with its
own maps (for example the CMS host keeps `custom-credentials`, whose search vocabulary names providers). A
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

### Typed page proposals

`createPageProposals` from `@jini-ai/core/gated-mutations` specializes the existing
plan/confirm/execute ceremony. Inject the existing gateway dependencies, scoped
sidebar reader, actor resolver, atomic page writer and existing undo port.
`propose({ principalId, principalKind, proposal })` accepts
`{ kind: 'page', parentId, slug, title }`, validates the allowed parent and sibling
slug collision, and returns typed sidebar preview details without writing.

Only the authenticated local user's approval callback may call `approve` with the
reviewed plan ID/hash and proposal. Agents and API keys cannot approve. Identity and
principal kind come from the authenticated host session, never tool arguments.
`apply` uses the gateway's expiring single-use token and fresh authorization, identity
and plan checks. The receipt contains the confirming user, scope, exact plan fingerprint
and approval timestamp, with no bearer token. The writer atomically persists page and
receipt, enforcing the expected sidebar revision and uniqueness at commit time.
The returned `undoId` is passed to `undo` from an explicit authenticated user action;
the injected existing undo path checks scope and intervening changes. Permission
names are `pages.read` and `pages.create` (the host authorizer maps its vocabulary).

Keep approval-token storage private to this ceremony; a host must not expose general
token minting to an agent. Render `details.preview` in the host's sidebar review UI.
These are engine contracts: the host supplies navigation groups, rendering and durable
storage. A write failure consumes the approval as in the underlying gateway; re-plan
and request a new approval rather than retrying an uncertain write with the spent token.

## Check a goal after a saved turn

Use `@jini-ai/core/goals` for a task or chat with an outcome check and a bounded number of attempts.
Create one `GoalRecord` in your authenticated store per objective. Start at version zero, attempt
one and `state: { kind: 'running', attemptId }`. Use a unique host-issued attempt ID and retain
the binding to the actual run. Never derive the workspace or owner from model input.

```ts
const engine = createGoalEngine({ store, clock, check, mayRetry, notify, report })
const hooks = bindGoalSettlement({ engine, attempt, runId, report })
await hooks.afterRun(await lifecycle.waitForTerminal({ runId }))
```

For chat, pass `hooks.onTerminal` to the turn's `RunHandlers`. The check is read-only and can
run concurrently. It returns `met`, `blocked`, or `retry` with a prompt. Block on uncertain
writes or missing evidence. `mayRetry` must verify current policy, including outstanding approvals.
Cancellation stops the goal. A failed check or storage operation leaves recovery to the host.

Notify renderers after a committed change. `createFeatureChangeSignal` uses the host event bus
to publish an empty workspace-specific invalidation. Forward only that invalidation through
your authorized renderer bridge. A window can read the queued version and ask the trusted host
to call `engine.claimOnce({ key, version, attemptId })` with a fresh attempt ID. Only the winner
receives a prompt. Send it through the usual approval and dispatch path and bind the returned
attempt to its run. A claim reserves one attempt. If delivery is uncertain, reconcile the
attempt with saved runs before taking any further action.

The store must compare all key fields and the saved version atomically, check current authority
and the deadline when reserving a retry, and advance the version on every mutation. Keep versions
monotonic even across process restarts. A missing or stale row returns false. Notification failure
is reported separately so it cannot cause a second claim.
