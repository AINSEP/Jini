# `@jini-ai/mcp`

Everything a Jini host needs on both sides of the Model Context Protocol. On the **server** side:
a generic mechanism for hosting a bounded set of MCP tools and read-only resources over stdio, plus
the kernel run tools (`start_run`, `get_run`, `cancel_run`, `list_agents`) already defined against
it, and a bootable `jini-mcp` binary an MCP client can spawn directly. Client federation uses
hosted connection and credential ports; installation planning registers an MCP server into external
coding agents. Callers inject the daemon URL, tool list, and fetch implementation.

`assembleRunToolHost(input, { componentCatalog: false })` omits `search_components` and
`describe_component` from both stdio and HTTP MCP surfaces when the daemon has no component
catalog. Omission of this option preserves the existing tool list. The stdio binary accepts the
equivalent trusted launch flag `JINI_COMPONENT_CATALOG=0` (disabled) or `1` (enabled); an unset
flag preserves existing hosts, and any other value rejects startup. The simplified daemon host
sets this flag from its injected `componentCatalog` port. It never probes routes to infer availability. When the host binds a Canvas page catalog, these tools describe its A2UI wire props. They do not authorize page edits, mounting, or actions.

## Install

```sh
npm install @jini-ai/mcp
```

`@modelcontextprotocol/sdk`, `@cfworker/json-schema`, and `@jini-ai/platform` are optional
peers, needed only for the surfaces that use them. Nothing here needs a native compile.

## Local peer mailbox

The mailbox is the one surface here that needs `@jini-ai/daemon`, an optional peer: install it next to
this package first. With Node 22.13 or later, run `jini-mcp mailbox install` once with both CLIs on PATH.
The command uses each CLI's user configuration and leaves existing `jini-mailbox` entries alone.
Restart Claude Code and Codex. For other stdio clients, launch `jini-mcp mailbox <client-name>`.
The server uses the client name and a hash of the working directory, adding a suffix for concurrent
sessions. Set `JINI_PEER_NAME` in the server environment to pin a unique name across restarts.

1. Call `list_peers {}` to find a live destination. The mailbox reaches registered CLI sessions and chats with a live adapter.
   `peers` lists every live name; `asleep` lists the chats whose agent is not running. A sleeping chat
   still receives mail and reads it on its owner's next turn.
2. Call `send_message {"to":"peer-name","text":"Hello","id":"request-1"}`. Reuse that id for retries.
3. On the recipient, call `check_inbox {}`. Reply with `send_message` using the sender as `to` and the
   received message id as `replyTo`. Acknowledge processed ids with `check_inbox {"ack":["message-id"]}`.
4. Check the sender's inbox for the reply. Idle terminal sessions need to poll.

The trust boundary is the local OS account. Treat peer text as untrusted. Anyone running as that
account can access `~/.jini-mailbox/mail.sqlite`. The store holds up to 128 awake peers, 1,024 sleeping chats and 2,048 messages
of 4,096 characters each, including retry receipts for 24 hours. Heartbeats run every 15 seconds
and names expire after 45 seconds without one. Replies and forwards stop at four hops.
Without an explicit parent, a response to the same sender within one minute inherits the last hop count.
Automatic delivery notices are stored at the hop cap, so they can not be answered.
Every row is validated again on read; rows written directly to the file that fail validation are dropped.

A host that keeps chats addressable while their agent sleeps uses `createMailboxInbox({ directory?, now?, heartbeatMs? })`
from `@jini-ai/daemon/live-chat/node`:
one database handle and one heartbeat for every address it holds, with `hold`, `release`, `pendingFor`, `ack`, `send` and `close`.

## What you get

**Hosting an MCP server** — `createMcpToolServer(requiredArgs, optionalArgs)` returns a handle whose `run({})` serves your
`McpToolDef[]` (and optional `McpResourceDef[]`) over this process's stdin/stdout. Duplicate tool
names or resource URIs throw at construction time. Supporting pieces: `buildToolIndex`,
`handleToolCall`, `toolsToList`, `buildResourceIndex`, `handleResourceRead`, `resourcesToList`,
`okResult`/`errorResult`, `requireString`, `createMcpIdleExitController`, and the
`McpServerLike`/`McpTransportLike`/`createServer`/`createTransport` seams for tests.

