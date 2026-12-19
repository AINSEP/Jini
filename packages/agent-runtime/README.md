# `@jini-ai/agent-runtime`

Runtime-side content and execution code for agent-driven artifact
generation: brand-agnostic craft knowledge and portable skill packages
(both product-neutral per root `AGENTS.md`) plus a real TypeScript runtime
surface — the `runtimes/` -> agent-runtime adapter registry/detection/
launch/stream-parser port and the `agent-protocol/` ACP + pi-rpc subprocess
transport (see `src/index.ts`'s own header comment and the archived provenance ledger's
"Barrel merge" section for the full inventory), plus `src/model-registry.ts`
below. This top-level blurb has historically lagged that TS surface's
growth — treat `src/index.ts` and the archived provenance ledger as the source of truth
for what's actually implemented.

## `src/model-registry.ts`

The provider/model/agent-picker vocabulary (`ModelProvider`,
`ModelCatalogOption` — exported as `ModelOption` is already taken by
`agent-protocol/acp/models.ts`'s narrower ACP-probe shape —,
`AgentDefinition`, `AgentDiagnostic`, `CredentialStatus`, ...) and a handful
of pure helpers (credential-status resolution, model-list merging, a stable
model-catalogue cache key, model-choice normalization against a live
catalogue) for any consumer building a "pick a model/agent" UI — e.g.
`@jini-ai/chat-react`'s `features/model-picker/` slice. Distinct from
`src/registry.ts` (the static `BASE_AGENT_DEFS` CLI-adapter catalog). See
the archived provenance ledger for full provenance.

## Archived craft and skill content

The former craft rulebooks and portable skill documents are archived with the extraction records. No runtime loader or build asset-copy step reads them, so they are outside this package's distributable surface. Source execution code and provider/cache APIs remain described below.

## Runtime APIs and subpaths

