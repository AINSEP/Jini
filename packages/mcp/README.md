# `@jini-ai/mcp`

Everything a Jini host needs on both sides of the Model Context Protocol. On the **server** side:
a generic mechanism for hosting a bounded set of MCP tools and read-only resources over stdio, plus
the kernel run tools (`start_run`, `get_run`, `cancel_run`, `list_agents`) already defined against
it, and a bootable `jini-mcp` binary an MCP client can spawn directly. On the **client/config** side:
a validated `mcp.json` schema with sanitizing read/write, a token
store with host-owned OAuth orchestration, and installation planning that registers an MCP server into external coding agents. Nothing
here assumes a product layout — a caller injects the daemon URL, the tool list, and the fetch
implementation.

## Install

```sh
npm install @jini-ai/mcp
```

`@modelcontextprotocol/sdk`, `@cfworker/json-schema`, and `@jini-ai/platform` are optional
peers, needed only for the surfaces that use them. Nothing here needs a native compile.

## What you get

**Hosting an MCP server** — use `startMcpHttpToolServer` for a listener or
`createMcpHttpToolServerRuntime` for recoverable listener startup and capability delivery.
`assembleRunToolHost` supplies the authenticated run tools, delegated gateways, catalog tools,
active-context and site-guide resources, result paging and optional message relay. Duplicate tool
names and resource URIs still fail during server construction.

The root also exports `buildToolIndex`, `handleToolCall`, `McpToolDef`, `getActiveContextTool`,
`searchToolsTool`, `searchComponentsTool`, `describeComponentTool`, and `McpHttpToolServerHandle`.
Stdio hosting uses the binary described below. Concrete server factories, daemon helpers and
resource definitions remain internal implementations.

**The `jini-mcp` binary** — `package.json` declares `"bin": { "jini-mcp": "./dist/bin/serve.js" }`.
One process serves exactly one run for its lifetime: the spawning daemon injects the run id into the
child's environment, which is what lets `execute_delegated_tool` close over a fixed `runId` instead of
trusting a model-supplied one. The daemon URL comes from an environment variable via `@jini-ai/cli`'s
`resolveDaemonUrl`, with no baked-in default. It is deliberately not re-exported from the barrel, so
`import '@jini-ai/mcp'` can never start behaving like a spawned server.

**Internal server configuration** — `McpServerConfig` / `McpConfig` / `McpTransport` / `McpAuthMode` with
`readMcpConfig`, `writeMcpConfig`, `sanitizeMcpServer`, `sanitizeMcpConfig`,
`inferMcpAuthModeForUrl`, and `isManagedProjectCwd`. Per-agent config emitters:
`buildClaudeMcpJson`, `buildAcpMcpServers`, `buildOpenCodeMcpConfigContent`.

**Authentication** — OAuth is supplied by the host through credential and challenge ports.
The earlier in-package OAuth implementation has been retired. MCP neither imports an OAuth
engine nor retries a challenged request automatically.

**Internal token store** — `readTokensFile`, `sanitizeTokensFile`, `getToken`, `setToken`, `clearToken`,
`readAllTokens`, `isTokenExpired`.

**Installing into external agents** — the root exports `installOwnedJsonAgent`,
`planAgentInstall`, `McpLaunchSpec`, and `AgentSlug`. Other planners, presets and JSON editing
helpers remain internal. See [the cut log](../../development/cut-log/w2-127.md) for retired entry points.

**Internal client-side runtime helpers** — `extractRelativeRefs`, `isTextualMime`.

`createFetchMcpHttpExchange({ fetch }, { maxResponseBytes?, strictUtf8? })` from
`@jini-ai/mcp/federation` optionally caps actual streamed bytes and rejects malformed UTF-8 for
both JSON and SSE responses. Caps are nonnegative safe integers; overflow throws `RangeError` and
strict decoding failures throw `TypeError`. Enabling either guard lazily loads the optional
`@jini-ai/platform` peer, **0.6.15 or later** (the release introducing `readFetchResponseText`); install a
compatible version before opting in. With neither guard enabled, exchanges still use unlimited
`response.text()` and work without platform installed. Headers, signals, redirect refusal and the
separate session-level 4 MiB check retain their behavior.