**Kernel tool and resource definitions** — `RUN_TOOLS` plus its members `startRunTool`, `getRunTool`,
`cancelRunTool`, `listAgentsTool`, `getActiveContextTool`; `KERNEL_RESOURCES` and
`activeContextResource`; and `createExecuteDelegatedToolTool({ runId }, optionalArgs)` for the MCP-callback delegated
tool-execution path. Daemon HTTP access for those definitions goes through `getDaemonJson` /
`postDaemonJson`, which bound response bytes and translate an internal `DaemonResponseTooLargeError`
into a redacted public error rather than buffering an unbounded body.

### Standard app command surface

One file supplies the three app-owned pieces: **commands** (schemas and examples), **dispatch** (operation policy, approval, audit, and undo),
and **authenticated context** (resolved by your mount or provider loop). Jini owns the model-facing
tool definitions, discovery, validation, repair, and outcome mapping.

#### JSON Schema app with a Fetch router

```ts
import { createCommandSurface, createMcpHttpHandler } from '@jini-ai/mcp';
import { app, authenticate, operations, type Caller } from './host.js';

const surface = createCommandSurface<Caller>({
  commands: [{ id: 'articles.open', description: 'Read a published article', readOnly: true,
    input: { type: 'object', properties: { articleId: { type: 'string' } },
      required: ['articleId'], additionalProperties: false },
    example: { articleId: 'example-article' }, keywords: ['story'],
    usageNotes: 'Use an article ID from the current workspace.' }],
  dispatch: ({ toolId, input, signal }, context) => operations.run(context, toolId, input, signal),
});
app.post('/mcp', createMcpHttpHandler(surface, { resolveContext: authenticate }));
```

#### Zod app with a stateless MCP mount

```ts
import { z } from 'zod/v4';
import { createMcpHttpHandler } from '@jini-ai/mcp';
import { createCommandSurface } from '@jini-ai/mcp/zod';
import { app, authenticate, operations, type Caller } from './host.js';

const commands = [{ id: 'notes.search', description: 'Find notes by phrase', readOnly: true,
  input: z.object({ phrase: z.string().min(1) }).strict() }] as const;
const surface = createCommandSurface<Caller, typeof commands[number]>({
  commands,
  dispatch: ({ toolId, input, signal }, context) => operations.run(context, toolId, input, signal),
});
app.post('/mcp', createMcpHttpHandler(surface, { resolveContext: authenticate }));
```

The Zod entry publishes the input shape of Zod 4 schemas and dispatches their parsed output,
including defaults and transforms. Refinements run before dispatch. Plain JSON Schema still works.
Let both generics infer, or specify the command type alongside an explicit caller type to keep that
output typed by `toolId`.
The optional peer accepts `^3.25.1 || ^4.0.0`. On Zod 3.25.x, import schemas from `zod/v4`, not
the native Zod 3 API. Zod 3.25.0 lacks the built `zod/v4` entry in its npm tarball.
`defineCommand` is an optional identity helper, not a required wrapper.
Extra command fields remain on the original `command` object passed to `dispatch`.

`surface.tools` is metadata only. For stdio, spread `surface.stdioFor({ context })` into
`createMcpToolServer`'s first argument. It binds the authenticated context to the tools and registers
the surface as the owner of unknown-call observations. Use `surface.toolsFor({ context })` when you
need only the bound tool definitions. For BYOK or a provider loop, pass `surface.providerTools` to the model and call
`surface.executeTool({ name, input }, { context })` with the caller from your app. The Fetch mount
handles stateless Streamable HTTP per POST and does not authenticate users. Its `resolveContext`
may return an app-generated `Response` to deny or challenge the request before MCP runs.
For a native Node HTTP mount, use `createServer(createNodeMcpHttpHandler(handler))` with the Fetch handler.
Routing and authentication must not trust the host portion of `request.url` in the Node adapter because it comes from the client's `Host` header.

