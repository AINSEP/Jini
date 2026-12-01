# `@jini-ai/diagnostics`

Text redaction, process-memory diagnostics, observability, server logs and bounded web evidence.
The root entry exports `redactText`, `maskLocalPaths`, `RedactionOptions`,
`aggregateProcessMemory` and `createMemoryGrowthDetector` with their memory result types.
Functions use required-argument objects and separate optional settings.

The unused support ZIP collector, log-file discovery, machine manifest and recursive JSON
bundle redactors were retired in [cut w2-118](../../development/cut-log/w2-118.md).

## Install

```sh
npm install @jini-ai/diagnostics
```

Optional SQL and page-body entries require their declared `kysely` or `parse5` peers.
Playwright is supplied by the host; diagnostics does not install a browser.

## Usage

```ts
import { redactText, maskLocalPaths } from '@jini-ai/diagnostics';

const safe = redactText({ text: 'Authorization: Bearer example123456' });
const masked = maskLocalPaths({ text: safe });
```

`RedactionOptions` accepts a username for home-path masking and extra host-owned credential
patterns. Core supplies the canonical credential patterns. `maskLocalPaths` may retain explicit
app roots as app-relative filenames. See [API.md](API.md) for the live entry points and host ports.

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

`jini.runtime: "node"`; individual entries declare their runtime in package metadata.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/diagnostics/API.md) for the additive redaction, observability, web-evidence and domain-dns subpaths and host adapter contracts.

## Design decisions

- [Build evidence URLs from verified host configuration](docs/decisions/DR-001-trusted-evidence-addresses.md).

Inbound request hooks and web evidence share `Clock` from `@jini-ai/core/primitives` (`nowMs()` with no empty argument); the old package-local clock types are removed. Credential regexes come only from core's eleven-entry `SECRET_SHAPE_PATTERNS`; diagnostics keeps its own redaction policies and existing scanner/redactor export names. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/diagnostics/API.md) for migration details.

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
