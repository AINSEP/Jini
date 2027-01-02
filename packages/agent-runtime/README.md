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

`detectAgents` and `detectAgentsStream` accept an optional `preferredAgentIds`
(for example the agent the user has selected). Version, help, sign-in and model
checks for those agents run ahead of the other agents' checks, so their rows
settle first; the other agents are still checked. A run that is launching takes
the same priority for its own agent without any option. The stock server does not pass `preferredAgentIds`, because it does not know the user's choice. Launches already get priority, and a host that knows the choice passes it.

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
- **CLI option check**: `ensureAgentCapabilities` reads a CLI's `--help` once per launch path (15 s
  limit). A failed or timed-out check leaves the flags unknown, not missing, and the next run checks
  again. A Claude live session still starts with the delete approval card; a CLI that rejects one of
  its flags exits before any prompt, and the run is refused unless the person allows deleting without
  the card. `capabilityProbeFailureFor` returns the last failure.
- **CLI inventory cache** (`@jini-ai/agent-runtime/cli-probe-cache`): the host calls
  `createCliProbeCache({ initial, probe }, { expiresAt, retryAfterMs })`, injecting `initial` (the
  empty/placeholder snapshot), `probe` (its detection/inventory port) and optionally the catalog
  expiry reader and failure cooldown (e.g. `MODEL_CATALOG_TTL_MS`/`MODEL_NEGATIVE_TTL_MS`). HTTP
  readers call `read({})`; Rescan calls `read({ force: true })`. A caller that must not act on older
  data calls `fresh({})`: it resolves with a scan whose probe starts after the call, or rejects with
  that scan's error, in both modes. The probe gets a second argument,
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

### Keys a person saves once

A person picks a CLI and a provider, pastes the key into a secure card once, and every later run of
that CLI gets it. Each CLI's providers are in `providerKeys` on its definition: today OpenCode
(`opencode`, `opencode-acp`), with every provider of the models.dev catalog. Google Gemini is saved as
`GOOGLE_GENERATIVE_AI_API_KEY` (also read from `GEMINI_API_KEY`). The host supplies the store.

```ts
import { AGENT_DEFS, createNativeAgentRuntime } from '@jini-ai/agent-runtime';
import { createCliProviderKeySaveAdapter } from '@jini-ai/agent-plugins/connect';

// 1. Save: the `credential_save` kind 'cli-provider-key', target "opencode/google".
const cliProviderKey = createCliProviderKeySaveAdapter({
  toolId: 'credential_save', app, cards, surfaceExchanges, askThenReport,
  clis: () => AGENT_DEFS,
  authorize: ({ ctx }) => requireCredentialPermission(ctx),
  // Seal it, for example in a `@jini-ai/platform/secrets/credential-sets` row per CLI, provider and name.
  save: ({ agentId, providerId, envName, value }) => keyStore.put({ agentId, providerId, envName, value }),
});
// Pass it as `adapters.cliProviderKey` to `buildCredentialSaveRegistrations`.

// 2. Read: asked per CLI on every probe and run; nothing is cached.
const runtime = createNativeAgentRuntime({ env: process.env }, {
  providerEnv: {
    cliProviderKeys: {},
    loginShell,
    // Omit names with no saved key. Reject when a saved key may exist and cannot be read.
    savedKeys: (selection, { signal }) => keyStore.read(selection, { signal }),
  },
});

// 3. Run.
const { env, diagnostics, fingerprint } = await runtime.providerEnv!.credentialEnv(
  { agentId: 'opencode', providerId: 'google' }, { strict: true },
);
await executor.run({ runId, agentId: 'opencode', prompt, cwd }, { credentialEnv: env });
```

- **Provider selection.** Pass the selected model’s provider ID to `credentialEnv` or `childEnv`.
  The store must honor that ID even when providers use the same variable name. Omitting it retains
  CLI-wide resolution for discovery and existing integrations.