Set the body policy on each Fetch handler before passing it to the Node adapter.
The default is 1,000,000 bytes. Without a rejection hook, the SDK returns JSON-RPC
errors for malformed JSON (HTTP 400) and oversized bodies (HTTP 413). For a host
that uses a 256 KiB limit and one JSON error format, configure both options together.

```ts
import { createMcpHttpHandler, createNodeMcpHttpHandler } from '@jini-ai/mcp';

const listener = createNodeMcpHttpHandler(createMcpHttpHandler(surface, {
  resolveContext: authenticate,
  maxRequestBodyBytes: 256 * 1024,
  rejectRequestBody({ reason }) {
    const message = reason === 'too_large'
      ? 'The request is too large.'
      : 'Send a valid JSON request body.';
    return Response.json({ ok: false, code: 'invalid_input', message }, { status: 400 });
  },
}));
```

Caller resolution runs first. A challenge returned by `resolveContext` skips the body hook.
The limit counts incoming bytes, including streamed bodies. A request exactly at the limit
is accepted for parsing. Rejection responses default to `Cache-Control: no-store`. Transport
read failures go to the incident reporter. The hook receives no request text.

Oversized delegated text and structured results are saved within a `stdioFor` binding, or when
the host provides `resultScope(context)` with a stable key for the authenticated caller and run.
Use that key to read pages across requests, including when calling `toolsFor` per request.
Without a paging scope, results stay inline. Follow the returned result ID with
`execute_readonly_delegated_tool`, setting `toolId` to `read_tool_result`, until `nextOffset` is null.
`read_tool_result` is always reserved and cannot be registered as a host command.
Pages are private to their scope. The cache evicts the least recently used scope when it fills.

Build the surface once. For live commands pass `{ revision: () => revision, list: () => commands }`
or `() => ({ revision, commands })`. Increment or replace the revision after registration changes.
Jini caches the compiled schemas and memory index by revision. For expensive lists use the
two-method form or a lazy `get commands()` on each snapshot. Keep revision reads cheap.
Change the revision when definitions change, including add-ons, integrations and remote tools.
Every caller uses the registered commands for search, describe and execute. The trusted context
travels with dispatch. To accept legacy host arguments, pass an effect-free `normalizeInput` to run
before Jini validates the published schema.
If a later revision cannot be indexed, Jini logs each rejection once and serves the last good snapshot.

Declared `keywords` are indexed but never shown to the model. The default catalog is in-memory
JavaScript. An app may supply `catalog` to rank from its own store; the in-memory index and the registry's SQLite
catalog both rank with `@jini-ai/core/tool-search-ranker`, and `searchEngine` swaps that ranker's
scoring engine. Jini projects matching registered fields and uses the built-in index to fill
gaps in adapter results.

A catalog can include member IDs in its ranked results and return their details from
`catalog.describeMember({ id, context })`. Use this for actions selected by an argument on an
existing parent command. Each member supplies its own ID and description, the registered
`parentToolId`, and a `parentInput` example that selects the member. The surface uses the current
parent schema to check the example and describes the member with a call to that parent. The gateway
then applies the parent's normal validation, approval and execution path. Registered command IDs
take precedence. Keep the member rankings in the host's catalog so changing them needs no command
revision or command index rebuild.

