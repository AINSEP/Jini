# `@jini-ai/observability`

The Node `./web-evidence/page-body` entry gets `parse5` from this package's dependencies.

Local text redaction, process-memory diagnostics, observability, browser diagnostics, and bounded web evidence over injected host ports.

The root entry is the observability module: ports, error capture and reporting. `./support-bundle` collects log files and crash reports, builds the manifest and the ZIP, and exports the redaction and process-memory helpers. Every file in a bundle is masked with core's masking function, so email addresses, phone numbers and IP addresses are hidden along with secrets. See [API.md](API.md) for the current entry points.

## Wiring

`@jini-ai/observability/console-tee` (architecture: [`extraction-plan.md`](../../ADS-memory/reports/jini-port/extraction-plan.md)).

- **Needs injected:** a `ConsoleTeeBuffer` (for `installConsoleTee`); for `createRedactedOutputSink`, the parent
  sink (`Pick<Writable, "write">`), the host's `redact` function, and optionally a shared
  `RetainedOutputTail` record plus `tailKeepChars`, `maxLength` and `maxLineLength`.
- **Provides:** a line-framed child-output writable that redacts before anything is mirrored or retained, and keeps
  a bounded, interleaved tail of all of one child's streams for a boot-failure message.
- **Never imports:** a host logger or console formatter, product names or CLI wording, or any other `@jini-ai/*`
  implementation beyond the core masking functions that `installConsoleTee` uses by default. Failure copy (what to call the child, how to parse its error line) stays in the host.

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

## Set up observability