## Argument convention (breaking)

Config, token, daemon and idle examples here describe internal source contracts; they are no longer root exports.

Public APIs take a required argument object and, when applicable, an optional settings object.
For example: `writeMcpConfig({ dataDir, body }, { filesystem })`,
`buildClaudeMcpJson({ servers }, { tokens })`, and
`handleToolCall({ name, tools, ctx }, { rawArgs })`.
Tool handlers receive `{ args, ctx }`; resource readers receive `{ ctx }`.
`requireString({ value, name })` returns the validated string, and
`isAgentSlug(args)` narrows `args.value` on a successful guard.
The binary's library entry point is `serve({}, deps)`; its error/exit ports take
`{ text }` and `{ code }`. SDK-facing signatures stay inside the adapters.

Daemon helpers use `getDaemonJson({ baseUrl, route }, options)` and
`postDaemonJson({ baseUrl, route, body }, options)`. Error constructors use `{ message, status }`
or `{ limitBytes }`. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/mcp/API.md) for the current contracts and the package integration
report for source provenance and deferred host rewiring.

Effectful lifecycle methods use empty objects: `handle.run({})`, `session.close({})`,
`channel.close({})`, `coordinator.reload({})`, `idle.noteActivity({})`, and `idle.dispose({})`.
SDK callbacks and zero-argument getters retain their ABI. Config sanitization rejects supplied
invalid transport/authentication modes. A configured but incomplete bundled stdio toolchain refuses
launch unless the host explicitly sets `{ allowIdentityFallback: true }` in resolver options;
allowed fallback carries a warning. Both toolchain variables absent selects ordinary identity
launching. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/mcp/API.md) for the security and port contracts.

Optional approval/revocation scopes and HTTP cancellation signals are omitted when absent.
Supplied scopes and signals are forwarded unchanged; unscoped memory approval records omit `scope`.

## Usage

```ts
import { assembleRunToolHost, startMcpHttpToolServer } from '@jini-ai/mcp';

const assembled = await assembleRunToolHost({
  runId: 'run-1',
  resolveBaseUrl: () => 'http://127.0.0.1:4173',
}, { credential: 'run-scoped-daemon-token' });
const host = await startMcpHttpToolServer(assembled.required, assembled.options);
// Give the client host.url and host.token; call host.close({}) during shutdown.
```

The internal stdio host can opt in to `{ maxFrameBytes: 256 * 1024, serial: true, eof: 'drain' }`
in the existing options object. `maxFrameBytes` must be a positive safe integer and counts each
inbound/outbound UTF-8 NDJSON frame including LF. Input overflow rejects `run()`; oversized
responses become bounded JSON-RPC `-32603` errors retaining the request ID. If that error cannot
fit, the host closes and rejects. `serial` keeps request handlers FIFO through their response
writes while cancellation, notifications, and replies remain live. Drain finishes complete frames,
accepted handlers, and writes before closing; an unterminated EOF tail then rejects `run()`.
Stream errors reject the opted-in host. Omitted options retain SDK limits, concurrent execution,
and immediate EOF closure; the factory signatures and `run({})` are unchanged.

Read `McpToolDef` in `src/server/` before writing your own tool — the exact `handler` and
`inputSchema` field shapes are what the index and the SDK bridge consume.

## What's swappable