An authored `example` is shown only if it validates. Jini can generate examples for ordinary required
fields, but never invents money, URLs, identifiers, or contact information. When no valid example is
available, the command stays callable and `describe_tool` shows its schema and a short argument
signature when one fits.
For direct and delegated MCP tools, `tools/list` omits top-level schema `examples`. The first schema
example, when valid, can appear separately as `inputExample` in `describe_tool`.
An invalid example is dropped. Jini logs `<id>: input example ignored — <reason>` to the host,
without putting it in `surface.listUnavailableTools()`. Apps can assert that list is empty at
startup or in CI. It returns `{ id, source, reason }` records for unavailable commands in the
active snapshot and commands that caused the current live revision to be rejected.
If the registry cannot be read or fails before a tool can be identified, the diagnostic uses
`registry` as its ID. Pass `usageNotes` when an example value must be replaced with one from the workspace.
An authored `unavailableReason` appears in search and describe as status information. Valid calls
still reach dispatch. A command with an invalid schema remains discoverable with its diagnostic,
and its calls fail schema preparation.

A correct first execute does not require describe. Invalid nested input returns
`invalid_command_arguments` with plain-language field fixes, the schema, and an example if available. The outer
wrapper is checked separately as `invalid_envelope`. The read-only gateway refuses writes before
dispatch. Throw `new CommandRefusal({ code, message, userAction })` to refuse deliberately. The message
and optional action should be safe for the model and tell the user what to do. Returning plain
`{ ok: false }` remains ordinary data. Mixed-success batches are reported as errors with the
item evidence intact. `observe({ call, result, ok, durationMs })` also sees invalid calls, refusals,
and unknown names. It runs without delaying results. Observer failures are logged separately.
Both `observe` and `observeCall` see the unrendered result before Jini adds repair notes at the wire edge.
Use `handleToolCall(..., { renderNotes: false })` only if the result passes through a Jini edge before serialization, since JSON drops the private notes.

Use `META_TOOLS` for the four canonical names, `COMMAND_SURFACE_GUIDANCE` for model instructions,
and `scriptedCall(commandId, input)` for scripted tests. The `@jini-ai/mcp/testing` entry's
`assertCommandSurface()` uses an in-process fixture by default. Pass your own surface or mount
to assert it exposes exactly the four canonical tools. A mount factory receives a fixture and must
wire its host to run the full behavior and dispatch-count assertions. For a pre-mounted surface,
build one fixture with `createCommandSurfaceFixture({ context })`, mount with `fixture.host`, and
pass `{ fixture }` as the second argument to run those same assertions.

Use `scoreCommandSearch({ cases, search })` from the same entry to measure top-1, top-3 and top-5 counts and inspect per-phrase ranks. Adapt explicit no-matches to `[]` and let transport errors reject.

#### Migrating from 0.7.9

- **Remove the former command admission hook.** The registry supplies discovery and execution.
  An optional catalog ranks commands using the registered contract for each hit.
- **Dispatch takes trusted caller context.** Use `dispatch(call, context)`. `call` carries the original
  `command`, checked `input`, `toolId`, and read-only intent. Context also remains on `call.context`.
  Pass `{ context }` to `surface.call`, `executeTool`, or `toolsFor` when your host requires it.
  `surface.tools` is now for listing only. It has no callable handlers.
- **Structural commands replace descriptor arrays.** Use `input` and `example` instead of `inputSchema`
  and `inputExample`, and omit `catalog` unless you need injected ranking. On the standard path,
  `operationId` is no longer a model argument. Supply idempotency from the host dispatcher or context.
  The legacy descriptor-plus-catalog path is deprecated. It is retained only for existing
  pre-release integrations that still need the old dispatch payload and `operationId` contract.
- **Schema-less registrations are now zero-argument commands on model gateways.** In 0.7.9,
  schema-less tools accepted any arguments. Model gateways now use `EMPTY_COMMAND_INPUT_SCHEMA`
  (`additionalProperties: false`) for registrations without an `inputSchema` and reject any supplied
  field with `invalid_command_arguments`. To accept arguments, declare an `inputSchema`. An authored
  `inputExample` can illustrate IDs, URLs, money, or contact information, but is optional.
- **Terminal and database tools are host-only by default.** `terminal.create` and `daemon.db.*` do not
  appear in model catalogs unless the host explicitly binds them with `exposeToModel: true` and
  supplies the appropriate command policy.
