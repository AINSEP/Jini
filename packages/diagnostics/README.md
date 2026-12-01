# `@jini-ai/diagnostics`

> **Current API:** required-argument objects, optional settings and injected host ports are documented in [API.md](API.md).

Collect and redact log sources, build manifests and machine snapshots, and use host-injected archive ports for support exports. Shared clocks and credential patterns come from `@jini-ai/core`; the Node archive adapter uses `jszip`.

## Install

```sh
npm install @jini-ai/diagnostics
```

No peer dependencies. `jszip` is a regular dependency (pure JS — no native compile), installed
automatically.

## What you get

**Redaction** — `redactText`, `redactJsonText`, and `redactJsonValue` (walks a parsed structure,
redacting secret-shaped keys and values), with `RedactionOptions` carrying an optional `username` to
scrub from paths. This is the part that must not be reimplemented per surface.

**Log-source collection** — `LogSource` (`{ name, absolutePath, kind: 'json' | 'text', tailBytes? }`),
`LogSourceKind`, `CollectedFile`, with `collectLogSource` (one) and `collectLogSources` (many), plus
`findMacOSCrashReports(lookup)`. Two higher-level builders turn domain concepts into sources:
`buildRunEventLogSources` and `buildAgentCliLogSources(options)` (coding-agent CLI logs, via
`AgentCliLogOptions`).

**Manifest** — `buildManifest`, `buildMachineInfo`, and `diagnosticsFileName(prefix, now?)`, with
`DiagnosticsManifest` / `DiagnosticsContext` / `DiagnosticsAppInfo` / `MachineInfo`.
`DiagnosticsContext` carries `app` plus a `source` naming which surface triggered the export
(`'daemon-http'`, `'desktop-ipc'`, …) and an optional `warnings` array, so "file logs are unavailable
in this launch mode" surfaces as a real note instead of fake missing-file entries.

**Transport constants** — `DIAGNOSTICS_EXPORT_PATH`, `DIAGNOSTICS_CONTENT_TYPE`, and
`DIAGNOSTICS_FILENAME_PREFIX`, so an HTTP route and its client agree on the endpoint and the
download filename without either hardcoding a string.

## Usage

```ts
import { buildManifest, collectLogSources, createNodeDiagnosticsPorts, redactJsonValue } from '@jini-ai/diagnostics';
const ports = createNodeDiagnosticsPorts({});
const files = await collectLogSources({ filesystem: ports.filesystem, sources: [
  { name: 'logs/runtime.log', absolutePath: '/srv/logs/runtime.log', kind: 'text' },
] });
const manifest = redactJsonValue({ value: buildManifest({
  context: { app: { name: 'example' }, source: 'operator' }, files, clock: ports.clock,
}) });
// The host selects its transport and archive layout.
```

## What's swappable

None of the redaction rules — that is deliberate. `RedactionOptions` carries only a `username` to
scrub from paths; the secret-key and secret-value patterns are fixed, because a bundle that redacts
less than another surface's bundle is a leak, and a per-caller override is exactly how that drift
starts. What *is* yours: the `LogSource[]` (which files end up in a bundle is entirely your decision,
and `buildRunEventLogSources` / `buildAgentCliLogSources` are conveniences rather than a required
path) and every field of `DiagnosticsContext`. Collection takes an injected filesystem; `createNodeDiagnosticsPorts({})` supplies the Node implementation.

## Wiring

`@jini-ai/diagnostics/console-tee` (architecture: [`extraction-plan.md`](../../ADS-memory/reports/jini-port/extraction-plan.md)).

- **Needs injected:** a `ConsoleTeeBuffer` (for `installConsoleTee`); for `createRedactedOutputSink`, the parent
  sink (`Pick<Writable, "write">`), the host's `redact` function, and optionally a shared
  `RetainedOutputTail` record plus `tailKeepChars`, `maxLength`, `maxLineLength` and a `CaptureFailureReporter`.
- **Provides:** a line-framed child-output writable that redacts before anything is mirrored or retained, and keeps
  a bounded, interleaved tail of all of one child's streams for a boot-failure message.
- **Never imports:** a host logger or console formatter, product names or CLI wording, or any other `@jini-ai/*`
  implementation. Failure copy (what to call the child, how to parse its error line) stays in the host.

```ts
import { createRedactedOutputSink } from "@jini-ai/diagnostics/console-tee";

const state = { outputTail: "" }; // read by the host's failure message
for (const stream of ["stdout", "stderr"] as const) {
  child[stream].pipe(createRedactedOutputSink(
    { sink: process[stream], redact: ({ text }) => hostRedact({ text }) },
    { maxLength: 2_000, retain: state, tailKeepChars: 16_384 },
  ));
}
```

## Runtime

`jini.runtime: "node"` — reads real files via `node:fs`, and `buildMachineInfo` reads `node:os`.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/diagnostics/API.md) for the additive redaction, observability, web-evidence and domain-dns subpaths and host adapter contracts.

## Design decisions

- [Build evidence URLs from verified host configuration](docs/decisions/DR-001-trusted-evidence-addresses.md).

Bundle collection, inbound request hooks and web evidence share `Clock` from `@jini-ai/core/primitives` (`nowMs()` with no empty argument); the old package-local clock types are removed. Credential regexes come only from core's eleven-entry `SECRET_SHAPE_PATTERNS`; diagnostics keeps its own redaction policies and existing scanner/redactor export names. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/diagnostics/API.md) for migration details.

## Wiring (site browser diagnostics)

`@jini-ai/diagnostics/browser-diagnostics`: the host injects `consentSetting` (the settings
`{ namespace, key }` whose explicit `true` is the operator's telemetry consent) into
`browserDiagnosticsEnabled`'s first arg and `receiveBrowserDiagnostics`'s `deps`, plus its settings repo,
workspace id and observability port; it serves `siteBrowserDiagnosticsModule` at the bridge's `src` and
mounts the intake route itself.

## Wiring

**Global error reporting** (`installGlobalErrorReporting` from `./observability`). The host injects
`target` (its `window`) and `report` — its own sink that maps `{ message, stack }` onto its telemetry
vocabulary (payload kind, IPC channel, bridge) and swallows bridge failures. Optional
`maxMessageLength`/`maxStackLength`/`rejectionFallback` override the 1000/8000/"Unhandled rejection"
defaults. The host's renderer boot module calls it once before the UI mounts and keeps the teardown
for tests.