The app adds the parts it wants. Recording needs the server part and a store; the rest is optional. Why the
module is laid out this way, and what each part keeps, is in
[the module notes](https://github.com/AINSEP/Jini/blob/main/packages/observability/docs/observability-module.md).

### Server

```ts
import { createObservabilityServer } from '@jini-ai/observability/server';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';

const observability = createObservabilityServer(
  { appName, openStore: openDefaultLocalTrace },
  // `capture` left out is 'metadata': no prompts or results are saved. Errors keep their masked
  // message and stack; add `errorText: 'type'` to keep neither message.
  { role: 'main', store: { appVersion, commit } },
);

// Record through `observability.recorder`. Call `await observability.close()` on the way out.
```

`recording` is `false` until the store has opened, which happens just after start, and stays `false`
when it could not; the app runs on. The server's `role` option lets the "ended unexpectedly"
notice tell processes apart.
An app that exits without `close()`, including one restarted by killing it, gets a crash record.

### Host checklist

- Use the same stable `appName` in desktop and browser-serving modes. With `openDefaultLocalTrace`,
  omitting `dataDir` uses the same trace file under the user's home directory in both modes. An existing
  host can point both modes at the existing file with `store.path`. Separate files are not automatically combined.
- Supply the actual build version and commit, and a meaningful process `role`. Close the server on
  graceful shutdown. Report fatal exceptions with `fatal.reportFatal` from the host's crash handler.
  For every supervised agent that dies unexpectedly, send a `process_crash` with a stable crash ID,
  timestamp, role, exit code or signal, and the crashed process's launch ID and build when known.
- Mount the reader and browser ingress with the host's access policy and same-origin check. Install
  `recordPage` and `createBrowserObservabilityPort` in the browser, bind paint recording to the port,
  and call `moved` on in-app navigation. Use `readPagePaintTotals` or `readPagePaints` for visit counts.
  Historical page timing spans measure loads or transitions and may have no corresponding view.
- Pass `recorder.observability` through HTTP middleware, database access and outbound calls. Pass
  `recorder.aiTraceSink` to the AI trace recorder, including model usage, tool outcomes and run IDs.
  Send job lifecycle and application start-up step signals through `recorder.record`. Supply
  `sampling.agentProcesses` for child-process memory and CPU.
- Mount `readError` and attach the matching client for saved error IDs. Handle `found`, `expired`
  and `unknown`. A host that also stores other reports supplies its own reader for those IDs.
- Persist retention preferences in the host and give the saved values to `store.retention` when
  opening the store. Mount and authorize `clear` if the app offers cleanup. Bind server logs, tool-gap
  reads, and warning or export settings to host stores if those features are offered.

### Product usage

The standard server records one anonymous `page_view` product event for each completed browser view it
receives. No external provider is required. Mount the browser ingress and use the page recorder as
above. The SQLite trace saves the fixed event label and timestamp with its build metadata. It discards
user IDs, event properties and identity calls. To record a host action, call
`recorder.productAnalytics?.capture({ name: 'document_opened', userId: 'anonymous' })` using a fixed label.

Give the page a client with `readProductUsage`. The tab reads retained counts for the selected time
range and release. `store.localProductAnalytics: false` pauses new counts and preserves existing ones
until retention or cleanup removes them. The host's diagnostics footer describes the general store.
Direct callers of `openDefaultLocalTrace` opt in with `localProductAnalytics: true` and supply their own
event capture. Remote product analytics is a separate integration with its own consent.

### Agent process samples

To include agent processes in resource reads, supply `sampling.agentProcesses` to
`createObservabilityServer`. The callback returns a promise of live readings with `pid`,
`rssBytes` and cumulative `cpuSeconds`. The watcher saves each process under `cli-child` and
computes processor use from successive readings.

A Node host using the Jini kernel can wrap its `osPorts.spawn` binding to register the returned
child PID, then remove it when the child emits `close`. When the host supplies an agent executor
runtime, wrap that runtime's `spawn` binding. Call `listProcessUsage()` from `@jini-ai/platform`
in `agentProcesses` and select the registered roots and any agent descendants. Descendant lookup
covers launches that run under a supervisor. A host using a separate agent service can supply
that service's process inventory.

### How long data is kept

| How the store was opened | Kept |
| --- | --- |
| `openAppTrace` | 60 days and up to 250 MiB |
| `openDefaultLocalTrace`, as above | 7 days and up to 50 MiB |
| the provider's settings (`path`, `maxAgeMs`, `maxBytes`) | everything, until one of the two limits is set |

The oldest rows are dropped first. Pass `retention` to change either number.

### Cost and loss

Measured figures for the SQLite store; they depend on the machine.

- Recording a request takes about 0.7 ms of the app's thread.
- At a steady 500 to 800 requests a second, the slowest single requests waited 30 to 54 ms; 99 in
  100 were done within 12 ms.
- Records are written in batches. A process that is killed loses the ones still waiting, up to about
  220, and they are not counted.

### Failed background jobs

A job record carries a short error code. Give it a real one, and report the error itself under the same
trace id, so the page shows both the failed job and its message:

```ts
const trace = { traceId: randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex') };
try {
  await runImport();
} catch (error) {
  const errorCode = error instanceof Error && 'code' in error ? String(error.code) : 'import_failed';
  observability.recorder.record({
    kind: 'job_run', at: Date.now(), jobId, name: 'import-orders', queue: 'imports', state: 'failed',
    attempt, maxAttempts: 3, enqueuedAt, startedAt, endedAt: Date.now(), errorCode, traceId: trace.traceId,
  });
  void observability.recorder.observability.reportError({ error, context: { operation: 'job import-orders', trace } });
  throw error;
}
```

A failed job with `errorCode: null` shows as "no reason given".

### AI run start-up steps

To see in a run's trace what happened before its first model turn (spawning the agent, connecting its
tools, waiting on the provider), give the agent executor this sink:

```ts
import { createStartupStepRecorder } from '@jini-ai/observability/server';

const startupSpanSink = createStartupStepRecorder({ port: observability.recorder.observability, now: Date.now });
createAgentExecutor({ lifecycle, runtime, hostEnv, agentRuntime }, { startupSpanSink });
```

### Database work per request

The SQLite trace store counts the queries an app records with `trackDbQuery`. An app that counts them
elsewhere reports the two numbers instead, before the response ends:

```ts
import { markRequestDatabaseWork } from '@jini-ai/http-kit/observability';

markRequestDatabaseWork({ response: res, calls: queries.count, totalMs: queries.ms });
```

Without that middleware, pass `attributes: { 'db.query_count', 'db.query_time_ms' }` to the request
tracker's `end()`. Slow requests and a trace's steps show "Database calls" and "Database time".

### Crash handler

The module installs none. Call `fatal` from the app's own; it returns only when the crash is saved or has
failed, and never throws.

```ts
process.on('uncaughtExceptionMonitor', (error) => {
  const result = observability.fatal?.reportFatal({
    crash: {
      kind: 'process_crash', crashId: randomUUID(), at: Date.now(), role: 'main',
      launchId: null, appVersion: null, reason: 'uncaught_exception', exitCode: null,
    },
    error,
  });
  if (result?.saved !== true) process.stderr.write('crash not saved\n');
});
```