Public functions, constructors, stream methods and custom ports use at most two
argument objects: required inputs first, optional controls second. Existing
names are retained, but positional callers must migrate together with their
port implementations. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/agent-runtime/API.md) for current examples and
[API.md](https://github.com/AINSEP/Jini/blob/main/packages/agent-runtime/API.md) for the current public contracts.

Omit optional properties to use their defaults; exact optional-property types
exclude explicitly assigned `undefined`. Model parsers accept `{ stdout }`.

| Import | Runtime | Surface |
| --- | --- | --- |
| `@jini-ai/agent-runtime` | Node | CLI registry, launch/detection, protocols, providers, tool turns and caches |
| `@jini-ai/agent-runtime/providers/tool-turn` | Node | Provider-neutral tool turns, replaceable adapters, Gemini schema helpers |
| `@jini-ai/agent-runtime/model-catalog/cache` | Universal | Instance-owned discovery cache and model union |
| `@jini-ai/agent-runtime/providers/sse-decode` | Universal | Inbound SSE frame decoder over an async iterable |
| `@jini-ai/agent-runtime/providers/credentials` | Universal | Bring-your-own-key credential resolution: request-supplied first, then a host-stored row through an injected `readStored` |
| `@jini-ai/agent-runtime/provider-env` | Node | Per-CLI provider keys: hold credential-shaped env names out of CLI children and forward only each CLI's opted-in names |

Browser consumers import the universal subpaths directly. The package root and
provider adapters load Node modules. Provider PKCE adapters delegate protocol
operations to `@jini-ai/oauth`; the host still owns endpoint policy, credentials,
callback handling and persistence. None of these entries selects a site layout.
OAuth is a regular runtime dependency because the root statically imports its
redaction and PKCE helpers; consumers receive it automatically on installation.

## Design decisions

- [Provider adapters preserve native continuation and tool events](docs/decisions/DR-001-provider-native-tool-lifecycle.md).

Provider network predicates now live in `@jini-ai/platform/net`; secret redaction lives in `@jini-ai/core` and takes `{ input }` with `{ exactSecrets }`. Runtime no longer re-exports those utilities. Core's conservative policy retains model/request identifiers and returns categorized redaction markers. Model catalog hosts pass core `Clock` (`nowMs()`); ACP transport values use `UnknownRecord` to avoid claiming validated JSON.

PKCE providers pass `{ verifierBytes: 64 }` to the main OAuth API. Fixed-issuer token operations use its URL guard, bounded parser, timeout, redirect refusal and typed errors; the runtime maps normalized tokens into its existing persisted provider DTO. Pending callbacks use the main storage factory with an explicit exclusive expiry option and an unref scheduler. The cache is bounded to the main 256-entry default. The conversion report remains in the repository for relocation and is excluded from package files.

## Wiring

- **App-owned Codex sessions**. The persistent local server preset uses `codex-state` under
  the host's data directory by default. Direct hosts can pass their data directory via
  `createNativeAgentRuntime({ env: process.env }, { appDataDir })`, then use
  `createAgentRuntimeBindings({ runtime })`. Set `codexSessionStoreDir` at either seam to
  override the entire store path. That store holds `sessions`,
  `archived_sessions`, `sqlite`, and `run-homes`. Every run stages a fresh home and uses the
  same SQLite directory on create and resume. The native login still comes from the host's
  `CODEX_HOME`. If unset, staging uses the Full CLI login-shell home when available, then
  `~/.codex`. Operator rollouts and indexes are not linked or imported by staging.
  After each run, cleanup removes credentials and config from its home but leaves the
  rollout links. The cleanup sweep reads up to 32 directory entries and 128 SQLite rows at a
  time. Unchecked aliases stay in place, and index changes invalidate unfinished checks.
  Indexed aliases and rollout files are retained for resume. Without a private root, staged
  rollouts and SQLite are temporary, and staged runs do not publish or accept resume references.

- **Provider tool turns / BYOK** (`@jini-ai/agent-runtime/providers/tool-turn`): the host calls
  `runProviderToolTurn({ protocol, adapters: providerTurnAdapters, apiKey, model, system, messages, tools, executeTool, onEvent }, { baseUrl, maxTokens, maxToolTurns, signal, getToolSnapshot, onSchemaFallback, onUnexposedToolCall })`
  directly — no host wrapper. The host injects `executeTool` (its own tool surface/executor),
  `onEvent` (its transport), any product policy values (e.g. its meta-tool `maxToolTurns`, a
  visitor `maxTokens` cap, a stored-credential `baseUrl`) and may replace any entry of `adapters`
  (tests inject a fake adapter here instead of mocking the module). A stored free-form provider
  string is narrowed with `resolveProviderProtocol({ provider })` (null when no adapter matches).
  The OpenAI chat-completions adapter (`providers/openai-chat.ts`) sends `max_tokens` for every
  model except the gpt-5, o1, o3 and o4 families, which get `max_completion_tokens` instead
  (`usesMaxCompletionTokens` in `src/providers/token-params.ts`). A host proxy or gateway with a
  strict request schema must therefore accept `max_tokens`.

- **Stored-credential live Claude models** (`@jini-ai/agent-runtime/model-catalog/live-discovery`):
  the host creates ONE instance per app lifetime with
  `createLiveModelDiscovery({ resolveCredential, defaultBaseUrl, clock, discover })`, binding
  `discover: (required) => fetchLiveClaudeModels({ ...required, warn })` with its own `warn(message)`
  log sink (the engine never writes to the console; the host adds any log-line prefix)
  — the TTL cache is instance-owned, never module state. The host injects `resolveCredential` (its
  own stored execution-credential read + decrypt for `{ workspaceId, principalId }`, `null` when
  absent), `defaultBaseUrl` (its provider catalog's Anthropic endpoint) and `clock`; its agent-list
  handler merges the result into the static list with `unionModels({ fallback, live })`.
- **CLI inventory cache** (`@jini-ai/agent-runtime/cli-probe-cache`): the host calls
  `createCliProbeCache({ initial, probe }, { expiresAt, retryAfterMs })`, injecting `initial` (the
  empty/placeholder snapshot), `probe` (its detection/inventory port) and optionally the catalog
  expiry reader and failure cooldown (e.g. `MODEL_CATALOG_TTL_MS`/`MODEL_NEGATIVE_TTL_MS`). HTTP
  readers call `read({})`; Rescan calls `read({ force: true })`. The probe gets a second argument,
  a `CliProbeProgress` port: a probe that drives `collectSettledAgents({ stream, current, progress })`
  over `runtime.detectAgentsStream({}, { force })` publishes each agent as it settles, so readers are
  served the fast agents mid-scan and `isPending({ key: agentId })` is true only for the agents still
  probing. `isPending({})` stays scan-wide; a probe that never publishes keeps today's behaviour.
- **Custom instructions overlay** (`@jini-ai/agent-runtime/custom-instructions`): the host injects
  `settingsRepo`, `getEffective` (from `@jini-ai/core/settings`), `instructionsNamespace` (its
  settings namespace holding the `custom` key), `warn(message, error)` (its log sink for the
  fail-open read; the host adds any log-line prefix) and optionally `settingsReady`. The daemon builds one
  `createCustomInstructionsCache({ ...deps, workspaceId })`, calls `refresh()` before each run and wires
  `readOverlay()` into `PromptAugmenter.systemOverlay()`; BYOK turns call
  `resolveCustomInstructions` + `formatCustomInstructionsOverlay` directly.
- **Native permission layer saves** (`@jini-ai/agent-runtime/native-permissions`): a host reads its
  stored permission layer raw (for example with `readUserLayerObject` from `@jini-ai/core/settings`)
  and calls `patchNativePermissionLayer({ raw, defaults, agentId?, capabilities?, enabled?,
  masterSaveFields? })`, injecting `defaults` (its product permission defaults) and
  `masterSaveFields` (fields stamped on a master-level save, e.g. a migration marker), then writes
  the result back through its settings `set`.

## Server-held model credentials

Import `createModelBroker` and `providerWire` from
`@jini-ai/agent-runtime/providers/model-broker` in a Node host. The broker does not mount routes
or change the BYOK tool-turn path. It sends a single native streaming request and relays the SSE
without turning tool calls into Jini events.

| Protocol | Native suffix after the provider ID | Required request fields |
| --- | --- | --- |
| Anthropic Messages | `/v1/messages` | Bound `model`, `stream: true`, `max_tokens`, `messages` |
| OpenAI Chat Completions | `/chat/completions` or `/v1/chat/completions` | Bound `model`, `stream: true`, one of `max_completion_tokens` or `max_tokens`, `stream_options.include_usage: true`, `messages` |
| Gemini streamGenerateContent | `/v1beta/models/{model}:streamGenerateContent` | Bound model in the path, `generationConfig.maxOutputTokens`, `contents`. Query may be empty or `?alt=sse`. |

Pass `handle({ request, route: { providerId, suffix } })` an unconsumed Web `Request` and the
matched native suffix without its query or the host mount prefix. Reject duplicate credential
headers at the raw HTTP boundary before constructing the request. Connect the request signal to
the client disconnect and cancel the response reader if forwarding stops. The broker does not
forward caller headers or query parameters as upstream configuration. Admission is limited to
single-candidate streaming with supported native fields and client-defined function tools.
Inline images are allowed. Provider-hosted files, external image URLs, hosted tools, and provider
cache references are not delegated by these grants.

`authorize` returns a live, request-bound grant with a canonical public HTTPS origin, a stable
grant identity and opaque scope, model/protocol/output limit, expiry in Unix milliseconds, and
a rate snapshot. It may be called repeatedly, including while no stream data arrives. Do not read
the request body in this port. `resolveKey` receives only the binding and an abort signal.
Use the default DNS-pinned TLS transport in production.

`ledger.append` must durably and atomically admit an intent before egress and enforce uniqueness
on `(scope, requestId, kind)`. Return `'duplicate'` for a uniqueness conflict. Enforce any host
quota at intent admission. On a clean native terminal sequence the broker records at most one
completion before releasing the finish frame and its tail. No completion means the outcome is
unknown. Never retry automatically. A completion can still have a null estimate when its evidence
or rates are incomplete. Estimates are exact decimal strings of integer micro-USD, not invoices
or hard spending caps. Gemini thinking tokens are counted in the estimate, but the upstream
`maxOutputTokens` field is not a cap on billed thinking.

After installing the candidate tarball in a host fixture, run the
[separate host smoke](../../examples/minimal-host/smoke/model-broker.mjs) with Node. It resolves the
published subpath and verifies independent session auth and ledger wiring without vendor calls.

## Provider keys for CLIs

By default a CLI child inherits whatever the host passes it. Hosts that keep provider keys
(`EXAMPLE_API_KEY`, `…_TOKEN`, `…_SECRET`) in their own environment should instead hand each CLI
only the names its owner opted in. `@jini-ai/agent-runtime/provider-env` does that:

```ts
import { holdProviderEnvironment, createProviderEnvPolicy, loginShellEnvReader } from '@jini-ai/agent-runtime/provider-env';
import { readLoginShellEnvironment } from '@jini-ai/platform/child-environment';

// At boot, before spawning anything: move allowed credential names out of process.env.
const policy = createProviderEnvPolicy({ deniedPrefixes: ['ACME_'] }); // add the host's own namespace
const source = holdProviderEnvironment({ env: process.env }, { policy });

const runtime = createNativeAgentRuntime({ env: process.env }, {
  providerEnv: {
    cliProviderKeys: () => settings.cliProviderKeys, // e.g. { opencode: ['EXAMPLE_API_KEY'] }
    loginShell: loginShellEnvReader({ read: readLoginShellEnvironment }), // or null: no login-shell read
    policy, source,
  },
});
// Per run: only this CLI's names, for the executor's credentialEnv. strict throws on any diagnostic.
const { env, diagnostics } = await runtime.providerEnv!.credentialEnv({ agentId: 'opencode' });
```

- **Policy.** A name is a credential when it matches a pattern (defaults: `_API_KEY`, `_TOKEN`,
  `_SECRET`, compared upper-cased; hosts add patterns or replace the defaults). Only upper-case,
  at most 128-character credential names can be opted in, and never `JINI_`, `NODE_`, `LD_`,
  `DYLD_` or `…_PROXY` names, plus whatever the host denies. Each CLI gets at most 16 names
  (`maxNamesPerAgent`).
- **Values.** The login shell is read first, so `~/.zshrc` / `~/.bash_profile` exports work for a
  GUI-launched host and a rotated key applies on the next call. Names it lacks come from the
  boot-held `source`. Nothing is cached. A blank value, a value over 4096 characters, or one with
  a line break or NUL is treated as unset. The login shell is not started when nothing is selected.
  `loginShell` is required: a Node host adapts `readLoginShellEnvironment` from
  `@jini-ai/platform/child-environment` with `loginShellEnvReader`, and tests or shell-less hosts
  pass a fake or `null`. agent-runtime cannot import platform itself (engine layering allows only
  core and protocol), and a required port means no host loses `~/.zshrc` exports by omission.
- **Children.** With the `providerEnv` option, `runtime.hostEnv` has every credential-shaped name
  removed, so detection, model probes and launches never inherit one. Detection and probes get
  each CLI's opted-in values merged under their `configuredEnv` (a caller's explicit entry wins).
  `childEnv({ agentId, hostEnv })` returns a complete child env for hosts that spawn directly.
- **Diagnostics.** Every opted-in name that does not reach its CLI yields a diagnostic with a
  stable code (`PROVIDER_ENV_UNSET`, `PROVIDER_ENV_INVALID_VALUE`, `PROVIDER_ENV_NAME_NOT_ALLOWED`,
  `PROVIDER_ENV_TOO_MANY_NAMES`, `PROVIDER_ENV_UNKNOWN_AGENT`) and a message that names the
  variable and the fix. Values are never logged, thrown or echoed; an entry that is not shaped like
  a variable name or agent id is not echoed either, in case a value was pasted there. A failing
  login shell or source reads as unset and its error text is dropped.

## Filesystem access levels

`RuntimeBuildOptions.filesystemAccess` selects how much of the machine a Claude Code run with a `filesystemRoot` can touch.

- `'restricted'` (default, also when omitted): the strict policy. Reads stay inside the root, home and shared temp are denied, writes go only to the root and private temp. Use this for hosted and shared sessions.
- `'local-full'`: for owner-only local chats. Reads and writes are open, the network is not filtered, local ports can bind, `open` and `osascript` work. Credential stores (`LOCAL_FULL_SECRET_PATHS`) stay denied for read and write, and the agent's own settings, managed settings and generated MCP config stay denied for write. Host deny rules still apply. Deny rules and the sandbox both hold under `bypassPermissions`.

For `local-full`, supply the workspace root and a supported Claude Code installation on macOS or Linux.
The daemon refuses launch if it cannot confirm support or apply the policy. Host sandbox read and write
denials are retained independently. An omitted access level keeps the existing provider fallback.

### OpenCode model provenance

OpenCode catalogs can expose `configuredProviders` as provider IDs with source
`config-file`. Jini verifies the IDs with `opencode debug config` in the launch
scope so OpenCode applies its own config layers. Read the fields from
`probeAgentModels().catalog` or a detected agent's `modelCatalog`. A successful config probe with
no providers yields an empty array. The field is omitted when verification is
unavailable. Provider settings and credentials are never returned.

`recentModel` reports the last model recorded by OpenCode with source `history`.
It stays separate from configured providers and catalog rows. A recent model can
still supply the default selection when settings leave it unspecified and the
catalog verifies the model ID.

### OpenCode startup timing

Replay an OpenCode CLI run's `startup-timing` events from the daemon run log.
Each mark includes a phase and monotonic `elapsedMs` since launch began.
`model.discovery` brackets Jini's model selection, including cache hits and
cold probes. CLI-parity runs that delegate selection emit
`model.discovery-skipped`. `process.spawn` brackets the spawn request and
confirmation. `stream.first-stdout` marks the first byte, and
`stream.first-provider-output` marks the first parsed model text or tool call.
OpenCode's JSON stream can buffer model output, so this measures when Jini
observes the first output. Hosts can also receive marks through `startupSpanSink`.

On a dev machine with an installed, authenticated OpenCode CLI, run
`node packages/agent-runtime/scripts/time-opencode.mjs "Reply with exactly: OK"`.
This runs bare `opencode run` twice in the current directory and prints spawn,
first stdout, and total elapsed milliseconds for each invocation. The first
sample is cold relative to the second. Existing CLI and provider caches are
left in place.
