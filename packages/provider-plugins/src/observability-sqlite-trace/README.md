# @jini-ai/provider-plugins/observability-sqlite-trace

Development and test tracing into a **separate** SQLite file: the AI trace sink
(`ai_trace/sqlite_trace`) and the observability port (`observability/sqlite_trace`).
Full capture by default. Captured content and observability text pass through
`@jini-ai/core` redaction for known secret formats and the host's exact secrets.

Never point `path` at the application database. The plugin opens its own file on first
write, runs `PRAGMA user_version` migrations, and closes it once on dispose.

## Open both trace ports from Node

Supply the host's `loadPackagedProviderPlugins` from `@jini-ai/plugins/host/node` to check the installed
trace artifact's integrity and set it up once for both contracts. The adapter opens a separate SQLite trace file using Node's built-in
driver. The returned close function drains both providers and releases their handles.

The second argument also takes `launch: { appVersion, windowsRoot }`, `homeDir` and `appRoot`, with the
meanings they have under [`openDefaultLocalTrace`](#one-call-local-store-opendefaultlocaltrace). The handle's
`fatal` [saves a crash](#saving-a-crash). Both factories take the same three as optional arguments and
return `fatal` beside their port.

```ts
import { loadPackagedProviderPlugins } from '@jini-ai/plugins/host/node';
import { openSqliteTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/load';

const { aiTrace, observability, close } = await openSqliteTrace({
  settings: { path: '/var/state/trace.sqlite', capture: 'metadata' },
  loadProviders: loadPackagedProviderPlugins,
});
```

## Failed runs

Full capture writes a `run.failure` incident for each failed trace carrying a
[shared failure record](../../../../docs/failure-record.md). Find it by run ID in
`readTraceTimeline` and parse the error event’s `attributes` JSON. Metadata and off
modes omit this incident. The daemon’s local failure trace works without this plugin.

## Headless Node host

Install `@jini-ai/plugins` and `@jini-ai/provider-plugins`. Resolve the manifest from the
application. The example uses a host implementing plugin SDK 1.0.0 and the Node 24
`open` adapter below. Use a dedicated trace file.

```ts
import { createRequire } from 'node:module';
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { loadPackagedProviderPlugin } from '@jini-ai/plugins/host/node';

const manifestPath = createRequire(import.meta.url).resolve(
  '@jini-ai/provider-plugins/observability-sqlite-trace',
);
const resource = await loadPackagedProviderPlugin({
  manifestPath, hostSdkVersion: '1.0.0', contract: 'ai_trace', id: 'sqlite_trace',
  settings: { path: 'trace.sqlite', app: 'example', scenario: 'dev' },
}, {
  factoryOptions: { open },
  validate: ({ provider }) => typeof (provider as Partial<AiTraceSink> | null)?.record === 'function'
    ? undefined : 'expected an AI trace sink with record()',
});
try {
  const sink = resource.port as AiTraceSink;
  sink.record({
    kind: 'run_started', traceId: 'trace-1', runId: 'run-1', at: Date.now(),
    agentId: 'agent', provider: 'provider', model: 'model', sessionId: null, input: null, tags: [],
  });
} finally {
  await resource.dispose({});
}
```

The loader verifies the package digests and SDK range before importing the plugin.
It runs setup with a scoped SDK and initializes one provider. For the observability
port, make a separate call with `contract: 'observability'` and a validator for that
port. Dispose each resource when its work finishes. Supply `exactSecrets` and
`onFailure` alongside `open` to configure redaction and report write failures. Pass `homeDir` to the
provider factories to hide a home folder outside the usual `/Users`, `/home` and `C:\Users` folders
in stored error messages and stacks.

### Hosts that import the server module directly

Use the unversioned server export when your host needs a literal import for its bundler.
Keep checking that the resolved module is the one beside the manifest. Verify the
`server/index.mjs` integrity digest before importing, as with any direct plugin load.

```ts
const manifestUrl = import.meta.resolve('@jini-ai/provider-plugins/observability-sqlite-trace');
const expectedEntry = new URL('server/index.mjs', manifestUrl).href;
const resolvedEntry = import.meta.resolve('@jini-ai/provider-plugins/observability-sqlite-trace/server');
if (resolvedEntry !== expectedEntry) {
  throw new Error(
    `SQLite trace plugin entry mismatch. Manifest entry: ${expectedEntry}. Resolved entry: ${resolvedEntry}. ` +
    'Use @jini-ai/provider-plugins/observability-sqlite-trace/server from the same installed package as the manifest. Reinstall the package if the paths still differ.',
  );
}
// Verify the manifest's server/index.mjs digest against the file at expectedEntry here.
const { default: plugin } = await import('@jini-ai/provider-plugins/observability-sqlite-trace/server');
```

## Site host

Resolve `@jini-ai/provider-plugins/package.json` with Node's package resolver.
Discover `plugins/observability-sqlite-trace/<package-version>/jini.plugin.json` beneath that root,
then use the existing preview/install/enable/configure flow and provider artifact loader.
Installing the npm package does not activate the plugin.

## Wiring

Pass the driver as a SQLite trace provider option when initializing each selected contract:

```ts
const input = { path: tracePath, app: 'jini', scenario: 'dev', commit };
const factoryOptions = { open, exactSecrets, onFailure: reportTraceFailure };

const aiTrace = await providerHost.initialize({ contract: 'ai_trace', id: 'sqlite_trace', input }, { factoryOptions });
const observability = await providerHost.initialize({ contract: 'observability', id: 'sqlite_trace', input }, { factoryOptions });
```

`open({ path })` returns `{ exec, run, query, transaction, close }` (see `contract.ts`).
The port supports async implementations and `?` positional binding. Each initialized
provider owns and closes its connection. Both connections can use the same trace file.

For a host-supplied SQLite durability policy, pass `synchronous` as `'off'`, `'normal'`,
`'full'`, or `'extra'` in the local trace options or the packaged provider settings.
The bundled driver defaults to `'normal'`. The setting applies only to the trace connection.

### One-call local store: `openDefaultLocalTrace`

`openDefaultLocalTrace({ appName, dataDir }, options)` from
`@jini-ai/provider-plugins/observability-sqlite-trace/default` opens both ports over one file.
It returns `undefined` when the store cannot be opened.

| Option | Meaning |
|---|---|
| `path` | Trace file. Defaults to `<dataDir>/traces/<appName>.sqlite`, with `~/.jini/observability` as the data directory when omitted. |
| `scenario`, `commit` | Tags on every record; default `default` and `unknown` |
| `retention` | `{ maxAgeMs, maxBytes }`, or `false` to keep every record |
| `onFailure` | Receives `{ error }` for every storage failure; the console warns once |
| `capture` | `metadata` (default) or `full`: whether prompt, reply and tool text is saved |
| `recordDbQueries` | `all` (default), `every` (including short standalone queries and repeats), `failed`, or a number of milliseconds |
| `repeatedQueryThreshold` | Executions of one SQLite statement shape per request before reporting it (default 10) |
| `errorText` | `redacted` (default) keeps an error's masked message and stack; `type` keeps only its type, code and location, even in `full`. `capture` does not change it |
| `homeDir` | The user's home folder, hidden in stored error messages and stacks |
| `appVersion`, `windowsRoot` | With `appVersion`, this process start is recorded as a launch |
| `appRoot` | The application's own folder; a saved crash keeps code locations relative to it |
| `open`, `openReader` | Your own SQLite library instead of `better-sqlite3`; give both or neither |

The result's `errorText` is what the store applies.

#### Your own SQLite library

`open` is the writer's opener, the same as on the provider factories. `openReader` opens the
read-only connection, the same as `open` on `createTraceTimingsReader`. With both given,
`better-sqlite3` is never loaded. On Node's built-in `node:sqlite`:

```ts
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import {
  openSqliteTraceDatabase,
  openSqliteTraceReadConnection,
} from '@jini-ai/provider-plugins/observability-sqlite-trace/load';

const trace = openDefaultLocalTrace({ appName, dataDir }, {
  open: openSqliteTraceDatabase,
  openReader: openSqliteTraceReadConnection,
});
```

Both must use the same SQLite library, because a second one on the same file in one process can
corrupt it. Giving only one is refused with `sqlite_trace_driver_incomplete`. As with
`better-sqlite3`, the library is checked first: `open` is called with `:memory:` and that connection
is closed at once. If it throws, the helper warns once, reports to `onFailure` and returns
`undefined`. `openAppTrace` takes the same pair.

**Bundled apps must declare `better-sqlite3` themselves.** The helper loads it with
`createRequire` from its own location, so a bundler (esbuild and similar) neither inlines it nor
records the dependency. Add `better-sqlite3` to the app's `dependencies`, or the packaged app
reports `OBSERVABILITY_SQLITE_UNAVAILABLE`.

### Launch records from provider factories

Pass `launch: { appVersion, windowsRoot }` in the optional factory arguments to
`createSqliteTraceProvider` or `createSqliteObservabilityProvider`. Both fields are optional.
`appVersion` records the host version, and `windowsRoot` can supply the Windows system
directory for the computer model lookup. Pass the option to both factories to stamp rows from
both. Factories writing to the same file in one process share a launch record. Disposing the
last recording provider marks that launch as stopped.

### Local failure recording in installed applications

`openAppFailureRecord({ appName, dataDir })` is the errors-only default for hosts running on the
user's machine. It saves reported errors and failed assistant runs in a separate SQLite file under
the application's private data directory. The store masks credential shapes and accepts
`exactSecrets` for known values without recognizable shapes. It drops records after 30 days or
when the 250 MiB limit is reached, whichever comes first.

Call it once with a user-local `dataDir`. Supply either the optional SQLite dependency or the
host's existing paired `open` and `openReader` adapters. Pass its `port` to the host's normal
error reporting, its `aiTraceSink` to the run recorder, and call `dispose` at shutdown. Bind
the host's authorized settings control to `settings.read()` and `settings.set({ enabled })`.
Give that same `settings` object to the observability tool registrations as
`failureRecordingSettings` so authorized assistants can read or change the preference.

The preference persists locally and is checked for each new failure. Turning recording off leaves
previous records to expire on schedule. Use `openAppTrace` separately for explicitly enabled full tracing.

### One call for a host: `openAppTrace`

```ts
import { openAppTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';

const { port, aiTraceSink, dispose } = openAppTrace({ appName, dataDir, development });
```

It takes the same options as `openDefaultLocalTrace`, plus `enabled`, and
always returns usable ports. It also returns `timings`, the reader for this file's
[timings and launches](#which-reader-to-use); a trace that is off reads as empty, and its reports say `recording: false` so that a
screen does not show "nothing measured" as "nothing slow".

- **On** when `development` is true. Off otherwise, unless `enabled: true`. Off means a
  disabled port, a discarding sink and no file. No environment variable is read.
- **Capture** is `metadata` even in development; pass `capture` to choose.
- **Launches**: each process start gets one row (see the table below) and every row written
  during it carries its `launch_id`. `dispose` records the clean stop. Pass `appVersion` so
  timings can be compared between builds. On a computer where Windows is not in `C:\Windows`, pass
  `windowsRoot: process.env.SystemRoot` so the computer model can be read.
  `openDefaultLocalTrace` records a launch only when given `appVersion`.
- **Limits** are 60 days and 250 MiB, oldest dropped first (`openDefaultLocalTrace` keeps
  seven days and 50 MiB). `retention` changes them and cannot remove them.
- **Slow queries**: only database queries over 50 ms, and failed ones, get their own span.
  Every query a request ran is still counted on its span, as `db.query_count` and
  `db.query_time_ms`. The recorder reports repeated SQLite statement shapes even when it skips
  their individual rows. The request shows how many shapes reached the repetition threshold and
  how many times the most common one ran. The recorder keeps neither SQL text nor shape fingerprints
  for this feature. Set `repeatedQueryThreshold` to change the repetition threshold.
- **It never stops the app.** A missing driver or an unusable file warns once; `dispose`
  never throws.

### Saving a crash

A queued write needs the event loop to run again, which a dying process never does. `fatal.reportFatal` saves
one crash before it returns, and never throws. It is on the result of the three openers, both provider
factories and `createSqliteTraceStore`, and absent when the trace is off or held only in memory.

```ts
const result = trace.fatal?.reportFatal({ crash, error });
if (!result?.saved) writeToAppLog('crash not saved');
```

`crash` is a `ProcessCrashSignal`. Make `crashId` once per crash and pass it as `incidentId` too if the error
is also reported through `reportError`, so the two are counted once.

The record waits in `<trace file>.crashes`, readable only by its owner, and is imported when the trace is next
opened, into `crashes` and `errors`. It holds the error's type, code and code locations, plus the masked
message unless `errorText` is `'type'`. At most 20 wait at a time; a further one returns
`errorCode: 'sqlite_trace_crash_limit'`. `clear` removes waiting records too, except one
still being written, which counts as after the clear.

### Exact secrets in linked evidence

An accepted error report with exact secrets and a trace ID protects the evidence already saved for
that trace in the same transaction as the report. Up to 256 linked rows and 1 MiB of text can be
masked exactly, including error facts. A report that exceeds that limit or cannot continue an earlier
masking rule withholds its trace's evidence text from reads and exports. IDs, timings, fixed states,
and measurements stay available. Use opaque IDs that carry no evidence text.

The file keeps an authenticated, encrypted masking rule for the trace. Stores opened by one provider
process share the key, which stays in memory. Later writes authenticate and apply the rule inside
their write transaction. A writer that cannot open it, including after a restart, withholds evidence
text. All processes sharing the file need this write policy. Regular maintenance clears withheld
text in small batches. It retains the protection while linked rows remain and until the longest known
retention age has passed.

Secrets configured on the store are masked as each record is saved, so a report that repeats them
rewrites and withholds nothing. Nor does another report whose secrets this process has already
removed from the trace. Configure the same secrets on every process that writes the file.

Closing drains accepted reports through the ordinary write queue.

### Clearing the trace

```ts
await trace.clear();                   // everything
await trace.clear({ before });         // only what is from before this time (epoch ms)
```

Returns `{ removed }` and makes deleted pages reusable. Files configured for incremental
reclamation can also release pages to the filesystem. It is safe while the app is writing: it
runs on the writer's own connection after draining the queue. It includes everything saved up to
the start of deletion, including rows saved by another process during the drain. Later writes
survive. Trace protection is removed when all of its linked rows are gone. The current launch and
other running launches stay recorded. A trace that is off removes nothing. If the file cannot be
written, the clear rejects. Deletion releases the write lock between batches.

The assistant tool `observability_clear_trace` (in
`@jini-ai/observability/tool-registrations`) does the same when the host passes
`clearTrace: trace.clear`. It sets `requiresConfirmation`, so a person approves every call.

Give `port` to whatever takes an `ObservabilityPort`, including the SQLite kernel's
`observability` option in `@jini-ai/db/kernel/sqlite`. Keep this file apart from the app's
own databases.

### What `metadata` capture stores

**Not stored:**

- the text of prompts, replies, reasoning, tool input and tool results (only character
  counts, and byte counts for tools)
- model, tool and run error messages, when `errorText` is `type` (the words `model_error` and
  `run_error` are stored instead)
- the `run.failure` incident
- SQL text and bound values
- an outbound call's path, query string and user info

Error text is separate from capture. While `errorText` is `redacted` (the default), a failed
model turn, tool call or run keeps its masked message at every capture level, including `off`. A
failed tool's message is error text, so it is kept; a successful tool's result is not.

**Stored**, on every row with its `app`, `scenario` and `commit`:

| Table | Fields |
|---|---|
| `runs` | trace, run, agent and session ids; parent trace and span ids; provider; model; start and end time; outcome; error code; input character count; the run's `tags`; turn, tool call and tool error counts; input and output tokens |
| `turns` | trace and turn ids; index; start and end time; model; input, output and reasoning character counts; input, output, cache read, cache write and reasoning tokens; time to first token; stop reason; error code; tool call count; host-measured payload sizes |
| `tool_calls` | trace, turn, tool call, bridge and delegated tool-use ids; tool name; input and output character and byte counts; image count and bytes; error and abandoned flags; error class; failure stage; start and end time |
| `spans` | span, trace and parent ids; kind; name; start and end time; outcome; failed flag; error type (the error's `name`); attributes (below) |
| `errors` | error id; operation; label; level; trace and span ids; the error's type and code in place of its message; the code locations of its stack; the attributes the caller passed; time; placeholder flag |
| `resource_samples` | only with `resourceSampling`: time, process role and id, memory figures, trace, run and turn ids |
| `trace_counters` | how many writes were lost, and one `expired:<error id>` row for each error that retention removed (the newest 10,000) |
| `launches` | when launch recording is enabled: launch id; process id; application version (as the host passed it); OS platform and version; CPU architecture; processor model; computer model (e.g. `MacBookPro18,3`, empty when it cannot be read); memory size; Node and Electron versions; start, last seen and clean stop time |

A launch row never holds the computer's name, a user name, a serial number or a path. The six
tables above it also get a `launch_id` column.

Span attributes, by kind of work:

- request: method, validated route pattern at completion, status, request id, query count and query time
- database query: system, operation, table, SQLite result codes
- outbound call: method, scheme, host, port, status
- agent run: run id, agent name, a local conversation alias, status, token counts
- `trackOperation`, `recordFinished` (including browser events) and `recordBudget`:
  operation names and allowed attributes the caller passes

SQLite uses the same app-scoped alias for agent conversations, run sessions and guard holders.
It stays stable across upgrades and changes to the redaction configuration.
Session lookup accepts an alias or the original ID and supports existing rows. Existing rows
are retained as written. Rows with the former pseudonym can only be found by their original ID
when the lookup receives the original `exactSecrets` for that app, scenario and commit. Generic browser attributes carry only the conversation alias. Dedicated browser agent
events and exports omit conversation identifiers.

**Read this before relying on it.** Names, ids, tags, labels, attributes and stop reasons are
the caller's own strings: `metadata` does not judge what is in them. Most pass secret
redaction (known secret formats and the host's exact secrets); provider, error codes and
error classes are stored as reported. Stack locations are file paths on the machine, which
can contain an account name. A guard incident (`recordGuardIncident`) keeps its message,
samples and holders in every capture mode.

### Adapter for the server host's better-sqlite3 driver

```ts
import Database from 'better-sqlite3';

type Binding = string | number | bigint | null | Uint8Array;
type Statement = { sql: string; params?: readonly Binding[] };

const open = ({ path }: { path: string }) => {
  const db = new Database(path);
  return {
    exec: ({ sql }: { sql: string }) => { db.exec(sql); },
    run: ({ sql, params = [] }: Statement) => Number(db.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }: Statement) =>
      db.prepare<Binding[], Record<string, unknown>>(sql).all(...params),
    transaction: async <T>({ work }: { work: () => T | Promise<T> }) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const value = await work();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        if (db.inTransaction) {
          try { db.exec('ROLLBACK'); }
          catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Could not roll back trace migration'); }
        }
        throw error;
      }
    },
    close: () => { if (db.open) db.close(); },
  };
};
```

The adapter uses explicit BEGIN and COMMIT because better-sqlite3's own
`transaction()` rejects an async body. The store serializes writes for each
connection and serializes migrations across the plugin's connections.

### Adapter for Node's built-in `node:sqlite`

Apps that use Node 24's `DatabaseSync` need no extra dependency. `run()` returns
`{ changes, lastInsertRowid }` and `changes` is a number unless the database is
opened with `readBigInts`, so the adapter converts it as the contract requires.
`all()` returns row objects, and `isOpen` and `isTransaction` report the
connection and transaction state.

```ts
import { DatabaseSync } from 'node:sqlite';

type Binding = string | number | bigint | null | Uint8Array;
type Statement = { sql: string; params?: readonly Binding[] };

const open = ({ path }: { path: string }) => {
  const db = new DatabaseSync(path);
  return {
    exec: ({ sql }: { sql: string }) => { db.exec(sql); },
    run: ({ sql, params = [] }: Statement) => Number(db.prepare(sql).run(...params).changes),
    query: ({ sql, params = [] }: Statement) => db.prepare(sql).all(...params),
    transaction: async <T>({ work }: { work: () => T | Promise<T> }) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const value = await work();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        if (db.isTransaction) {
          try { db.exec('ROLLBACK'); }
          catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Could not roll back trace migration'); }
        }
        throw error;
      }
    },
    close: () => { if (db.isOpen) db.close(); },
  };
};
```

Like the better-sqlite3 adapter, it issues BEGIN and COMMIT itself so the body can
be async, and `close` is safe to call twice.

## Recording every incident

Give the app's `ErrorReporter` the SQLite observability port. When a boundary
passes its operation tracker to `record`, the returned `errorId` is stored as
`errors.error_id` along with the tracker's `trace_id` and `span_id`.

```ts
import { createErrorReporter } from '@jini-ai/core/errors/reporter';

const reporter = createErrorReporter({ ids, clock, logger, catalog, versions, observability: sqlitePort });
const tracker = sqlitePort.trackOperation({ name: operation });
const { errorId } = reporter.record({ error, step, operation, tracker });
```

For an app that also sends incidents to Sentry and exports spans to OpenTelemetry,
create the tracker and reporter from the combined port. Put SQLite first so its
trace and span IDs are the ones copied into the incident report.

```ts
import { combineObservabilityPorts } from '@jini-ai/observability';

const observability = combineObservabilityPorts({ ports: [sqlitePort, sentryPort, otelPort] });
const reporter = createErrorReporter({ ids, clock, logger, catalog, versions, observability });
const tracker = observability.trackOperation({ name: operation });
const { errorId } = reporter.record({ error, step, operation, tracker });
```

## Settings

- `path` (required) — the trace file.
- `app`, `scenario`, `commit` — tag columns on every row (defaults `jini`, `default`, `unknown`).
- `capture` — `off`, `metadata` or `full` (default `metadata`).
- `errorText` — `redacted` (default) or `type`. `type` keeps no message even in `full`. The settings
  form also offers `capture`, which follows the capture level: only `full` keeps error messages.
- `recordDbQueries` (observability entry) — `all` (default) keeps all queries within a trace and
  standalone queries that fail or take over 50 ms. `failed` keeps only failures. A number keeps
  failures and queries that exceed that many milliseconds.

**Error messages are kept whatever `capture` is,** with secrets removed; a message can still hold
text from someone's request. With `errorText: 'type'`, a reported error keeps only its type, its code,
its ids and the code locations of its stack, including those of `cause` and `AggregateError` members. Guard incident
messages are written by the guard and stay. Other caller-supplied values are stored as
given, after secret redaction: span names and attributes, request paths, tags and a guard
`message` the host passes itself.

## Reading a run

The launch model takes precedence. When the runtime names a model only after
launch, the first nonblank turn model fills the run row. Each turn keeps its own
model if the runtime switches later. The reader also fills this gap for older
files without writing to them.

The stored `outcome` describes the run lifecycle. A completed reply can still
include failed tool attempts. The CLI and the reader's `run[].summary` show
`succeeded_with_tool_errors` in that case. Check individual results to tell
whether a retry recovered the operation. A missing terminal outcome stays
unknown.

## Schema

A file that has recorded a launch also has the `launches` table and a `launch_id` column on the
six tables below. Both are added when first needed and leave `user_version` alone, so an older
version of this package still opens the file. Rows written before, or by a connection that
records no launch, have no `launch_id`.

The `crashes` table is added the same way, when the first [saved crash](#saving-a-crash) is imported.

Six tables: `runs`, `turns`, `tool_calls`, `spans`, `errors`, `resource_samples`, each
carrying `app`, `scenario` and `commit`. AI trace events fill the first three and the run
half of `runs`; observability signals fill `spans`, `errors` and correlation columns;
`resource_samples` holds the memory timeline. `user_version` versions the file: v1 is the
five-table layout, v2 adds `resource_samples`, the payload-size columns, and
`errors.code`/`errors.details`. v3 rebuilds the trace tables as `STRICT`, adds the incident placeholder flag and
stores the writer's overload count in `trace_counters`. The same table now also holds the
`expired:<error id>` rows, at most 10,000, so that a lookup by id can tell a removed error from one
that was never saved. Earlier schemas migrate
in a transaction on first write. A repeated incident keeps its first cause.
The producer can mark its placeholder with `reportError.context.synthetic`;
a real cause can replace that placeholder once.

The writer defers work and commits up to 128 queued entries per transaction.
With a short queue a transaction stops after 2 ms and yields to the event loop.
The limit grows with the queue, and from 512 waiting entries a whole batch is
taken. Its 2,048-entry buffer reserves 128 entries for incident causes. The factory
result's `droppedWrites({})` counts overload losses, rolled-back entries, writes
refused after shutdown started and reported errors that could not be read, for
that writer. The database counter is updated on
successful batch commits and when the store closes.
SQLite I/O executes where the host's injected driver runs.

Once it has saved 128 records and the queue has then stayed empty for 100 ms, the
writer runs a passive WAL checkpoint, so that the checkpoint does not run inside a
commit that requests wait on. An app that never pauses is left to SQLite's
automatic checkpoint. The bundled drivers set that to 4,000 pages and keep up to
128 prepared write statements. A host's own driver keeps its own settings and gets
the same time limits and idle checkpoint.

Writer failures sent to the factory's `onFailure(event)` include `event.kind`
and `event['db.sqlite.error_code']`, alongside a safe `event.error` whose message
names the operation and reports the code. With `openSqliteTrace`, the callback is
`onFailure(error, event)`. Import `SqliteTraceFailureKind` and
`SqliteTraceDiagnostic` from the `/server` or `/load` subpath.

The stable failure kinds are `migration_failed`, `database_corrupt`, `disk_full`,
`busy_locked`, `constraint` and `unknown`. Extended result codes keep their
original value in the diagnostic. A known SQLite condition takes precedence over
`migration_failed` during migration. When no result code is available, the field
is `unavailable`. The provider's own unsupported-schema error uses
`sqlite_trace_unsupported_schema`. Diagnostics omit SQL and raw driver messages.

The trace needs a file of its own. One that already holds tables, none of them the
trace store's, is refused with `sqlite_trace_not_a_trace_file` before any migration,
index or retention, and the packaged openers leave its journal mode alone. A host's
own `open` may already have switched it to WAL. An empty file, a new one and a
trace file from any earlier version open as before.

Pass `failureObservability` to either factory or to `openSqliteTrace` to attach
the same fields to `sqlite.trace.incident` spans and incident reports, and to
`sqlite.trace.shutdown` when a writer encountered a failure. The shutdown span
uses the writer's latest failure. Use an independent host observability sink
that can report when this SQLite file is unavailable.

Programmatic callers can also pass `tableLimits` in provider settings, or inside
`retention` when opening an app trace. For example,
`{ process_samples: { maxAgeMs: 3600000 }, errors: { maxBytes: 1048576 } }`
allows one hour of process samples and one MiB of error row payload.
The age replaces the file age for that table. Table size uses SQLite's
`dbstat` aggregate payload when available. Other drivers sum value lengths in bytes. The overall
file budget includes indexes. Open work stays protected and children of a run
are removed with their owner. Error facts follow the error.

With table limits set, pruning checks expiry first, then individual byte
limits, then overall pressure. Within each step the order is resource samples,
process samples, page paints, product events, startup steps, run timings,
retries, spans, turns, tool calls, runs, jobs, freezes, runaway warnings,
launches, errors and crashes. Under overall pressure failed jobs wait until
ordinary telemetry is gone. Omit table limits to keep the existing policy.

Set `maxAgeMs` or `maxBytes` in provider settings to enable retention. An omitted
age limit defaults to seven days and an omitted byte limit to 50 MiB. Retention
runs after the first committed batch and hourly while the connection is open.
Under sustained byte pressure, it continues in bounded passes while it can remove eligible rows.
Both limits cover the whole file, whichever app, scenario or commit wrote a row:
it prunes expired completed work first, then the oldest eligible rows under
pressure. The signal tables are trimmed with the rest. Recent errors, including crashes, and failed jobs are kept while routine rows can be removed. A run still owns only the rows that share its tags. `pruneCompletedTraces`
stays bound to the tags it is given. Retention measures live SQLite pages,
allowing SQLite to reuse free pages; the WAL is recycled when no other
connection is using it and is not counted. Active traces and the database's
minimum footprint can keep it above the configured budget.

Retention is built to stay out of the way of the process that runs it, and of
others sharing the file. It searches for old rows outside its write
transaction, stops starting new batches after about 50 ms, then pauses for at
least ten times as long as the pass took (at least one second). It waits at most
250 ms for another process's lock; a busy or failed pass is reported and retried
after a minute. The first open of an existing file adds the time indexes that
retention reads, which takes a moment on a large file.

For an archived `traces.db`, open the file read-only and use
`readTraceTimeline({ db, by: { incidentId } })` without a tag filter. The
result contains the stored incident cause.

## Observability records and reads

`store.signals.record(signal)` saves the signals of `@jini-ai/core/contracts/observability-module`: run
timing and retries, job runs, start-up steps, freezes, page paints, resource samples with processor use, and
crashes. A store opened with `openDefaultLocalTrace` or `openAppTrace` exposes it as `signals`, and
`openSqliteTrace` does when the loaded plugin provides it. Like every trace write it never throws into the
caller: a signal that cannot be saved is reported through `onFailure`.

Each kind has its own table, made with the first signal of that kind, so the file stays at schema version 5
and a host that sends none gains none. An error report that carries its `origin` or thrown value also gets a
row of grouping facts: origin, type, code, file, function and group id. The thrown value itself is not stored.
`minifiedOrigins` groups those origins' errors by operation instead of by file and function.
A group leaves out the line number, so two different errors of one type from the same function (or from small
callbacks inside it) share a group and are counted as one.

`timings` on an opened store, or `createTraceObservabilityReader({ path })` from the `reader` entry, reads
AI runs and totals, error groups, crashes, resource samples and series, freezes, jobs and totals, start-up
steps and page paints. Every read covers the last 24 hours unless given `since`, returns at most `limit`
rows with `truncated` set when more exist, and gives `null` for a figure nobody recorded. A job still queued
or running is returned whatever its age. It is `stuck` after `jobStuckLimits.byName[name]`, else the read's
`stuckAfterMs`, else `jobStuckLimits.afterMs`, else 15 minutes. Error reads return the masked message; no
read is an export.

## Repeated work

A loop or a polling page can make the same call hundreds of times a minute. The observability port folds
a flood of identical quick successes, and keeps one rule: **a trace that is kept is complete, and a trace
is folded only as a whole.** It folds requests, database queries, outbound calls and operations.

- A request, or work with no parent, is counted across the process. The first 10 quick successes of a
  name and outcome in a minute are saved one by one. A later one is folded together with everything it
  ran.
- Anything that runs inside a request or operation stays with it: when the outer one is saved, so are
  they. A repeat is never counted across parents. Under one parent, the first 10 of a name and outcome are
  saved and the rest become one span under that same parent, written when it ends or the minute does
  (sooner when there are very many different ones).
- **A span with `repeat.count` stands for that many calls**, with `repeat.total_ms` and `repeat.max_ms`.
  Anyone querying the file directly must count it that way. It keeps the route or the operation and
  table, not the attributes of any single call. When it has no parent, its trace id is its own.
- Never folded: AI runs, tool calls, errors, budget cuts, failed work, and work slower than 50 ms. Any of
  these saves the whole trace it happens in.
- A call that is still open after 50 ms is saved, so work that hangs leaves a row.
- `close` and `clear` first write what is still held in memory. Until then a reader sees folded calls
  only once their minute is over, and a process that dies loses at most that minute's counts.
- Errors and AI runs find held work through the `open` function, so stores that share one trace file
  must be given the same function.
- Timing reports add `repeat.count` and `repeat.total_ms` to their counts and totals. For percentiles,
  the folded calls all count at their mean duration, so a percentile among them is an estimate.

## Timings

### Which reader to use

**Never open a trace with a second SQLite library in the process that writes it.** `better-sqlite3`
and `node:sqlite` each carry their own copy of SQLite, and on macOS and Linux closing a file in one
drops the locks the other holds on it, which can corrupt the file.

| The process | Timing reports and launches |
|---|---|
| writes with `openAppTrace` or `openDefaultLocalTrace` | `trace.timings`, which includes what is still queued |
| writes with its own `open(path)` driver | `createTraceTimingsReader({ path, open })` with the same library |
| writes with `openSqliteTrace` (`node:sqlite`) | `createTraceTimingsReader({ path })` |
| only reads, such as `trace-run.mjs` | `createTraceTimingsReader({ path })` |

`open` returns a read-only connection and must be synchronous. Each read opens and closes its own:

```ts
import Database from 'better-sqlite3';

const timings = createTraceTimingsReader({ path, open: ({ path }) => new Database(path, { readonly: true, timeout: 5000 }) });
```

The other readers (`readTraceTimeline`, `readTraceMemory`, `listSessionTraces`) and
`pruneCompletedTraces` use the `db` they are given, so the same rule picks its library: in a process
writing with `better-sqlite3`, pass a connection made with
[the adapter below](#adapter-for-the-server-hosts-better-sqlite3-driver), not
`openSqliteTraceDatabase`, which is `node:sqlite`.

### Reports

Run local tracing on in development, off in production unless the host chooses:
[`openAppTrace`](#one-call-for-a-host-openapptrace) does that from a `development` flag. Jini reads
no environment variable for this. When queries are filtered (`recordDbQueries`), `db.query` rows
cover only the slow and failed ones; the totals are on each request span.

A page's own telemetry posts are the one kind of request that leaves no `http.request` row, and only
when the post succeeds and takes 50 ms or less. The telemetry ingress marks its answer with the
`x-jini-quiet-request` response header, so a host's route adapter must pass response headers on.

```ts
import { readTraceTimings, readSlowestTraces, readTraceTimingExamples, readTraceSpans } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';

const { rows, truncated } = await readTraceTimings({ path }, { sort: 'p95', kinds: ['http.request'], minCount: 20, limit: 20 });
const slowest = await readSlowestTraces({ path }, { limit: 5 });
// The slowest occurrences behind one row.
const examples = await readTraceTimingExamples({ path }, { kind: rows[0]!.kind, name: rows[0]!.name, limit: 10 });
// Every span of one trace, oldest first, whatever its age: { spans, truncated }.
const trace = await readTraceSpans({ path }, { traceId: examples[0]!.traceId!, limit: 200 });
```

Each read covers the 24 hours before `until` (or now). Pass `since` for another start, `0` for all
time. One percentile report ranks at most the newest 200,000 rows of its window and sets `truncated`
when it left some out. The examples here read with `node:sqlite`; in the writing process use the
reader named above.

The same reports from a shell: `node trace-run.mjs <trace.sqlite> --timings` (or `--slowest`), with
`--since` (`--since 0` for all time), `--until`, `--kind`, `--name`, `--limit`, `--sort` and `--json`. For the assistant, pass
that reader (`trace.timings` for `openAppTrace`) as `traceTimings` to the observability tools.

All three row reads also take `appVersion` and `arch`, to compare builds or machines. They match
the launch that wrote the row, so rows with no launch record are left out when either is given.

### Launches and unexpected ends

```ts
import { readTraceLaunches } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';

const { launches, truncated } = await readTraceLaunches({ path }, { since: 0, appVersion: '2.1.0' });
// Newest first: { launchId, appVersion, os, osVersion, arch, computerModel, ..., startedAt,
//   lastSeenAt, stoppedAt, status }
```

A launch is listed when it was alive in the window (the same 24-hour default). `status` is:

- `stopped`: `dispose` recorded a clean stop.
- `running`: no stop recorded, and its process is still there.
- `ended_unexpectedly`: no stop recorded and the process is gone, or its pid now belongs to a
  process that started after the launch was last seen.
- `unknown`: a process holds the pid but its start time cannot be read (Windows, or no `ps`), the
  launch has not been seen for three minutes, and the machine has not restarted since.

The status is judged from the process list of the machine doing the read, so it is meaningless for a
file copied from another machine or written from another container. A process killed before its
queued stop was written also reads as `ended_unexpectedly`.

The next start that records a launch also writes one crash for each earlier launch of the same app and
scenario that reads `ended_unexpectedly`: reason `ended_unexpectedly`, dated at its last beat, under the
launch's process role (`processRole` on the openers, `launch.role` on the factories). It is left out when
that launch already saved a crash for the same role, or any crash when it named no role. Each launch is
judged once, and `onCrashImported` is told. Launches recorded before this was added are not reported. A
process that exits without `dispose` is reported too, so dispose on every normal way out.

- Percentiles are nearest-rank: the smallest recorded duration at or above that share of the rows.
- Work that is still running is left out.
- Requests group by method and route pattern, never by the raw path.
- Browser events carry the duration measured in the page. A port without `recordFinished` receives
  them as operations with a `duration_ms` attribute.

## Memory and payload observability

A memory incident is read back from the same file as a failing run.

- **`resource_samples`** — one row per reading: `ts`, `role` (`site-server`, `daemon`,
  `renderer`, `main`, `cli-child`), `pid`, `rss`, `heap_used`, `external`, `array_buffers`,
  `sqlite_memory_used`, `event_log_retained_bytes`, and `trace_id`/`run_id`/`turn_id` while a
  run is active. Pass `resourceSampling` to the `ai_trace/sqlite_trace` provider options to sample every 10 s during
  a run, every 60 s idle, and at each run/turn boundary:

  ```ts
  const factoryOptions = {
    open,
    resourceSampling: {
      role: 'daemon',
      readEventLogRetainedBytes: () => eventLog.retainedBytes(), // the host's own meter
      readSqliteMemory: () => sqlite3MemoryUsed(),               // the host's own meter
    },
  };
  ```

  `readMemory` defaults to `process.memoryUsage()` where a Node process exists; a renderer
  injects its own. `schedule` is a timer port for tests. Configure one AI trace provider per process for sampling. The observability
  provider rejects this option because only the AI trace provider receives run boundaries. When runs overlap, each active trace gets a row from
  the same timer reading. A completed turn clears only its own trace's turn ID.

- **Payload sizes** — `tool_calls.input_bytes`/`output_bytes` come from the captured text's
  UTF-8 size (kept even in `metadata` capture), and `image_count`/`image_bytes` summarize
  image media on the result. Inline images contribute their encoded size and offloaded
  images contribute the saved file's `byteLength`. `turns.raw_frames`, `raw_bytes` and `events_json_bytes` are
  host-measured: call `sink.recordPayload({ traceId, turnId, rawFrames, rawBytes, eventsJsonBytes })`
  after a checkpoint. Unknown columns stay null.

- **Budget events** — `port.recordBudget({ budget, originalBytes, keptBytes })` writes a
  `budget.<budget>` span with `budget.original_bytes`/`budget.kept_bytes`. Wire every cap
  that cuts data to it: for the in-memory event log, pass `onBudget` when creating it and
  forward the complete report. A per-run cut with a `runId` appears in that run's memory view
  when the tag scope has one matching owner, even outside an active span. Whole-log cuts
  stay unassigned.

- **Guard incidents** — `port.recordGuardIncident({ code, message, samples, holders })`
  writes one `errors` row (`operation = 'memory.guard'`) with the code, the specific
  message, the bounded last samples in `details`, and the top holders
  (`guard.open_chat_id`, `guard.largest_message_bytes`, `guard.event_log_bytes`) in
  `attributes`. Omit `message` to get a specific line built from the samples and holders.
  "Why did it restart" is one query: `SELECT * FROM errors WHERE code = 'rss_guard_restart'`.

## Reading a failing run back (5 Whys)

Copy the `ERR-…` ID from the failure and use it to find the first failing event
and the work that led to it. The shipped script opens the trace file read-only
with Node 24's built-in SQLite driver and follows linked resume segments.

```sh
plugin_dir='node_modules/@jini-ai/provider-plugins/plugins/observability-sqlite-trace/<version>'
node "$plugin_dir/trace-run.mjs" trace.sqlite --incident ERR-0123-4567-89AB-CDEF
node "$plugin_dir/trace-run.mjs" trace.sqlite --run run-id
node "$plugin_dir/trace-run.mjs" trace.sqlite --trace trace-id --json
node "$plugin_dir/trace-run.mjs" trace.sqlite --run run-id --memory
```

Replace `<version>` with the installed package version. The default output has one
line per event with its UTC time, kind, name or operation, duration when available,
and error marker. Incident lines include the incident ID and message. Add `--json`
to any lookup to get the raw timeline with `traces`, `run`, and `events`.

The same reader accepts the `query` method of a `SqliteTraceDatabase` adapter.
Pass one of `{ incidentId }`, `{ runId }`, or `{ traceId }`. The second argument can
narrow the lookup by any of `app`, `scenario`, or `commit`. It can disambiguate IDs
reused across tag sets.

```ts
import { readTraceMemory, readTraceTimeline } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';

const input = { db, by: { incidentId } };
const tags = { app: 'jini', scenario: 'dev', commit };
let timeline = await readTraceTimeline(input, tags);
for (;;) {
  for (const event of timeline.events) processEvent(event);
  if (!timeline.continuation) break;
  timeline = await readTraceTimeline(input, tags, { continuation: timeline.continuation });
}
```

Both reader functions return up to 100 rows per collection. A continuation resumes
the collections that still have rows. Use the same selector and tags on each call.
Supply a snapshot-backed query adapter when the file can change between pages.
The CLI reads every page in one read-only snapshot and streams text or one JSON
document to stdout.

`readTraceMemory` returns memory evidence collections. The CLI's `--memory` view prints them on one clock for the run: RSS/heap samples,
turn payload sizes, tool input/output and image bytes, `budget.*` cuts and guard rows, so
a peak lines up with the tool call that caused it. `--json` returns the raw rows.

Events carry their original row fields. A span's stored kind is `span_kind` so
`kind` can identify the event as a span. Equal timestamps sort by turn, tool call,
span, then error, and by ID within each kind. Unknown IDs give an empty timeline
with a notice. An incident recorded outside a traced run gives its error row and
a notice.

For a single trace in the `sqlite3` shell, replace `TRACE_ID` in this query.
`time_ms` is the stored Unix timestamp in milliseconds.

```sql
WITH events(trace_id, time_ms, kind_order, kind, id, name) AS (
  SELECT trace_id, started_at, 0, 'turn', turn_id, model FROM turns
  UNION ALL
  SELECT trace_id, started_at, 1, 'tool_call', tool_call_id, name FROM tool_calls
  UNION ALL
  SELECT trace_id, started_at, 2, 'span', span_id, name FROM spans
  UNION ALL
  SELECT trace_id, occurred_at, 3, 'error', error_id, operation FROM errors
)
SELECT time_ms, kind, id, name
FROM events WHERE trace_id = 'TRACE_ID'
ORDER BY time_ms IS NULL, time_ms, kind_order, id;
```

## Packaging

The provider distribution builds the plugin and generates the artifact integrity digests.

SQLite validates opaque identifiers and pseudonymizes sensitive values in newly recorded evidence.
Use stored identifiers when querying that evidence. Configure the same redaction secrets on
related writers in a tag scope so their pseudonyms join.

## Local product usage

Set `localProductAnalytics: true` when opening a local trace to receive its
`ProductAnalyticsPort`. Call `capture` with a fixed event label. The store keeps
the label and event time with the trace's normal tags and launch ID. Identity,
traits, and properties are discarded. Recording defaults to off.

The Observability page's Product usage tab reads counts by label for the
selected time range and release. The trace's retention and clear operations
also cover product events. Remote analytics uses its existing consent settings.

## Local AI costs

Set `recordAiCost: true` to store and read known US-dollar costs from model
turns and completed runs. The default leaves these fields out of local writes
and reads. The setting does not change remote export.

Set `retention.strictOldestFirst: true` on the local opener (or `strictOldestFirst: true` in provider settings) to trim eligible records in time order under byte pressure. By default recent incidents and failed jobs have priority. Open work remains protected.

The default local server preset opens the companion failure record with
`openDefaultLocalTrace` and exposes `failureReader` and `failureRecordingSettings`.
In Electron outside development, `openAppTrace` uses the failure record when
performance tracing is off. Use its error reads and dispose it during shutdown.