- **Example generation has one policy.** `inspectCommand` accepts `{ generateExample?: boolean }`
  from `@jini-ai/core/tool-command-validation`. Remove any `generationPolicy` option from pre-release
  integrations. Register authored examples if useful for fields that Jini will not synthesize.
  Registrations marked unavailable no longer reach automatic model-facing publication.
- **Imports.** Move `createSearchEnricher` from `@jini-ai/registry/tool-catalog-builder` to
  `@jini-ai/core/tool-catalog-memory`. `createMcpHttpHandler` stays at `@jini-ai/mcp` alongside the
  command surface. Import the Zod variant from `@jini-ai/mcp/zod` and conformance helpers from
  `@jini-ai/mcp/testing`. Keep validators on their public Core subpath instead of `core/composition`.

#### Migration by app

| App | Replace | Keep |
| --- | --- | --- |
| Studio host | Hand-built `search_tools` / `describe_tool` / `invoke` in `apps/server/src/http/mcp.ts` and `meta.ts`, plus the generic “Check the required fields” result in `apps/server/src/tool-operations.ts`. | Raw SQLite and the existing operation dispatcher. Raw search now supplies signatures. |
| Marketing host | Its `execute_tool` wrapper and the generic “Boundary validation failed” and “Invalid catalog arguments” mappings. Bind its dispatcher to the standard gateways alongside Jini search and describe. | Existing policy, approval cards, and internal receipts behind the dispatcher. |
| CMS host | Copied BYOK descriptors and dispatcher in `apps/website/src/assistant/byok-tool-surface.ts`. Use the surface's provider bindings and shared outcome mapping. | Host execution wiring and per-item evidence, including images on failed batches. |
| Assistant host | `search_commands` / `describe_command` / `invoke` in `apps/desktop/src/main/commands/mcp.ts`. | Command IDs, Zod schemas, handlers, undo, and `find`/`get` where they perform resource lookup rather than command discovery. |
| App-builder host | No tool rename. Its existing `toolCatalogRoutes` and delegated gateway can migrate to the same surface when useful. | Its catalog and dispatcher. |

### Host-bound tool catalog only

Pass `createToolCatalogTools({ search, describe }, { executeInstruction, unavailableReason, hints })`
to your tool server as its two discovery definitions. The bindings accept
`search({ query }, { limit })` and `describe({ id })`.
Optional `hints.sources` and `hints.keywords` give
the model vocabulary to search with.

Search returns schema-free hits. Describe returns one descriptor and uses
`executeInstruction({ descriptor })` for the host's existing execution gateway. It never
publishes a dynamically named tool. `createToolCatalogTools()` and the existing constants keep
the stock daemon behavior, including any publication the daemon host has already enabled.

### Run-scoped browser bridge tools

On desktop, open third-party pages and sign-ins in the system default browser, never in an
embedded app window. The host owns this handoff.

Call `bindBrowserBridgeTools` with an already-connected `McpSessionPort`, the host's
`createToolExecutor`, and the normal federation configuration and permissions. Pass existing
native ids for collision checks. Return `binding.prepareRun({}, { signal })` from the owning
run's `createRunToolViews` preparation hook. Its existing catalog and delegated routes expose
the result through the stock MCP run host. No separate catalog definitions or tool policies
are needed to bind the bridge to the authenticated run. Browser descriptors use the existing
delegated gateways so the MCP server cannot pin stale schemas when the run view is replaced.

Only host-reviewed reads qualify for read-only execution. Other calls require an explicit
write grant and one exact human confirmation through the existing federation channel.
Unauthenticated discovery must not receive the run's binding. The host owns connection setup,
timeouts, handoff behavior, and teardown. To switch browsers, call
`binding.switchBrowser({ views, run, switchBrowser })` from the trusted host. The callback
returns an `McpSessionPort` bound to the new target without retargeting the active handle.
The host re-lists and re-admits tools on the candidate before retiring the old view. If
preparation fails, the old view remains usable. The host closes rejected or retired handles.

### Host operation receipts