### Routes

The handlers check no sign-in. `host.mount` must run the app's own check for `route.access` (`read`,
`write` or `ingest`) before `route.handler`, and needs a test that it does.

```ts
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';

mountObservabilityRoutes(
  {
    host: {
      mount: (route) => server.route({
        ...route, path: `/api/observability${route.path}`, handler: requireAccess(route.access, route.handler),
      }),
    },
    reader: observability.reader,
  },
  {
    clear: observability.clear,
    exportStatus: () => observability.exportStatus(),
    // How many records were recorded and then lost: `notSaved` since the app started,
    // `inStore` as written in the store over all runs since it was last cleared.
    // Records still unwritten when a process was killed cannot be counted; the answer's `note` says so.
    losses: () => observability.readLosses(),
    // Takes what the browser part sends. `origin` refuses a POST from another origin.
    ingest: { observability: observability.recorder.observability, signals: observability.recorder },
    origin,
  },
);
```

### Page

`@jini-ai/observability/react` is a React page over the recorded data.

```tsx
import { createObservabilityClient } from '@jini-ai/observability/client';
import { ObservabilityPage } from '@jini-ai/observability/react';
import '@jini-ai/observability/react/styles.css';

// Say `true` for each optional route that was mounted.
const data = createObservabilityClient(
  { baseUrl: '/api/observability', fetch },
  { clear: true, exportStatus: true, losses: true },
);

// Without `confirm` there is no button that clears recorded data.
<ObservabilityPage data={data} slots={{ confirm: askThePerson }} />;
```

A failing row opens onto its stored reasons, when it last failed and whether it still does, with "Copy
details"; so does an opened error. To also offer "Report a problem", pass `reporting={{ email, issueUrl }}`, either one or both.
It fills the masked details into the person's own mail or browser; the app sends nothing.

### Browser part

Raw conversation and session IDs never leave the browser. Browser events can carry app-scoped aliases,
which the local trace store uses for session lookup. Exports omit conversation identifiers.

Load it in the page only, never on a server. `page` is a route pattern the app chooses, never the raw
address.

```ts
import { createBrowserObservabilityPort } from '@jini-ai/observability';
import { recordPage } from '@jini-ai/observability/browser';

const port = createBrowserObservabilityPort({ path: '/api/observability/browser' });
const recording = recordPage({ observability: port, page: '/orders/:id' }, { signals: port });
// recording.moved({ page }) after an in-page move; recording.dispose() and port.dispose() at the end.
```

For error activity, create one trail per mounted page and pass the same code-owned catalog to the
ingress. Mark controls with `data-observability-control="save"`. Page moves use `recording.moved`,
tracked requests use their registered route pattern, and tracked tool operations use their catalog
name. A host can also call `activity.record({ kind, label })` before a request or a tool call.

```ts
import { createBrowserActivity } from '@jini-ai/observability/browser';

const activityLabels = { click: ['save'], page: ['/orders/:id'], request: ['/api/orders/:id'], tool: ['orders.save'] };
const activity = createBrowserActivity({ labels: activityLabels });
const port = createBrowserObservabilityPort({ path: '/api/observability/browser' }, { activity });
const recording = recordPage({ observability: port, page: '/orders/:id' }, { signals: port, activity });
// Set ingest.activityLabels to the same catalog when mounting the server routes.
```

Each error takes a snapshot of the last 12 steps within one minute. The local error details show the
steps as ordered activity attributes. The trail carries fixed labels and relative times.

Add `data-observability-effect="expected"` to a catalogued control when its current action should
produce a change. If a click produces no visible mutation, move, tracked request, scroll or focus
change within 750 ms, the recorder emits a warning. Repeated clicks on that same still-inactive
control in the window emit one repeated-click warning. Leave off the effect marker for intentional
no-ops. Set `clickEffectWindowMs` for slower interactions, and call `recording.changed()` for a
host-rendered response outside the DOM. Report a slow request's route pattern to the activity trail
when the request starts so the pending click can settle immediately.

Operation, metric and error attributes keep only measurement values or short labels. Fields for
content, contact details and cost are discarded with a diagnostic. Generic conversation and session
identifiers are replaced with an alias. The browser uses the page origin as its default alias scope,
or omits the identifier when Web Crypto is unavailable. Pass the same optional `appName` to the
browser port, ingress and SQLite store to share the store's alias across all three.

