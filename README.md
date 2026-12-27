# Jini

Jini is a reusable, product-neutral engine for running coding agents, exposing tools and
providers, and streaming durable run events over HTTP, CLI, MCP, and sidecar transports.
It was extracted from Open Design, but Open Design is only one consumer: publishable engine
code under `packages/` must remain free of product-specific behavior and identity.

## Repository map

- [CAPABILITIES.md](CAPABILITIES.md) — package capabilities and entry points to reuse before writing new code.
- `packages/` — publishable `@jini-ai/*` engine packages.
- [`examples/`](examples/README.md) — the public starting point for runnable browser and
  desktop hosts, disposable sample projects, and the release/neutrality proof.
- `foundry/` — the internal workshop around the engine: automation, architecture
  documentation, and product integrations. It is not part of the engine and must never be
  imported by `packages/@jini-ai/**`; see
  [`foundry/README.md`](foundry/README.md).
- `ADS-memory/` — durable project decisions, reports, evidence, and curated memory.
- `AI-Dev-Shop/` — the vendored development-pipeline toolkit.
- `scripts/` — repository guards and maintenance tools.

Start with [`ADS-memory/reports/jini-port/START-HERE.md`](ADS-memory/reports/jini-port/START-HERE.md),
then read
[`ADS-memory/reports/jini-port/extraction-plan.md`](ADS-memory/reports/jini-port/extraction-plan.md)
for the locked architecture and dependency-ordered work.

## What Jini already provides

Read [How Jini works](CAPABILITIES.md#how-jini-works-read-this-before-you-build-anything) first: every package takes its storage, providers, renderers and component library from your app through small interfaces, so apps wire what Jini has instead of rebuilding it.

- Model-independent reads of approved paths and conversation attachments, with optional
  document extractors and exporters. See [the file processor](packages/file-processor/README.md)
  and the [full capability list](CAPABILITIES.md).

## Live agent chats

The daemon's default-on `liveChats` option reuses one compatible CLI process
per conversation on Claude, ACP, Pi RPC and supported duplex stream-JSON CLIs.
Processes sleep after 15 minutes of inactivity by default and close on chat
delete or daemon shutdown. Existing apps use the same option and chat identity.
See the [runtime table](packages/agent-runtime/source-map.md#live-chat-transports)
for launch flags and per-turn fallbacks.

Chat CLIs use your personal tools, MCP servers, settings and memory by default.
Turn off **Use personal settings** in Chat settings → Agent permissions, or ask
the agent to stop using your personal tools, to opt into app-scoped CLI configuration.
See [CLI isolation](packages/agent-runtime/README.md#cli-isolation).

## Failure reports

Use [Jini’s shared failure record](docs/failure-record.md) to show the vendor’s message,
HTTP status, CLI stderr and exit details alongside the run ID. Import `fromHttpResponse`,
`fromChildExit` or `fromThrown` from `@jini-ai/core/redaction`. Display `run.reason` and
keep `run.failure` for programmatic use. The standard daemon retains a local failure trace
by default.

## Default-on observability recipe

Call once at server boot. Install `better-sqlite3` in the host for local storage.

```ts
import { createDefaultLocalObservability } from '@jini-ai/server/observability';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { registerBrowserObservabilityRoute } from '@jini-ai/http-kit';

const telemetry = createDefaultLocalObservability({ appName, dataDir, openLocalTrace: openDefaultLocalTrace });
registerBrowserObservabilityRoute({
  app, path: '/api/observability', observability: telemetry.observability, adapter,
});
```

Use `telemetry.tracker` in server code and pass `telemetry.aiTraceSink` to the
run lifecycle or `createAiTraceRecorder`. Await `telemetry.close()` at shutdown.
SQLite records to `<dataDir>/traces/<appName>.sqlite` with 7-day and 50 MiB retention.
Without the native driver, the host logs `OBSERVABILITY_SQLITE_UNAVAILABLE` once
and continues with any supplied sinks. The route uses your usual origin policy.
A plain `node:http` host uses `createBrowserObservabilityHandler({ path, observability, adapter })`
and calls the result with `{ incoming, out }`.

```ts
import { createBrowserObservabilityPort } from '@jini-ai/observability';

const observability = createBrowserObservabilityPort({ path: '/api/observability' });
// Use observability as the port supplied to instrumentStudioApi.
```

For plugin-backed destinations, register `defaultObservabilityProviderContracts`
with your plugin host and call `bindDefaultObservabilityProviders` from
`@jini-ai/server/observability` at boot, passing the same opener.
Select installed OpenTelemetry, Sentry, or Langfuse providers with their host
settings. PostHog requires the owner's analytics consent callback. The binding
returns the same diagnostics ports and closes its selected leases on shutdown.

## Development

Requirements: Node.js 24 and pnpm 10.

```sh
pnpm install
pnpm -r --if-present build
pnpm guard
pnpm typecheck
```

For a managed runner that already provides Node.js 24, use
`./scripts/setup-managed-runner.sh` as its repository setup command. It runs the
pinned pnpm from the npm cache, installs from the lockfile and builds the workspace
without installing anything into the runner's global Node prefix.

The headless acceptance fixture is:

```sh
pnpm --dir examples/minimal-host start
```

The user-facing sample host is **Jini Playground**. Its default runtime is deterministic
and key-free, but still uses a real local daemon, durable run events, and SSE. The full
command opens the shared renderer in both Google Chrome and an Electron desktop shell:

```sh
pnpm playground
```

Use `pnpm playground:web` for Chrome only, or `pnpm playground:desktop` when the web host is
already running. The disposable workspaces live in
[`examples/sample-projects/`](examples/sample-projects/README.md).

## `@agent-note`

`@agent-note` is written for coding agents. It says what fulfills a contract and what the types can't express. Read it before wiring a port.

## License

Apache-2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

Agent plugins are independently importable subpaths of `@jini-ai/agent-plugins`; provider runtimes
ship from `@jini-ai/provider-plugins`. See [plugin subpaths](docs/plugin-packages-migration.md).

[Canvas](packages/canvas/README.md) provides headless design commands, revisioned boards and checkpoints, and opt-in sketch, annotation, HTML, browser capture and A2UI custom pages. Page validation and merge also run headlessly.