Bind `getOperationId({ runId, toolId, input })` on either delegated gateway factory to supply an
operation identity from trusted caller state. It is separate from the gateway's per-attempt
`toolUseId`. A trusted binding takes precedence over the model's optional `operationId` and
requires a receipt. Return `undefined` when a call does not have a trusted host binding.

For a bound call the gateway uses the same authenticated daemon route and returns a
`DelegatedOperationReceipt` whose `operationId` must match. `pending` includes `started: false`.
`denied` may include a caller-safe reason. Only `completed` reports the operation's outcome.
Register the [daemon host dispatcher](../daemon/README.md#host-bound-delegated-operations) as the
target's handler to retain its existing authorization, exact approval card and replay policy.

**The `jini-mcp` binary** — `package.json` declares `"bin": { "jini-mcp": "./dist/bin/serve.js" }`.
One process serves exactly one run for its lifetime: the spawning daemon injects the run id into the
child's environment, which is what lets `execute_delegated_tool` close over a fixed `runId` instead of
trusting a model-supplied one. The daemon URL comes from an environment variable via `@jini-ai/cli`'s
`resolveDaemonUrl`, with no baked-in default. It is deliberately not re-exported from the barrel, so
`import '@jini-ai/mcp'` can never start behaving like a spawned server.

**Authentication** — OAuth is supplied by the host through credential and challenge ports.
The earlier in-package OAuth implementation has been retired. MCP neither imports an OAuth
engine nor retries a challenged request automatically.

**Installing into external agents** — `AGENT_SLUGS` / `isAgentSlug`, `planAgentInstall({ slug, spec, ctx })`
returning a discriminated `InstallPlan` (`CliInstallPlan` | `JsonInstallPlan` | `ManualInstallPlan`),
and `applyJsonInstall` to merge the JSON-file variant. `installOwnedJsonAgent` applies an owned
entry with consent, backup, locking, and atomic-write safeguards.
For an explicit UI check, pass `CHROME_DEVTOOLS_MCP_PRESET` to `planAgentInstall` with `ctx.serverName: "chrome-devtools"`; it pins 1.10.1 and disables usage statistics and CrUX. See the [on-demand recipe](../diagnostics/docs/ui-performance-check.md).

The legacy file-backed settings/token stores, launch snippet builder, bundle scanners, and unused
JSON removal/verification helpers were retired in w2-125.
Existing user files are left in place; hosts use the hosted store and per-run bridge.

`createFetchMcpHttpExchange({ fetch }, { maxResponseBytes?, strictUtf8? })` from
`@jini-ai/mcp/federation` optionally caps actual streamed bytes and rejects malformed UTF-8 for
both JSON and SSE responses. Caps are nonnegative safe integers; overflow throws `RangeError` and
strict decoding failures throw `TypeError`. Enabling either guard lazily loads the optional
`@jini-ai/platform` peer, **0.6.15 or later**; install a
compatible version before opting in. With neither guard enabled, exchanges still use unlimited
`response.text()` and work without platform installed. Headers, signals, redirect refusal and the
separate session-level 4 MiB check retain their behavior.

## Argument convention (breaking)

Public APIs take a required argument object and, when applicable, an optional settings object.
For example: `planAgentInstall({ slug, spec, ctx }, { env })` and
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
SDK callbacks and zero-argument getters retain their ABI. A configured but incomplete bundled stdio toolchain refuses
launch unless the host explicitly sets `{ allowIdentityFallback: true }` in resolver options;
allowed fallback carries a warning. Both toolchain variables absent selects ordinary identity
launching. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/mcp/API.md) for the security and port contracts.

Optional approval/revocation scopes and HTTP cancellation signals are omitted when absent.
Supplied scopes and signals are forwarded unchanged; unscoped memory approval records omit `scope`.

## Usage