To see a page's action and the server's request in one trace, send a `traceparent` header and give the
same value to the browser operation. The request tracking in `@jini-ai/http-kit/observability` passes the
header to the port. A server on another origin must allow the header.

```ts
const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const traceparent = `00-${hex(16)}-${hex(8)}-01`;
const action = port.trackOperation({ name: 'save order', traceparent });
const response = await fetch('/api/orders', { method: 'POST', headers: { traceparent } });
action.end({ outcome: String(response.status), failed: !response.ok });
```

`recordPage` watches the errors of its own window only. An app that runs part of itself in a frame calls
`recordWindowErrors` on each load of that frame, since a new document has a new window:

```ts
import { recordWindowErrors } from '@jini-ai/observability/browser';
import type { PageEnvironment } from '@jini-ai/observability/browser';

let detach: (() => void) | undefined;
frame.addEventListener('load', () => {
  detach?.();
  const environment = frame.contentWindow as unknown as PageEnvironment;
  detach = recordWindowErrors({ observability: port, environment });
});
```

Errors thrown before it attaches, while the frame loads, are missed. A WebAssembly panic arrives as a
`RuntimeError` without the panic text, so the app's panic hook must pass that text to
`port.reportError`. Console output is not read.

### A host on `node:sqlite`

`openDefaultLocalTrace` uses `better-sqlite3` unless the host gives its own `open` and `openReader`:

```ts
import type { ObservabilityStoreOpener } from '@jini-ai/core/contracts/observability-module';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import {
  openSqliteTraceDatabase, openSqliteTraceReadConnection,
} from '@jini-ai/provider-plugins/observability-sqlite-trace/load';

const openStore: ObservabilityStoreOpener = (required, options) => openDefaultLocalTrace(required, {
  ...options, open: openSqliteTraceDatabase, openReader: openSqliteTraceReadConnection,
});
```

Both come from one SQLite library, because a second one on the same file in one process can corrupt it.

### Export

Off until the app passes an `exporter` (an `ObservabilityExporterFactory` from
`@jini-ai/core/contracts/observability-module`) and `exportSettings` that turn it on. For an OTLP/HTTP
collector, pass `createOtlpExporter` from `@jini-ai/provider-plugins/observability-opentelemetry/exporter`.
Do not also run the OpenTelemetry adapter for the same service, or everything arrives twice.

The address is the collector's base, such as `https://collector.example/`; it must be `https://` unless
it is this computer. Secrets are read through `resolveCredential`; settings hold only their names. With
`createOtlpExporter`, `credentialRef` is sent as a bearer token, and a service with its own header
takes it in `headers`. To let a person change the settings, pass `exportSettings={{ value, onSave }}` to
the page, save them in the app and hand them to `observability.applyExportSettings`.

By default, an error goes with its masked message and stack. Configured store and per-report secrets
are also masked in exported labels, codes, and other text. Keys, email addresses, phone numbers and
home folder paths are masked. A library or provider can include user input in its diagnostic prose,
and masking cannot recognize arbitrary prose as private. A failed model turn, tool call or agent run
carries the masked text its source marks as the error message. An app that saves only the error type
(`errorText: 'type'`) sends no message or stack. The observability exporter omits captured prompts,
replies, tool bodies and cost under either capture setting. The page and assistant reads also omit
captured AI bodies, even when a host explicitly asks the store for full capture. The separate Langfuse adapter can send
cost and, when capture is full, captured prompts and replies.

### Assistant tools

`contributeObservabilityTools` from `@jini-ai/observability/tool-registrations` gives an assistant the
reads the page shows. Pass the server's `reader` as `traceTimings`, `clear` as `clearTrace`, and
`() => observability.exportStatus()` as `readExportStatus` for the export status tool, and
`() => observability.readLosses()` as `readLosses` for the lost records tool. The `@jini-ai/agent-plugins/observability` skill teaches how to investigate with them.

## Work that does not stop

`createRunawayWatch` warns about a call that keeps repeating at a steady rate, a processor that
stays busy, a process that keeps freezing, memory that is over its limit or keeps growing (when
the tick is given `rssBytes`) and storage that keeps growing (when it is given `storage` sizes). The host reports and ticks it; it reads only the clock
it is given, starts no timer and saves nothing. A warning holds names your code owns, counts and
times, so pass names like a route pattern or an operation name, never a URL with ids in it.

