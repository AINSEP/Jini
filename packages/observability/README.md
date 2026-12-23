# `@jini-ai/observability`

The Node `./web-evidence/page-body` entry gets `parse5` from this package's dependencies.

Local text redaction, process-memory diagnostics, observability, browser diagnostics, and bounded web evidence over injected host ports.

The root entry is the observability module: ports, error capture and reporting. `./support-bundle` exports `redactText`, `maskLocalPaths`, `RedactionOptions`, `aggregateProcessMemory`, `createMemoryGrowthDetector`, and their memory reading, summary and warning types. See [API.md](API.md) for the current entry points.

Support ZIP assembly, log-source discovery, machine manifests, download constants, and the old request-hook adapter were retired after both checkouts had no production consumers. [The cut log](../../development/cut-log/w2-117.md) records each removed operation and how to restore it. Shared redaction and live telemetry remain.

## Wiring

`@jini-ai/observability/console-tee` (architecture: [`extraction-plan.md`](../../ADS-memory/reports/jini-port/extraction-plan.md)).

- **Needs injected:** a `ConsoleTeeBuffer` (for `installConsoleTee`); for `createRedactedOutputSink`, the parent
  sink (`Pick<Writable, "write">`), the host's `redact` function, and optionally a shared
  `RetainedOutputTail` record plus `tailKeepChars`, `maxLength` and `maxLineLength`.
- **Provides:** a line-framed child-output writable that redacts before anything is mirrored or retained, and keeps
  a bounded, interleaved tail of all of one child's streams for a boot-failure message.
- **Never imports:** a host logger or console formatter, product names or CLI wording, or any other `@jini-ai/*`
  implementation. Failure copy (what to call the child, how to parse its error line) stays in the host.

```ts
import { createRedactedOutputSink } from "@jini-ai/observability/console-tee";

const state = { outputTail: "" }; // read by the host's failure message
for (const stream of ["stdout", "stderr"] as const) {
  child[stream].pipe(createRedactedOutputSink(
    { sink: process[stream], redact: ({ text }) => hostRedact({ text }) },
    { maxLength: 2_000, retain: state, tailKeepChars: 16_384 },
  ));
}
```

## Observability page

`@jini-ai/observability/react` is a React page over the recorded data: import its
`styles.css`, and pass `createObservabilityClient({ baseUrl, fetch })` as `data`. The tabs, options and what
is not built yet are in
[the module notes](https://github.com/AINSEP/Jini/blob/main/packages/observability/docs/observability-module.md#the-page).

## Local log capture

```ts
import { installConsoleLogFile, readLogFileTail } from "@jini-ai/observability/log-file";

const filePath = "/path/to/private/logs/server.log";
const { buffer, file, uninstall } = installConsoleLogFile({ filePath }, {
  source: "server",
  buffer: { maxEntries: 2_000, maxBytes: 2_000_000 },
  file: { maxBytes: 5_000_000, keepFiles: 3 },
});

const recentEntries = buffer.entries();
const recentLines = readLogFileTail({ filePath }, { maxLines: 50, keepFiles: 3 });
const diskHealthy = file.isHealthy();
uninstall();
```

Install once per console target and use one writer per file path. The helper redacts credentials
with `redactSecretShapes` before the original console call, the ring, or disk. Each console call
produces one JSONL record, with embedded newlines escaped. The ring evicts oldest entries first
and counts the full UTF-8 record, including metadata and the newline. Each destination drops a
record that exceeds its own byte cap.

Rotation renames archives in descending order. `keepFiles` counts the active file and its
numbered archives. Appends are synchronous and rely on the OS to flush. A filesystem error
disables that file sink while the console and ring continue. The tail returns raw lines oldest
first and skips missing files. A reader in another process can observe rotation in progress.

Use `createLogBuffer` and `createRotatingLogFileSink` for standalone capture. Both redact their
own inputs. Pass the same `keepFiles` to the sink and the tail reader when overriding the default.

## Runtime

The root entry is universal. `./support-bundle` has Node runtime metadata.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/observability/API.md) for the additive redaction, observability, web-evidence and domain-dns subpaths and host adapter contracts.

## Design decisions

- [Build evidence URLs from verified host configuration](docs/decisions/DR-001-trusted-evidence-addresses.md).

Web evidence uses `Clock` from `@jini-ai/core/primitives` (`nowMs()` with no empty argument). Credential regexes come only from core's eleven-entry `SECRET_SHAPE_PATTERNS`; this package keeps its own redaction policies and existing scanner/redactor export names. See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/observability/API.md) for migration details.

## Wiring (site browser diagnostics)

`@jini-ai/observability/browser-diagnostics`: the host injects `consentSetting` (the settings
`{ namespace, key }` whose explicit `true` is the operator's telemetry consent) into
`browserDiagnosticsEnabled`'s first arg and `receiveBrowserDiagnostics`'s `deps`, plus its settings repo,
workspace id and observability port; it serves `siteBrowserDiagnosticsModule` at the bridge's `src` and
mounts the intake route itself.

## Wiring

**Global error reporting** (`installGlobalErrorReporting` from the root entry). The host injects
`target` (its `window`) and `report` — its own sink that maps `{ message, stack }` onto its telemetry
vocabulary (payload kind, IPC channel, bridge) and swallows bridge failures. Optional
`maxMessageLength`/`maxStackLength`/`rejectionFallback` override the 1000/8000/"Unhandled rejection"
defaults. The host's renderer boot module calls it once before the UI mounts and keeps the teardown
for tests.