```ts
import {
  createMcpToolServer,
  RUN_TOOLS,
  KERNEL_RESOURCES,
  okResult,
  requireString,
  type McpToolDef,
} from '@jini-ai/mcp';

const greetTool: McpToolDef = {
  name: 'greet',
  description: 'Say hello to someone.',
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
  },
  handler: async ({ args }) => {
    const who = requireString({ value: args.name, name: 'name' });
    return okResult({ payload: `hello ${who}` });
  },
};

const server = createMcpToolServer({
  name: 'example-mcp',
  version: '1.0.0',
  tools: [...RUN_TOOLS, greetTool],
  resolveBaseUrl: () => process.env.EXAMPLE_DAEMON_URL ?? 'http://127.0.0.1:4173',
}, {
  resources: KERNEL_RESOURCES,
  instructions: 'Use start_run to launch work; poll get_run for status.',
});

await server.run({}); // serves over this process's stdio until idle-exit
```

Stdio hosting can opt in to `{ maxFrameBytes: 256 * 1024, serial: true, eof: 'drain' }`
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

`createMcpToolServer` is injection-first: `resolveBaseUrl`, `fetchImpl`, `stdin`, `stdout`,
`createServer`, and `createTransport` are all parameters, which is what makes a full server testable
without spawning a process or opening a socket. The tool and resource lists are yours — `RUN_TOOLS`
and `KERNEL_RESOURCES` are convenience defaults, not a fixed set. `createExecuteDelegatedToolTool`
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

### Host approval rules

`buildFederatedMcpRegistrations` takes `deps.hostConfirmation`, which can add a card (or make one
danger-styled) and never remove one. For a browser companion call it also gets `controlNames`, the
on-screen names behind the call's element references when they are known:

```ts
import type { FederationDeps } from '@jini-ai/mcp/federation';

const hostConfirmation: FederationDeps['hostConfirmation'] = ({ remoteName, controlNames }) =>
  remoteName === "browser_click" && controlNames?.includes("Publish") ? "confirm" : "none";
```

The names are page content: match on them to add a card, never to skip one.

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

## Inherited MCP delivery preparation

`createInheritedMcpPreparation` from `@jini-ai/mcp` creates the existing
`@jini-ai/daemon/host` `mcp.prepare` hook for engines declaring
`externalMcpInjection: 'env-passthrough'`, including Antigravity (`agy`). It extracts
the reusable registration step from the CMS host's `prepareCliLaunch` and reuses
`installOwnedJsonAgent`; there is no second installer, catalog, or execution gateway.

```ts
const prepare = createInheritedMcpPreparation({
  getDef: ({ id }) => agentRuntime.defs.get({ id }),
  launch: { command: nodeExecutable, args: [jiniMcpServePath] },
  ctx: { home: hostHome, platform: hostPlatform },
  files: { fileLock, writer },
});
// Supply mcp: { launch, prepare } to createAssistantHost.
```

The settings file belongs to the person and every app on the machine shares it. Give
your host its own server name, so two apps do not replace each other's entry, and pass
the same name to the executor, which writes the run's permission grant for it:

```ts
const prepare = createInheritedMcpPreparation(
  { getDef, launch, ctx, files },
  { serverName: 'my-app' },
);
// createAgentExecutor(required, { mcpServerName: 'my-app', mcpJsonInjection });
```

The default is `jini`. A name is 1 to 32 letters, digits, `-` or `_`, with no `__`.
An entry or grant under another name, an earlier `jini` one included, is left as it is.
The CLI starts every server registered in its file, so it also starts other apps'
entries during your run, and they inherit the same run environment.

The host supplies the runtime lookup, static launch, selected home/platform, file
lock, and atomic writer. Tests or alternate hosts can inject `install` as the second
argument. Preparation awaits installation and propagates refusal/failure before
the existing host starts a run. Temporary-config engines need no persistent setup.
Inherited delivery requires the host's explicit `allowed` policy. That policy must
also allow `nativeCapabilities.userMcp` when launching; the executor retains its
existing consent gate and runtime-owned MCP permission preparation.