```ts
import { createRunawayWatch } from "@jini-ai/observability";

const watch = createRunawayWatch({
  now: Date.now,
  sink: {
    show: ({ warning }) => showCard(warning),
    interrupt: ({ warnings }) => notifyOwner(warnings),
    end: ({ subject, at }) => closeCard(subject, at),
  },
});

watch.count({ kind: "request", name: "GET /items", calls: 1 }); // each time one finishes
watch.freeze({}); // each time the process freezes
setInterval(() => watch.tick({ cpuCores: coresUsedSinceLastTick() }), 60_000);
```

- `show` comes first. `interrupt` follows when one cause has lasted 30 minutes, or at once when two
  different causes hold together. `end` follows 5 minutes below the limit. A subject is shown and
  interrupted for at most once in a local day. One that ended without interrupting can still
  interrupt if it starts again that day, and is then ended again.
- After a restart, call `restore` with what was shown and interrupted for today, and in `ended` only
  what was last told `end`.
- `configure({ settings })` changes the limits from the next tick; `expected` silences a name that is
  meant to repeat. A value out of range throws `InvalidRunawaySetting` and changes nothing.
- A tick more than 2 minutes after the last one (sleep, a stopped process) starts the windows again.
- At most 500 names of each kind are tracked. Calls under further names are not tracked at all, so
  they never raise a warning.
- A `memory` warning says in `memoryValue` whether `value` is the memory `in_use` (over
  `memoryLimitMb`, held for 15 minutes), the memory `added` within the hour (`memoryGrowthMb`), or
  the JavaScript memory added within the hour (`heap_added`, also `memoryGrowthMb`). The last needs
  `heapUsedBytes` on the ticks; the server part gives it.
- There is one memory warning at a time, and `value`, `limit` and `memoryValue` say what holds now.
  They are the process's figures while those cross a limit, and the JavaScript memory's while only it
  keeps growing. `since` stays when the warning began.
- A `growth` warning is about one storage: it added `storageHourlyMb` (5) or more in each of the
  last 3 hours, or `storageJumpMb` (100) within one. `value` is the bytes added. 1 MB is 1,000,000
  bytes. Give `storage` on the ticks that have a new reading; one every 10 minutes is enough.

### In the server part

`createObservabilityServer` does the reporting and the ticking. Warnings are on by default when the
store can save and read them (the SQLite trace can). Pass `sink` to also tell the app's notifier:

```ts
const server = createObservabilityServer(dependencies, {
  warnings: { sink, settings: { expected: ["GET /health"] } },
});
server.applyWarningSettings?.({ memoryLimitMb: 4000 }); // while running; what was counted is kept
```

- It counts the finished requests, operations, outbound calls, database writes, tool calls and job
  attempts that go through `server.recorder`, before anything folds or drops a record.
- It reads this process's processor and memory once a minute, whether or not samples are saved, and
  counts the freezes it watches for, so `freezes: false` also means no freeze warnings.
- Only this process is watched, not child processes or a browser's renderer. What a page reports to
  the `ingest` route of `mountObservabilityRoutes` is saved and not counted, so a page cannot raise or
  crowd out a warning. It is counted if you first wrap `server.recorder.observability` in another port,
  as with `combineObservabilityPorts`, or give it to the older browser route in `@jini-ai/http-kit`.
- A failure to count never reaches your work and is reported once through `store.onFailure`.
- Each warning is saved as a `runaway_warning` signal, before the sink is told. The `/warnings` route
  and the `observability_read_warnings` tool read them; they are not exported. One that holds again
  after its end is saved again, though the sink is not told again.
- Warnings are saved under the server's `role`. After a restart a process reads back only its own: those
  of today, so the same one is not raised twice in a day, and every one still going on, so that it is
  ended when it does not hold again.
- The `enabled` setting turns the warnings off while the app runs: from the next tick nothing is
  counted or raised, and what is going on is over.
- With `warnings: false`, or with a store that cannot keep warnings and no `sink`, nothing is counted
  and no timer is started for it. `close` stops the tick.
- To watch storage, give `warnings.storage` a `StorageProbe`. It is asked every 10 minutes, so keep
  it cheap. Each name must be a label from your code, such as `records`, never a path; other names
  are not watched. A read that fails is reported once. For SQLite databases there is
  `createSqliteStorageProbe` (`@jini-ai/provider-plugins/observability-sqlite-trace/load`):

  ```ts
  const storage = createSqliteStorageProbe({
    databases: [{ name: "records", db: { query: ({ sql }) => database.prepare(sql).all() } }],
  });
  createObservabilityServer(app, { warnings: { storage } });
  ```

  The trace file itself has a size budget, so a runaway there shows as a repeat warning instead.

