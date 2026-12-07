# `@jini-ai/diagnostics`

The Node `./web-evidence/page-body` entry gets `parse5` from Diagnostics dependencies.

Local text redaction, process-memory diagnostics, observability, browser diagnostics, and bounded web evidence over injected host ports.

The root exports `redactText`, `maskLocalPaths`, `RedactionOptions`, `aggregateProcessMemory`, `createMemoryGrowthDetector`, and their memory reading, summary and warning types. See [API.md](API.md) for the current entry points.

Support ZIP assembly, log-source discovery, machine manifests, download constants, and the old request-hook adapter were retired after both checkouts had no production consumers. [The cut log](../../development/cut-log/w2-117.md) records each removed operation and how to restore it. Shared redaction and live telemetry remain.

## Wiring

`@jini-ai/diagnostics/console-tee` (architecture: [`extraction-plan.md`](../../ADS-memory/reports/jini-port/extraction-plan.md)).

- **Needs injected:** a `ConsoleTeeBuffer` (for `installConsoleTee`); for `createRedactedOutputSink`, the parent
  sink (`Pick<Writable, "write">`), the host's `redact` function, and optionally a shared
  `RetainedOutputTail` record plus `tailKeepChars`, `maxLength` and `maxLineLength`.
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

The root has Node runtime metadata; universal observability and redaction entry points remain separately available.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/diagnostics/API.md) for the additive redaction, observability, web-evidence and domain-dns subpaths and host adapter contracts.

## Design decisions

- [Build evidence URLs from verified host configuration](docs/decisions/DR-001-trusted-evidence-addresses.md).

Web evidence uses `Clock` from `@jini-ai/core/primitives` (`nowMs()` with no empty argument). Credential regexes come only from core's eleven-entry `SECRET_SHAPE_PATTERNS`; diagnostics keeps its own redaction policies and existing scanner/redactor export names. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/diagnostics/API.md) for migration details.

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