The static registration contains command/args only, with the existing optional
`ELECTRON_RUN_AS_NODE: '1'` switch for Electron hosts. Never include run identity,
URLs, tokens, or other run environment values in this registration. Existing config
ownership, first-backup, locking, symlink refusal, and credential checks remain in
the owned installer. The factory snapshots its launch/context at creation.

For each run the existing executor builds the bridge entry, resolves its run
credential, and places `JINI_RUN_ID`, `JINI_DAEMON_URL`, `JINI_DAEMON_TOKEN`, and
catalog availability on the CLI's child environment. Antigravity passes this
environment to its static stdio MCP child. `assembleRunToolHost` and the run-scoped
catalog/ToolExecutor own discovery, publication, and calls for that run. The
operator's HOME and authentication stay in place; no per-run global registry edits
or credentials are needed. Hosts retain their own UI and server-framework wiring.

### Opt-in native MCP smoke check

From the repo root, with the MCP package's dependencies available and the installed `agy`
already signed in under your normal HOME, register the read-only canary once using an unused
`jini_smoke` server name. The registration supplies no environment variables.

```sh
agy mcp add jini_smoke -- "$(node -p 'process.execPath')" "$PWD/packages/mcp/src/server/__tests__/antigravity-mcp-live.mjs" --connector
node packages/mcp/src/server/__tests__/antigravity-mcp-live.mjs --run
```

The script runs one print-mode prompt with only the canary MCP server selected. It checks
`initialize`, `tools/list`, and exactly one `tools/call`, then verifies that the reply contains
the value passed exclusively through the run environment. It neither changes HOME nor edits
permission settings. The installed CLI's current policy must already permit the canary call in
headless mode. This check is outside the default suite. Remove the canary with
`agy mcp remove jini_smoke` after use if you do not need to keep it. See the
[Antigravity MCP CLI reference](https://antigravity.google/docs/mcp/) for registration details.

## Dependency security

The MCP SDK's `cross-spawn` range permits 7.1.2, which fresh installs resolve.
For an existing host lockfile, update the SDK's `cross-spawn` resolution to
7.1.2 or newer within major version 7. The SDK still permits affected 7.0.x
releases, so an existing lockfile can retain them.

### Delete approval

Pass `deleteApproval: createMcpDeleteHook(binding)` from `@jini-ai/agent-runtime` to
`createMcpToolServer` or `assembleRunToolHost`. See the [port and executor contract](../agent-runtime/README.md#delete-approval-before-execution).
Local tools are gated after normalization and validation. Delegated calls are gated by
their resolved tool name before dispatch. Request cancellation and transport closure
withdraw pending cards. Give multi-path delete tools a model-facing description such as
“Pass every path you intend to delete in one call. That call opens one approval card
listing all paths.” Put the instruction in the registered tool description so it appears
in `tools/list`. Separate MCP calls each need their own decision. Group calls at the
provider boundary when the complete assistant message is available.

### Chat attachments for plugin MCP tools

Bind `FederationDeps.chatAttachments` once with the engine attachment lookup and
the trusted attachment refs of the invoking execution. Daemon-backed federation
can use `createRemoteAttachmentLookup` from `@jini-ai/daemon/http` for the store
`readResolvedAttachmentBytes` from the same entry for bounded file reads, and
`readDaemonCallContext()?.attachmentRefs` from the authenticated daemon call
context for `grantedRefs`. The execution context supplies the run ID.
A plugin-provisioned
server can declare a string `jiniAttachmentId` tool argument. On an approved
call, federation resolves that ID against the run grant and sends
`{ id, name, mediaType, base64 }` under the MCP request metadata key
`jini.ai/chatAttachment`. The default file limit is 100 MiB, configurable through the host attachment port. An unknown ID, a missing
grant, and an ID owned by another run all return `PLUGIN_ATTACHMENT_NOT_FOUND`.
An ID without its `attachment:` prefix returns `PLUGIN_ATTACHMENT_ID_INVALID`.
The resolver uses the existing `AttachmentStore.resolveForRun` ownership and
integrity checks. The server receives bytes and never needs a local host path.