- **Opt-in and order.** Saving is the opt-in: no `cliProviderKeys` entry is needed. Only the exact names
  in the CLI's table count. For each name the saved key wins, then the login shell, then the held map.
- **Failures.** A read that rejects, or takes longer than `savedKeyTimeoutMs` (5 seconds), passes no
  value under that CLI's table names and reports `PROVIDER_ENV_SAVED_KEY_UNREADABLE`.
- **Policy.** `savedKeyPolicy` (by default `policy`) applies to saved names, so a host can block a prefix
  for inherited variables and still allow a saved key. Engine, loader and proxy names stay denied.
- **Without the native runtime.** `createProviderEnvResolver(..., { savedKeys })` alone gives the same
  values from `resolve()` and `credentialEnv()`.
- **Running sessions.** A process already running keeps its environment. Jini's own live-session and
  model-probe keys include the child environment, so a changed key starts a fresh one. A host with its
  own cache keys adds `fingerprint` (from `credentialEnv`, or `fingerprints` from `resolve`).
- **Removal.** `credential_save` removes nothing, as for its other kinds. Delete the row in the store (or
  from the host's own screen); the next run is without it.

#### Providers with several values

A provider such as Azure, Bedrock or Vertex has `fields`: named variables, each `secret` or plain
(a region, resource name or host). `requiredOneOf` lists alternative credential groups. The card asks
for every field, saves each filled one with its own `save` call, and leaves a blank one as it was (remove
a stored value from the host's own screen). Plain saved settings reach the CLI like keys do. A catalog
can only introduce setting-shaped names (`…_API_KEY`, `…_REGION`, `…_HOST` and so on), never `PATH`,
`NODE_…`, `LD_…`, `DYLD_…` or a proxy.

`savedKeys` is asked for every variable name in the table (a few hundred), so read them in one query. If
it rejects, no value is passed under any table name, including an opted-in one from the login shell.

#### A settings screen

```ts
import { OPENCODE_PROVIDER_KEYS } from '@jini-ai/agent-runtime/provider-env';
import { listProviderKeys } from '@jini-ai/core/provider-keys';

const page = listProviderKeys(
  { providers: OPENCODE_PROVIDER_KEYS, savedNames: new Set(await keyStore.names({ agentId: 'opencode' })) },
  { query: 'mistral', limit: 20, offset: 0 },
); // { providers: [{ providerId, label, helpUrl, envName, fields?, saved }], total }
```

The assistant looks a provider up through `credential_save`: a target that is only part of a name is
refused with up to eight matching targets.

#### A fresher catalog

The shipped list is a snapshot (refresh it with `scripts/generate-provider-catalog-snapshot.ts`). A host
can pass a newer one to both the reader and the card:

```ts
import { fetchModelCatalog } from '@jini-ai/agent-harness';
import { opencodeProviderKeyTables } from '@jini-ai/agent-runtime/provider-env';

const providerKeys = opencodeProviderKeyTables({ catalog: await fetchModelCatalog() });
createNativeAgentRuntime({ env: process.env }, { providerEnv: { cliProviderKeys: {}, loginShell, savedKeys, providerKeys } });
const clis = () => AGENT_DEFS.map(def => (providerKeys[def.id] ? { ...def, providerKeys: providerKeys[def.id] } : def));
```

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

`configuredDefaultModel` reports the model declared by the same effective settings probe
with source `config-file`. It is omitted when the probe has no verified default.

`recentModel` reports the last model recorded by OpenCode with source `history`.
It stays separate from configured providers and catalog rows. Neither recent
history nor the CLI's configured default selects a model for an unpinned run.

### OpenCode launch defaults

For `opencode` and `opencode-acp`, omit `model` or pass `default` to request a live
free offer. Both transports prefer `opencode/big-pickle`, then the first
recognized free offer from the CLI. Positive token rates count as paid. Missing
or zero rates alone leave pricing unknown. A missing or stale list cannot
authorize a default. If no free offer is found, launch stops before the prompt
and the daemon reports `AGENT_MODEL_UNRESOLVED`. This also applies in CLI parity mode.

- Read `defaultModelResolution` and each model's `pricing` from discovery. The
  catalog also exposes the effective default ID as `defaultSelectionId` when
  available. Display the current answer and keep the user's Default selection
  distinct from an explicit model choice. The live list can change by launch.
- Hosts can set `openCodeDefaultModel` in the second argument to
  `createAgentExecutor`. Pass the same setting in the discovery context for
  picker agreement. An override names a concrete model and may incur charges.
- Keep passing an explicit `model` as before. When resuming, pass
  `resumeSessionId` and the chat's known starting model as `resumedModelId`.
  Leave the latter absent or set it to `default` for old Default chats.
  Explicit picks take precedence over session metadata and the host setting.
- CLI resume passes both `-s` and `-m`. ACP loads the session, compares its
  active model and applies the selection before prompting. A rejected or
  mismatched selection stops the turn. A host binding ACP directly should pass
  the agent ID and resolved model. A host assembling argv directly should call
  `resolveModelForLaunch` before `buildArgs`.
- The run log records the request as `starting_model`. Prefer `observed_model`
  and later `model_switch` events for the model the adapter actually reported.
  When the CLI returns no model metadata, only the requested ID is known.

### Resuming a session on its own model

A CLI that resumes a session without a model can switch to its current default. Both
Codex and Claude Code do. So a host saves what the session started on.

- **When a session starts**, save the `model` that `resolveForLaunch` (or
  `resolveModelForLaunch`) returns, including the value `default`. With
  `createAgentExecutor`, save the `model` of the run's `starting_model` status event,
  or `default` when the run emits none. Also save whether the person left the model
  on Default.
- **When it resumes**, pass the saved value as `resumedModelId` beside
  `resumeSessionId`, and `resumedModelWasDefault: true` if the person left it on
  Default. `default` resumes on the CLI default, under the same rules as a new
  session. Any other id is kept, even when the CLI lists no models. Only an automatic
  choice that a live list no longer names is chosen again. An explicit `model`
  takes precedence.
- **For an old session with nothing saved**, pass neither. Codex is then looked up in
  its thread index, and Claude Code in its transcript. Each names the model of the
  session's last turn. Checked against Codex 0.177.3 and Claude Code 2.1.346.
- **When the record does not say**, the launch is refused with
  `ResumedModelUnknownError`, whose `code` is `AGENT_RESUMED_MODEL_UNKNOWN`. The
  daemon puts that code on `AgentExecutorError` and on the run's error event. Start a
  new session and send the chat history with it. Do not retry the resume.

In CLI parity mode a run with no model still leaves the choice to the CLI, so save and
pass the model there too. OpenCode follows the rules above this section instead.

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

With an installed OpenCode CLI and access to the selected model, run
`node packages/agent-runtime/scripts/time-opencode.mjs --model provider/model "Reply with exactly: OK"`.
This runs bare `opencode run` twice with JSON output and reports spawn, first stdout, first
provider output and total elapsed milliseconds. Compare `spawnMs` with the daemon's
`process.spawn` end mark and the two output timestamps with the corresponding stream marks.
CLI setup frames count toward first stdout. Provider output requires a complete text or tool
frame, and an invocation that reports a provider error is excluded.

Use the same model, prompt, project contents and CLI version for both launch paths. For a
cold versus warm comparison, start each path with a separate empty CLI cache and data
directory, then reuse them for its second run. Use fresh conversations in both runs.

## Delete approval before execution

Opt in at the executor boundary. Hosts that omit the binding keep their current dispatch.
Use a fresh signal per turn and abort it on cancellation, disconnect or turn completion.
The Node entry exports the following contracts and factories.

```ts
import {
  createMcpDeleteHook, createNativeDeleteHook, executeNativeWithPolicy,
  type DeleteApprovalPort, type DeleteBinding,
} from '@jini-ai/agent-runtime';

function bindDeletes(port: DeleteApprovalPort, workspaceRoot: string, turnId: string, signal: AbortSignal) {
  const binding: DeleteBinding = {
    port, workspaceRoot, turnId, signal,
    paths({ name, input }) {
      if (name === 'list_files') return null;
      if (name !== 'delete_files') throw new Error('Unknown operation');
      const paths = (input as { paths?: unknown }).paths;
      if (!Array.isArray(paths) || !paths.every(p => typeof p === 'string')) throw new Error('Invalid paths');
      return paths;
    },
    singleInput: (_, realPath) => ({ paths: [realPath] }),
  };
  return {
    provider: { deleteApproval: binding },
    mcp: { deleteApproval: createMcpDeleteHook(binding) },
    native: { deleteApproval: createNativeDeleteHook(binding) },
  };
}
```

Pass `provider` as the options to `runProviderToolTurn`. The built-in adapters prepare all
published calls in one assistant message before ordered dispatch. Custom adapters should
await `executeTool.prepareMessage?.(calls)` and execute those same call objects in order.
An adapter with only one call and an MCP transport with only one `tools/call` each get
one decision for that request, including all its paths. Pass `mcp` to `createMcpToolServer`
or `assembleRunToolHost`. A bridge with access to a complete message can call
`prepareDeleteMessage(calls, binding)` directly and invoke each returned action once with
its single-target executor. Explicit null selects ordinary dispatch. Never infer a batch
from time, concurrent requests or model-generated IDs. Each subsequent round-trip gets
a fresh check. A provider decision can include `allowDirectoryForTurn` with the absolute canonical path
of an ancestor of an approved target below the workspace root (never the root itself). Only descendants are covered.
Validation and freshness checks still run. The grant expires on turn end or abort.

The trusted tool catalog owns path extraction and reconstruction. Classify every operation,
including aliases, reject malformed input, preserve required options and validate each
single-target request. Preserve normal authorization and audit in the executor. Only bind
handlers that delete the specified directory entry without following links, report failures
by throwing or returning a tool error, and can accept an absolute path.

`DeleteApprovalPort.requestApproval(proposal, { turnId, workspaceRoot, signal })` returns
a promise of `{ approved: boolean, reason?: string, expired?: boolean }`. A card nobody answered in time sets
`expired: true` (or `reason: 'expired'`) and is reported with code `EXPIRED`. Withdraw the card when the signal
fires. Only literal true authorizes execution. Optional `validatePath(realPath, workspaceRoot)`
returns a promise of `{ ok: true }` or `{ ok: false, path, code, reason }` after the engine's
containment check. A validation failure rejects the set before prompting. A targets card
lists requested and canonical paths, source, existence, kind, byte size or directory entry
count, link text for symlinks and a device/inode/mtime revision. It never reads file contents.
The resolver canonicalizes parents, rejects traversal and uses lstat on the last segment.
`readDeleteRevision(target)` uses nanosecond mtime precision. Changed entries return
`fingerprint-changed` with code `CHANGED`. Other outcomes are `deleted`, `missing`,
`error` and `cancelled`. Approved items run independently without rollback.

### Native tools

A chat host can pass `personalToolApproval` and `nativeDeleteApproval` independently as
executor options. The browser integration uses the first port to apply the Approval cards
settings to each call. It uses the current action summary and a target label from a matching
lookup result where available. The latest confirmed tab origin is included on any card.
Actions that can navigate clear the known origin and label until the browser confirms the
tab again. A batch is one indivisible call. Mixed or unknown sites cannot earn a reusable grant.

Ordinary browser actions use their own switch. Earlier, the adapter used site grants
for clicks, typing and form input. A second call can wait on a site grant, but it still belongs to its own tab.
That distinction still matters when an approval is pending. Each protected call now has its
own decision. A scheduled approval covers exactly its call, never the next action on this site.

The previous rule for the other tools was:

> Uploads, scripts, shortcuts, browser selection and future tools all need a fresh answer.

Those actions now use the same classifier as other browser tools. The earlier rule for
the bridge was: A remote hint cannot promote a browser action into the no-confirmation read set.
Reviewed reads still control the read grant.

The second option accepts a `DeleteApprovalPort`. Live sessions hold each request while
the host decides. Calls announced together in one assistant message share one card.
External targets require individual review. A directory grant lasts for the current turn
and covers resolved targets within that directory. Each raw command needs its own approval.
Omit both options to retain the original session behavior.

#### Direct native execution

Call `executeNativeWithPolicy({ operation, execute }, native)` **before** launching a tool.
Supply `{ kind: 'native', tool, paths }` for native file deletes or
`{ kind: 'shell', command, cwd }` for shell requests. The callback receives the approved
operation and its targets. Execute only the supplied operation, which may have been split
and rewritten to one canonical operand. Throw on failure. Never replay the original command
after the hook returns. Empty outcomes represent a completed command without enumerated
targets. For overwrites, deleted refers to replacement of the previous state.

The shell classifier is an approval aid. **The sandbox is the security boundary.** Only a
small literal read-only grammar passes. Simple removals and overwrites use targets.
Computed sets such as Git worktree changes and recursive find expressions, expansion,
interpreters, pipelines and unknown syntax require a `raw-command` card showing the
verbatim command, cwd and reason. Raw approval has no per-path guarantees. Never grant it
from directory consent. Deny it when the sandbox cannot constrain its effects. A host must
enforce no-follow semantics at the actual syscall, including ancestor confinement. A revision
check before a remote handler or subprocess launch cannot make that later syscall atomic.
Post-execution receipts cannot implement this port. Disable unsupported native fallbacks
when pre-launch control is required.

### Native tool consent in headless hosts

Call `planRun` before preparing credentials, MCP mounts, or a child process. An
`ASK` verdict means the run needs explicit consent for the returned capability
keys. A host with a consent UI can display those keys to an authorized user and
then replan with the approved policy. If consent is declined or unavailable,
return a refusal and stop the launch.

A host without a consent UI can bind the same planner with a host lock:

```ts
import { planRun } from '@jini-ai/agent-runtime/native-tool-policy';

function planHeadlessRun(input: Parameters<typeof planRun>[0]) {
  return planRun({
    ...input,
    host: { ...input.host, locked: input.host?.locked ?? 'approval_prompt_unavailable' },
  });
}
```

Start the child only on `RUN`. When consent would have been needed, this binding
returns `SETUP` with `reason: 'host_locked'` and the affected keys.

## Running AI tests in Codex Cloud

The Codex agent in the task supplies the assistant replies. The application still owns the
conversation, tools, approvals and run trace. Use an isolated, unpackaged Node test host
in the same task container as the shell. No model key or local model CLI login is needed.

1. Install the matching Jini packages, including `@jini-ai/agent-runtime` directly for its
   `jini-driver` bin. Run `export JINI_EXTERNAL_DRIVER=1 JINI_DRIVER_DIR="$(mktemp -d)"`
   in the shell that starts the test app. Keep that directory setting for the driver commands.
2. In the **test host only**, add `allowExternalDriver: true` to the server's
   `agentExecutor` config. Keep the existing `mcpJsonInjection` settings, including
   the run credential and visible tool IDs. Hosts that supply their own runtime to
   `createAssistantHost` can use the binding below. That host sets up its own bridge.
3. Start a normal chat with agent ID `external-driver` and the default model. Leave the
   app running. Read the actual prompt and tool descriptions with `pnpm exec jini-driver next`.
   Use the returned step ID for each command. After a tool request, handle approvals in
   the app and read the result before deciding what to do next.
4. Send the final answer, then assert the app's terminal run state, transcript and tool
   effects. A CLI acknowledgement only confirms acceptance. Shut down the test host
   and discard its private directory. Use a fresh directory after an unclean exit.

```ts
import { createNativeAgentRuntime, createAgentRuntimeBindings } from '@jini-ai/agent-runtime'

const runtime = createNativeAgentRuntime({ env: process.env }, {
  allowExternalDriver: true,
  isPackaged: false, // Only for this unpackaged fixture. Desktop hosts pass app.isPackaged.
  externalDriverTimeoutMs: 300_000,
})
const agentRuntime = createAgentRuntimeBindings({ runtime }) // run.agentRuntime
// Call await runtime.dispose({}) during test teardown.
```

For example, in a host using discovery, replace each step variable with the ID
returned by the previous read. Use the tool IDs and arguments from your app.

```sh
pnpm exec jini-driver next
pnpm exec jini-driver tool "$STEP" search_tools '{"query":"list projects"}'
pnpm exec jini-driver result "$STEP"
pnpm exec jini-driver tool "$STEP2" describe_tool '{"id":"projects.list"}'
pnpm exec jini-driver result "$STEP2"
pnpm exec jini-driver tool "$STEP3" projects.list '{}' 'I’ll check the project list.'
pnpm exec jini-driver result "$STEP3"
pnpm exec jini-driver reply "$STEP4" "$FINAL_ANSWER"
```

## External driver protocol

The runtime is absent from the global CLI registry. The host flag and the host
environment value `JINI_EXTERNAL_DRIVER=1` are both required. An attempted launch
without them fails with `EXTERNAL_DRIVER_DISABLED`. Enabling it in production
(`NODE_ENV=production`) or a packaged host throws `ExternalDriverDisabledError`
with the same code. Pass the actual `isPackaged` flag for custom packaging.
The runtime also checks `JINI_PACKAGED=1`, pkg and packaged Electron. Never accept
these switches from a chat request. Use test data only. Processes running as the
same OS user can read the private directory.

Each run binds an ephemeral port on `127.0.0.1` and publishes a mode-0600 JSON file
with `{runId, port, token}` in the owner-only directory. The filename is the hexadecimal
SHA-256 of the UTF-8 run ID plus `.json`. The default directory is `jini-driver-<uid>`
under the OS temp directory. The CLI reads the ticket internally. Set
`JINI_DRIVER_RUN_ID` to choose between concurrent runs. Never print the ticket.
HTTP clients send `Authorization: Bearer <token>` on every request. This random
256-bit token belongs only to this run and cannot authenticate daemon callbacks.

| Command | Request | Response |
| --- | --- | --- |
| `next` | `GET /next` | Current step or a long poll until one is ready |
| `tool STEP NAME JSON [TEXT]` | `POST /reply` with one call and optional assistant text | HTTP 202 with `{accepted:true, step}` |
| `result STEP` | `GET /result/<submitted-step>` | Next step with the previous batch's results |
| `reply STEP TEXT` | `POST /reply` with text alone | HTTP 202, then the run finishes |

A step contains `{runId, step, messages, tools, results}`. The initial messages are
the optional system overlay and the host-composed user prompt, including any history
the app placed there. Subsequent reads include assistant messages and ordered tool
results. The transport supports text and JSON tool calls. It does not launch a CLI,
resume a vendor session, or send native image attachments.

The host's `startupToolIds({ runId })` selects descriptors resolved through
`GET /api/tools/:id`. With no startup descriptors the driver sees only
`search_tools` and can look up a hit with `describe_tool`. These read the same
scoped catalog as the MCP server. Without a configured bridge the tool list is empty.
A bridge must use a loopback HTTP daemon URL. The runtime keeps any callback
credential private and posts registered calls to `/api/delegated-tool-calls`.
The host resolves the principal and executes each call through its delegated bridge,
ToolExecutor and approval policy. Text emits `text_delta` and the bridge emits
the correlated `tool_use` and `tool_result` events on the normal lifecycle.

JSON clients can submit multiple calls in one step, for example

```json
{"step":"<current-step>","text":"Checking both records.","calls":[{"name":"lookup","input":{"id":"a"}},{"name":"lookup","input":{"id":"b"}}]}
```

Calls run sequentially. Each result has `{role:"tool", name, content}` where
`content` holds the route response or an error with `isError:true`. Check the
returned status before assuming a write succeeded. Send nonblank text with no
`calls` to finish. Reads are repeatable. A stale or duplicate submission returns
409 and invalid input returns 400. The limit is 32 calls and 1 MiB per submission.
Polls return `{"pending":true}` after 20 seconds. Repeat the read with the same
arguments. CLI requests have a 30-second deadline including ticket discovery.
The whole turn has a five-minute deadline by default, including approvals.
Expiry emits `EXTERNAL_DRIVER_TIMEOUT` and fails the run. Other session failures
emit `EXTERNAL_DRIVER_FAILED`. Completion, cancellation, disposal and timeout
close the listener and remove the ticket.

## External-driver provider for host-owned chat steps

Import `startExternalDriverRun` from `@jini-ai/agent-runtime/providers/external-driver` to let a local process supply model replies directly to a host-owned chat loop. Start one listener per host chat run, deliver its `url` and `token` to that process through a private channel, and close the listener in the host's run cleanup. The listener chooses an ephemeral IPv4 loopback port. The default deadline is 30 seconds per pending model step, configurable as `turnTimeoutMs`.

Call `run.requestTurn({ system, messages, tools, previousToolResults }, { signal })` for each model step. The call resolves to `{ turnId, reply }`. When the reply requests tools, the host matches calls to its exposed tools and executes them through its existing permission and validation checks. Feed the results back in the next request using the originating `turnId` and each call's zero-based `callIndex`.

The driver can use `createExternalDriverClient({ url, token }, { signal })` or call the HTTP endpoints directly. Every request uses `Authorization: Bearer <token>`.

- `GET /turns/next` returns the pending request or HTTP 204 while idle. Polling leaves the request pending.
- `POST /turns/{turnId}/reply` takes JSON with either `{ "text": "..." }` or `{ "toolCalls": [{ "name": "...", "input": {} }] }`. HTTP 204 confirms acceptance. HTTP 404 indicates the turn already settled or never existed.
- Malformed replies receive HTTP 400 and fail the active step with `ExternalDriverError` code `malformed-reply`. An invalid token receives HTTP 401 with `bad-token` and leaves the active step pending. An unanswered step fails in the host with `timeout`.

Codex supports Always on chats through its stdio app-server. The daemon sleeps
idle processes after 15 minutes by default and resumes the saved CLI thread on
the next turn. Peer mail is included in the next owner turn. Older CLIs use
per-turn exec and report `CODEX_APP_SERVER_UNAVAILABLE`.

### Codex token usage

A reply reports one `usage` event.

- Live chat: the counts cover every model call of that reply and nothing earlier. They are counted
  from the thread's running total; a compaction that lowers the total adds nothing.
- `codex exec`, new session: the counts cover that reply.
- `codex exec`, resumed session: Codex restores the earlier replies' tokens, so the counts can
  include them. Up to 0.177 it reports the thread's running total; 0.178 and 0.179 sum from zero in
  each process, which starts from that restored total. The stream gives no starting point, so the
  event carries `includesEarlierTurns: true`. Show it as a session figure; don't add it to other
  replies.

`input_tokens` is summed over the model calls, so it is not the size of the context window. A live
chat event also carries `lastCallInputTokens`, the last call's input; use that for context size.
`codex exec` does not report it.

## CLI isolation

The daemon executor defaults to `cliIsolation: 'inherit-user'` for one-shot runs and live chats,
so the CLI can load personal tools, settings and memory. Both modes use the app workspace.
When the supplied directory resolves to the operator's home, the executor substitutes a private
workspace. This can hide project memory keyed to the home directory.

Turn off **Use personal settings** to opt into `cliIsolation: 'app'`. Each executor owns its
temporary CLI configuration directories.
Claude uses strict MCP configuration with the app's generated servers. When the installed CLI
supports `--setting-sources`, it limits discovery to project and local settings. Claude keeps the
operator's config directory in both modes, because its macOS Keychain login and its saved sessions
belong to that directory. Personal auto memory is switched off with
`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Warm Claude
receives the app's MCP server set through its live control channel. Codex uses a staged
`CODEX_HOME` with only the app's MCP servers, a link to existing file-based login, and the
app's session store when configured.

OpenCode uses app-scoped XDG directories and disables project config. Amp, Pi, Qoder and Reasonix use scoped settings paths. The optional Gemini strategy remains available to custom runtime definitions.
Machine-managed configuration and runtimes without a supported override can still load ambient
configuration. The executor logs `CLI_ISOLATION_PARTIAL:<runtime>:<what leaks>` once per process
for each reported limitation and continues. CLI isolation scopes launch configuration. It does
not grant or revoke filesystem access.

Personal tools run outside the app's approval cards unless the host passes the daemon's
`personalToolApproval` port. Claude Code and Codex can then ask before a call that spends, posts,
sends or deletes, and a timeout or a failing port refuses it.

OpenCode can ask about the person's MCP tools too, over ACP. The runtime adds an `ask` rule per
personal server to `OPENCODE_CONFIG_CONTENT` and keeps everything already there. It asks about every
tool of such a server, and the port decides which calls need a card. Limits:

- A server that one of your permission rules (or `tools` switches) already names, or any server
  under a catch-all `deny`, gets no added rule: your rules decide, and other tools of that server
  follow them, not the port.
- Agent-level permission settings and managed or remote config are not read, and tools from
  OpenCode plugins are not covered.
- If a config file can not be read or parsed, nothing is added and the run is reported as unable to
  ask.
- The behaviour was taken from the OpenCode 1.18.31 source; newer major versions are not verified.

Cursor and Antigravity are not supported: their own tools run under their own permissions, and the
run is reported as unable to ask. In both modes, the transcript and any
configured AI trace include observed native and MCP tool calls that the CLI reports on its stream.

### Live CLI fixtures for host integration tests

`@jini-ai/agent-runtime/testing` locates Node executables for Claude stream-JSON and
Codex app-server tests. They implement the live handshakes and let the same process
serve multiple owner turns.

```ts
import { liveAgentFixture } from '@jini-ai/agent-runtime/testing';

const fixture = liveAgentFixture({
  engine: 'codex',
  replies: [{
    text: 'Finished the test turn.',
    operations: [{ kind: 'delete', path: 'disposable.txt', via: 'native' }],
  }],
});

// Supply fixture.path as the CLI executable override and merge fixture.env into
// the fixture host's child environment. A portable custom spawn adapter can
// invoke fixture.command with [...fixture.args, ...daemonArgs].
```

Use a disposable working directory. The fixtures emulate ordinary commands and
only unlink a scripted workspace file after the daemon accepts its approval
request. Neither fixture calls a model or requires credentials.

### Responses endpoints

Existing exhaustive maps can continue using `ProviderProtocol`. For Responses,
use `ProviderEndpoint` and `ProviderToolTurnInput<ProviderEndpoint>` from
`@jini-ai/agent-runtime/providers/tool-turn`. Extend a label map with
`const endpoints: Record<ProviderEndpoint, string> = { ...labels, 'openai-responses': 'Responses' }`.
Pass `{ includeResponses: true }` as the options argument when resolving an
endpoint or constructing a credential port. Schema and refusal callbacks use
the OpenAI protocol for both endpoints.