To let people and the assistant change the limits while the app runs, keep them in the app and apply
them with `server.applyWarningSettings`. Pass `warningSettings={{ value, onSave }}` to
`ObservabilityPage` for a form under Resources, and `warningSettings: { read, save }` to the
observability tools for `observability_read_warning_settings` (`system.read`) and
`observability_change_warning_settings` (`system.write`).
The page's `onSave` is given all the settings; the tools' `save` is given only the ones changed.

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

Install once per console target and use one writer per file path. Before the original console call,
the ring or disk, the helper masks credentials (`redactSecretShapes`) and then runs the core masking
function (`redactErrorText`), so email addresses, phone numbers and IP addresses are masked and user
folders are written as `~`. Ids, times, ports and version numbers stay readable. `installConsoleTee`
masks the same way unless the host passes its own `redact`. Each console call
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

### Comparing releases

Open **Compare releases** or use the `observability_compare_versions` tool. Compare
version labels recorded at startup or the exact commit tags supplied to the trace
store. A slowdown needs at least 20 observations per operation in each release by
default, with P95 increasing by both 20% and at least 5 ms. A new error group needs
at least two occurrences and enough timing observations in each release. The
minimum observation count can be changed in the comparison form or tool. Shorten
the range when a report says its data was truncated.

**Save or replace baseline** snapshots the selected range's aggregate counts and
percentiles. The local reader offers the write through a write-authorized route.
For HTTP page data, enable `saveBaseline` in `createObservabilityClient` only
where the host offers the write. A saved baseline keeps its original time range
and survives automatic age and size pruning. An explicit clear can remove it.

### Checking observability in a browser test

In the test server, enable `testRunCorrelation` on the daemon configuration or
request tracking middleware and, if used, the browser observability ingress.
Enable database query recording in the test store if the test checks successful
queries. Keep the test name a fixed identifier without test data.

For each test, call `createObservabilityTestRun({ testName })`. Use its
`wrapFetch(fetch)` for same-origin app and telemetry requests, or use its
`headers()` in the browser runner to attach fresh request headers. When using
runner headers for navigation, apply them to the app's origin only. Wait for the
work to finish and flush browser telemetry before reading
`data.readTestRun({ testRunId })` through the authorized observability client using its regular fetch.
`assertObservabilityTestRun(report, { testRunId, testName, records })` rejects
unexpected failures, missing expected records, and results over a specified
duration budget. Set each expected record's kind, name, count and optional
`maxDurationMs` from the path under test. Give parallel tests separate run IDs.


### Health checks and alerts

Run `createHealthMonitor` from the Node entry in a separate process or monitoring service and
schedule calls to `poll()`. Pass `httpHealthProbe` the application's liveness URL and provide an
`alert` port that delivers to the destination your host chose. Concurrent polls share one sample.
An outage or error jump alerts once until it clears. Lost records alert on increases above the first
sample, with a lower counter starting a new baseline. Delivery failures are returned to the caller
and retried on subsequent polls if the condition persists.

To monitor error jumps and lost records, give the monitor a `readSignals` port. The server entry's
`readRecorderHealthSignals` reads the two equal error windows and loss counter from a recorder.
Expose these counts through your host's authenticated monitoring transport. By default each error
window is five minutes, and a jump requires at least ten errors and three times the prior count.
Probe, sampling, and delivery each have a five-second timeout by default. The host can override
these defaults in the monitor options.

The local Node preset's existing readiness route accepts host-owned `health.aiRuntime` and
`health.recorder` checks alongside the SQLite and shutdown checks. Supply a lightweight check
against the runtime and a recorder check such as reading the configured recorder's `recording`
status. The readiness response contains check names and booleans.

### Worker and child process messages

For each message, spread `captureTraceContext({ observability })` from
`@jini-ai/core/contracts/observability` onto the data sent by `postMessage` or
`send`. In the receiver call `runTracedMessage({ observability, traceparent:
message.traceparent, name: 'worker.read', work })` from the same entry point.
Use the receiver's own port and a fixed operation name. Only a valid W3C parent
crosses the boundary. The SQLite read adapter accepts an `observability` port
and links isolated reads automatically.
