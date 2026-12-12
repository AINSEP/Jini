# @jini-ai/provider-plugins/observability-sqlite-trace

Development and test tracing into a **separate** SQLite file: the AI trace sink
(`ai_trace/sqlite_trace`) and the observability port (`observability/sqlite_trace`).
Full capture by default. Captured content and observability text pass through
`@jini-ai/core` redaction for known secret formats and the host's exact secrets.

Never point `path` at the application database. The plugin opens its own file on first
write, runs `PRAGMA user_version` migrations, and closes it once on dispose.

Resolve `@jini-ai/provider-plugins/package.json` with Node's package resolver.
Discover `plugins/observability-sqlite-trace/<package-version>/jini.plugin.json` beneath that root,
then use the existing preview/install/enable/configure flow and provider artifact loader.
Installing the npm package does not activate the plugin.

## Wiring

Build the provider host once, then initialize each selected contract. The host
owns the plugin's lifecycle. Each initialized provider is a **lease**. Pass
`lease.port` to the consumer.

The plugin loader runs the packaged `server/index.mjs` artifact.
`@jini-ai/provider-plugins/observability-sqlite-trace` resolves to the
`jini.plugin.json` manifest. In this example, `load` and `isSelected` come from
your host's discovery and selection flow for the installed, enabled plugin.

```ts
import { createPluginContributionRegistry, createPluginProviderHost } from '@jini-ai/plugins/host';
import { loadPlugin } from '@jini-ai/plugins/host/node';

// Use the same registry for loading and initialization.
const registry = createPluginContributionRegistry({});
const loaded = await loadPlugin({ ...load, providerContributions: { registry, isSelected } });
if (!loaded.loaded) throw new Error(`sqlite_trace load failed: ${loaded.reason}`);

// The host passes the factory's port itself as provider. This minimal check
// can be extended with the methods required by each contract.
const validate = ({ provider }: { provider: unknown }) =>
  typeof provider === 'object' && provider !== null ? undefined : 'expected a port object';
const providerHost = createPluginProviderHost({
  contributions: registry,
  contracts: [{ contract: 'ai_trace', validate }, { contract: 'observability', validate }],
});

try {
  const input = { path: tracePath, app: 'jini', scenario: 'dev', commit };
  const factoryOptions = { open, exactSecrets, onFailure: reportTraceFailure };
  const aiLease = await providerHost.initialize({ contract: 'ai_trace', id: 'sqlite_trace', input }, { factoryOptions });
  const obsLease = await providerHost.initialize({ contract: 'observability', id: 'sqlite_trace', input }, { factoryOptions });
  if (!aiLease || !obsLease) throw new Error('sqlite_trace provider unavailable');

  const sink = aiLease.port;           // AiTraceSink with record(event)
  const sqlitePort = obsLease.port;    // trackOperation, reportError, ...
  // Run the app here. Narrow each unknown port to its contract before use.

  // At shutdown, dispose the leases, then the host.
  await aiLease.dispose({});
  await obsLease.dispose({});
} finally {
  // Also releases any acquired lease if initialization or the app failed.
  await providerHost.dispose({});
}
```

Initialization can return `undefined` if the provider is unavailable or retires
during setup. A lease has three keys, `port`, `isCurrent` and `dispose`. Check
`lease.isCurrent({})` before admitting new work after a selection change.

`open({ path })` returns `{ exec, run, query, transaction, close }` (see `contract.ts`).
The port supports async implementations and `?` positional binding. Each initialized
provider owns and closes its connection. Both connections can use the same trace file.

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
import { combineObservabilityPorts } from '@jini-ai/diagnostics/observability';

const observability = combineObservabilityPorts({ ports: [sqlitePort, sentryPort, otelPort] });
const reporter = createErrorReporter({ ids, clock, logger, catalog, versions, observability });
const tracker = observability.trackOperation({ name: operation });
const { errorId } = reporter.record({ error, step, operation, tracker });
```

## Settings

- `path` (required) — the trace file.
- `app`, `scenario`, `commit` — tag columns on every row (defaults `jini`, `default`, `unknown`).
- `capture` (AI trace only) — `off`, `metadata` or `full` (default `full`).

## Schema

Five tables: `runs`, `turns`, `tool_calls`, `spans`, `errors`, each carrying `app`,
`scenario` and `commit`. AI trace events fill the first three and the run half of `runs`;
observability signals fill `spans`, `errors` and correlation columns.

## Reading a failing run back (5 Whys)

Copy the `ERR-…` ID from the failure and use it to find the first failing event
and the work that led to it. The shipped script opens the trace file read-only
with Node 24's built-in SQLite driver and follows linked resume segments.

```sh
plugin_dir='node_modules/@jini-ai/provider-plugins/plugins/observability-sqlite-trace/<version>'
node "$plugin_dir/trace-run.mjs" trace.sqlite --incident ERR-0123-4567-89AB-CDEF
node "$plugin_dir/trace-run.mjs" trace.sqlite --run run-id
node "$plugin_dir/trace-run.mjs" trace.sqlite --trace trace-id --json
```

Replace `<version>` with the installed package version. In a source checkout,
run `pnpm --filter @jini-ai/provider-plugins build` after building its dependencies.
It bundles `trace-run.ts` as `trace-run.mjs` in the versioned plugin directory and
computes the integrity digests. For a standalone local CLI, bundle the same
entry with esbuild (`bundle: true`, `platform: 'node'`, `target: 'node24'`,
`format: 'esm'`).

Pipe or redirect stdout alone for the timeline. If your Node 24 version emits
an experimental SQLite warning on stderr, `NODE_NO_WARNINGS=1` suppresses Node
warnings. A missing file exits with status 1 and writes
`Trace file not found: <path>` to stderr. Missing, repeated or conflicting
selectors print the usage line.

The default output has one
line per event with its UTC time, kind, name or operation, duration when available,
and error marker. Incident lines include the incident ID and message. Add `--json`
to any lookup to get the raw timeline with `traces`, `run`, and `events`.

`traces` lists trace IDs. `run` is an **array** of run rows, one per recorded
segment, and is empty when no run was recorded. `events` merges the segments
in order. An unknown ID returns three empty arrays and a `notice` string.

The same reader accepts the `query` method of a `SqliteTraceDatabase` adapter.
Pass one of `{ incidentId }`, `{ runId }`, or `{ traceId }`. The second argument can
narrow the lookup by any of `app`, `scenario`, or `commit`. It can disambiguate IDs
reused across tag sets.

```ts
import { readTraceTimeline } from '@jini-ai/provider-plugins/observability-sqlite-trace/reader';

const timeline = await readTraceTimeline({ db, by: { incidentId } }, { app: 'jini', scenario: 'dev', commit });
```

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