The internal `createMcpToolServer` is injection-first: `resolveBaseUrl`, `fetchImpl`, `stdin`, `stdout`,
`createServer`, and `createTransport` are all parameters, which is what makes a full server testable
without spawning a process or opening a socket. The assembled resource list contains the active-context
resource directly. The internal `createExecuteDelegatedToolTool`
takes its run scoping from the caller. Fixed and not replaceable: the MCP wire framing itself (that
is `@modelcontextprotocol/sdk`'s job), the config sanitizers' validation rules, and the MCP handshake's step ordering.

## Runtime

`jini.runtime: "node"` — stdio streams, `node:fs` for the config and token stores, `node:crypto` for approval fingerprints. Universal entries are the ask-choice tool and
federation test doubles; federation and approvals require Node for hashing. The stdio entry
adds process, filesystem, and environment adapters.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

## Federation entries

`@jini-ai/mcp/federation` exposes admission/trust, protocol/HTTP sessions, bootstrap, reload,
fingerprints, and approval/revocation orchestration. Import process adapters and launch resolvers
from `@jini-ai/mcp/federation/stdio`, and in-memory sessions, scripted transports, and approval
stores from `@jini-ai/mcp/federation/testing`. The focused approval entry is
`@jini-ai/mcp/federation/approvals`. These stay separate from the root barrel to avoid naming
collisions and accidental process-adapter loading.

The host supplies product name, client information, credential policy, permission evaluator,
confirmation UI/exchanges, and current connection roster. A revocation gate checks the current
row on every call; the host composes its credential checks, including preset credentials.
See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/mcp/API.md) for concrete object-argument examples.

## Wiring

- **Federation runtime** (`createFederationRuntime` from `@jini-ai/mcp/federation`): one per
  process. The host injects `boot` (its attach bound to registry, approval deps and preset
  registry), `resolveConnections` (the stored roster), `resolvePresetConnections`,
  `createReloadCoordinator` (its reload adapter over `createFederationReloadCoordinator`), refusal
  `messages` and a `FederationHostLogger` (the host owns any console prefix/format); optional
  `after`, `onAdmitted`, `beforeReload`. Jini owns single-flight boot, boot-plus-reload accounting,
  connect-failure merging, preset origin stamping on reload and the empty-grant awaiting set.
- **Roster-change bus** (`createMcpRosterChangeBus` from `@jini-ai/mcp/federation`): the host creates
  ONE bus in a composition module and binds its `on`/`notify`/`reset`. It injects
  `createLoweringError` (the host's safe, actionable error a failed or timed-out tool-access lowering
  rejects with) and may inject `defaultWaitMs` (default 5s). Each runtime registers its reload under a
  stable key (last wins); roster writers call `notify()`, or `notify({ lowered })` to await Stop/cleanup.

All test, compiler, build, and pack verification is deferred under the owner directive.

## Design decisions

- [Remote annotations can narrow authority but cannot grant it](docs/decisions/DR-001-federation-admission.md).
- [Preserve structured protocol resources without exposing human secrets](docs/decisions/DR-002-protocol-resource-boundary.md).
- [Federation presets compose trusted ports](docs/decisions/DR-003-trusted-federation-composition.md).
- [Parked human exchanges need explicit deadlines](docs/decisions/DR-004-parked-human-exchange-deadlines.md).


Federation hosts supply `messages`, `errorCode` and `fingerprintDomain` explicitly. Import
`defaultFederationMessages` as neutral English or replace the full object with host wording.
Optional opaque `scope` travels separately from approval duration through store and webhook
ports. Existing approvals retain their fingerprint and storage-key bytes when the host supplies
its existing domain and partition. Logger and clock ports come from `@jini-ai/core/primitives`.
See `API.md` for the breaking signatures and the shared atomic writer's durability semantics.
MCP imports core text sanitization directly and has no dependency on the CLI shell.

## Managed project containment

Managed-project detection resolves real/lexical paths as before, then uses the
browser-safe `pathContains` helper from `@jini-ai/core/primitives`. Comparison
follows the host's path case policy and respects directory boundaries. A legal
project directory beginning with `..` is accepted; escaping the managed root
or selecting the root itself is still refused. Platform remains required for
other Node integrations, not for this pure containment check.

Permanent deletion always needs a fresh one-call confirmation. Destructive cards offer neither
chat nor always approval; matching remembered grants cannot skip them, and forged remember choices
are discarded. Write-shaped protected calls also remain unrememberable. The host must keep its
persisted fingerprint domain stable when adopting federation; changing it invalidates saved grants.
