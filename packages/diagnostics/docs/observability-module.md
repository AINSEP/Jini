# One observability module: proposed layout

Status: proposal. Only the types exist, in `@jini-ai/core/contracts/observability-module`. No code has
moved, and no function named in the example below has been written.

The aim is that an app adds observability once, from `@jini-ai/diagnostics`, and picks its own tabs,
time ranges, labels and extra panels.

**The rule.** No module imports another module. Types live in `@jini-ai/core`; everything else is
passed in by the app. So this package may import `@jini-ai/core` and nothing else from `@jini-ai`.

## The four parts

| Entry point | Runs in | Does | The app passes in |
|---|---|---|---|
| `./observability` (exists) | anywhere | recording, error capture, sending one event to several places | where to record |
| `./observability/browser` (new) | browser | page load, view, long-task and paint times; window errors | where to record |
| `./observability/server` (new) | Node | saving, memory and processor samples, freezes, crash capture, export | the store opener, exporters, credential lookup |
| `./observability/routes` (new) | anywhere | HTTP handlers over a reader | a mount function that applies its sign-in check |
| `./observability/react` (new) | browser | the page and its tabs | data, table, card, chart, translate |

The browser entry belongs to the recording part. It is separate so that a server never loads it.
React becomes an optional peer of `./observability/react` only, the way `kysely` already is for
`./tool-audit/repo`. `./observability/node` stays as it is.

## What moves

| Today | Proposed | Old entry point |
|---|---|---|
| `diagnostics/src/observability/*`, `server-logs/*`, `memory-growth.ts`, `stall-watchdog.ts` | stay; the server part uses them | unchanged |
| `server/src/observability/{default,providers}.ts` | `observability/server/` | `@jini-ai/server/observability` re-exports. `server` already imports this package, so the rule is broken there today |
| `http-kit/src/browser-observability*.ts` | `observability/routes/browser-ingest.ts` | `@jini-ai/http-kit/observability`: see below |
| `cms/src/admin-http/routes/system/{timings,observability-status,server-logs,browser-telemetry}` | `observability/routes/` | the four `@jini-ai/cms` entries: see below |
| `ui/src/browser/page-timings.ts` | `observability/browser/` | `@jini-ai/ui/browser`: see below |
| `ui/src/react/observability/*`, `admin/src/screens/observability/*` | `observability/react/` | the `ui` exports and about 20 `@jini-ai/admin/screens/observability/*` entries: see below |
| `provider-plugins/src/observability-sqlite-trace/*` | **stays** | unchanged |
| `provider-plugins` OpenTelemetry, Sentry, Langfuse | **stay** | unchanged |

The local SQLite store stays because it already imports only core. The app passes its opener to the
server part, which is what the rule asks for. Moving it would also move a packaged plugin and its
native driver, and gain nothing.

### Re-exports break the rule

If `http-kit`, `cms`, `ui` or `admin` re-exported from `diagnostics`, each would import another module.
None of them does today outside tests. There are two ways out:

1. **Leave the old files in place, marked deprecated, until every app has switched, then delete them.**
   The rule holds throughout. The cost is two copies of some code for a while, and fixes made twice.
2. **Re-export for a few releases.** One copy, but four new exceptions to the rule.

This note recommends the first. `chat` also imports `diagnostics` today, for secret redaction. That is
a separate exception this work does not fix.

## Existing apps

Adding the types breaks nothing. The design keeps it that way:

- An app that only calls `openAppTrace`, `openDefaultLocalTrace` or `createDefaultLocalObservability`
  changes nothing. Every new store and reader member is optional, and an absent read means "not
  recorded".
- The admin page's present `TracePort` fits `ObservabilityPageData` as it is.
- `formerIds` keeps saved links to old tab ids working.

These later steps **would break or change** something, so each needs its own release note:

- **Saving the new signals needs trace file version 6.** The store is at version 5 and an older
  version refuses a newer file, so an app that is rolled back stops recording until the file is
  removed. Crash details, jobs, freezes, start-up steps, retries, waiting time and processor use have no columns now.
- **Not saving message text.** The store can already write only the error's type, but
  `openDefaultLocalTrace` and `openAppTrace` do not accept that setting, and a `full` capture overrides
  it. Until they do, a requested `errorText: 'type'` would be **silently ignored and messages saved**.
  So a store reports the setting it applies, and the server part must refuse to go on if they differ.
- **Deleting the old entry points**, whichever way above is chosen.
- **The new page uses app-supplied parts**, so an app that styles the admin page's class names will
  see different markup when it switches.
- **Route addresses.** The CMS paths contain a workspace and the CMS permission names. Handlers here
  use short relative paths, and the CMS keeps its present addresses by adding its own prefix.

## Saving a crash

A crash handler has only until it returns. Today's store waits for the event loop before each batch, so
an error reported there is never written. `FatalCrashReporter.reportFatal` is the way around it: it takes
one crash, returns only when the record is saved or has failed, says which, and never throws. A store that
cannot do this leaves `fatal` out, as today's stores do.

The crash can land in the middle of a batch. The store's connection is then inside a transaction, so
starting another there fails, and adding to the open one loses the crash when the process ends and SQLite
rolls it back. Two other ways:

| | Second synchronous connection | Small file, imported at the next launch |
|---|---|---|
| Crash during a batch | **Fails every time.** Our own first connection holds the write lock and cannot let go while the handler runs, so a short busy timeout only delays the failure | Works; no lock is involved |
| Another process is writing | Works if it finishes within the timeout | Works |
| Damaged or full trace | Fails | Works if the disk has room |
| Visible | At once | After the next launch |
| Extra code | Little | Writing, importing and tidying up |

**Pick: the file, on its own.** It works in the one case the other cannot, and trying the connection first
would add a wait and a second path to test. The steps are:

1. Redact, then write to a temporary file beside the trace, readable only by its owner. Flush it to disk and
   rename it, so a half-written file is never imported. The file name comes from a hash of `crashId`.
2. When the store next opens the trace, it imports finished files before its first batch, in one
   transaction, and deletes each file only after that commits.
3. The file carries the crashed launch's id, version and store tags. Import must write those, because
   the store otherwise stamps rows with the launch doing the importing.

**Counted once.** The handler makes one `crashId` and also passes it as `incidentId` if it reports the error
the usual way. The errors table is already unique on that id within the same tags, so these are one row:

- the queued copy was saved after all, and the file is imported too;
- the import committed but the app stopped before deleting the file, so it is imported again;
- two processes import the same file at once.

A queued row that is already there keeps its text, so role, exit code and reason are stored separately under the
same id. The next launch's "ended unexpectedly" notice adds a crash only if that launch has none for the same
process role after the import. A crash goes to an outside service once, on import, never from the handler.

**Left out of the record:** the message (unless `errorText` is `'redacted'`, and then with secrets removed),
the error's other properties, prompts and replies, request addresses and bodies, command-line arguments,
environment variables, user and computer names, and folders outside the app. Locations are paths inside
the app. Today's stored stacks keep full paths, so they cannot be reused as they are.

**What it cannot catch.** A killed process, a native crash or running out of memory may never reach a handler.
Those still show only as a launch that ended unexpectedly. A crash before the store is opened is not saved
either. Writing to a stalled network folder can block, since a file write has no timeout. Clearing recorded data
must also delete waiting files, and their number needs a limit, in case an app crashes at every start.

## One app, wired

The functions here are proposed names. The types are real.

```ts
// Server
const observability = createObservabilityServer(
  { appName, dataDir, openStore: openDefaultLocalTrace },
  {
    // Example values, not recommendations. `errorText` needs the store change described above.
    // Without `prices`, a missing AI cost stays unknown.
    store: { errorText: 'type' },
    exporter: createExporter,
    exportSettings: { enabled: false },
  },
);

// In the app's own crash handler. `fatal` is absent when the store cannot do it.
const result = observability.fatal?.reportFatal({ crash, error });
if (!result?.saved) writeToAppLog('crash not saved');

const host: ObservabilityRouteHost = {
  mount: (route) => server.route({
    ...route,
    path: `/api/observability${route.path}`,
    handler: requireAccess(route.access, route.handler), // the app's own sign-in check
  }),
};
mountObservabilityRoutes({ host, reader: observability.reader });

// Page
<ObservabilityPage
  data={createObservabilityClient({ baseUrl: '/api/observability', fetch })}
  slots={{ translate, Table: AppTable, Card: AppCard, Chart: AppChart }}
  tabs={['overview', 'ai', 'errors', 'jobs']}
  labels={{ ai: 'Assistant' }}
  ranges={[{ id: 'day', label: 'Last day', durationMs: 86_400_000 }]}
  addedPanels={[{ id: 'imports', tab: 'jobs', Panel: ImportsPanel }]}
/>
```

## Where the rule is awkward

- **The app writes more wiring.** Four parts, a store, exporters, a sign-in wrapper and four interface
  parts. A ready-made preset cannot live here, because it would have to import the other modules.
- **The sign-in check cannot be enforced.** Handlers trust the app to check `route.access`. A type can
  ask for it but not prove it, so the mounting code needs a test in each app.
- **The admin page leans on the admin kit** for dialogs, data fetching, translations and CSS. This is the
  largest piece of work: those uses must become the four slots or be written again here.
- **Slots are generic.** Core has no React, so they are typed over `Node` and not over `ReactNode`.
- **The error boundary** in `ui` wraps that package's own fallback, so the app must pass one in.
- **The browser ingest route** uses Express and zod. It has to be rewritten over `ServerRoute`.
- **`bindDefaultObservabilityProviders` also uses the analytics package**, and types from the plugins
  package. Both must be passed in before it can move.
- **Some shapes exist twice.** `provider-plugins` copies a few types of this package because it may not
  import it, and two different types are both called `ProcessMemoryReading`. Moving the shared ones to
  core fixes that, as a separate change.

## Known limits of the types

- Export records have no field for a message, prompt or contact, but a type cannot stop someone putting
  such text into a name. The code that builds them needs tests for that.
- The OpenTelemetry and Sentry adapters in use today receive the whole error. The names-and-numbers rule
  covers only the new `ObservabilityExporter`, until those adapters are given one.
- `AiTraceTotals.costUsd` and the agent-run `costUsd` do not say whether they are estimates. New rows use
  `AiCost`, which always does. The old fields are unchanged.
- Nothing in this repository records the largest item shown on a page yet. `PagePaintSignal` is the place for it.
- The existing AI trace spells an outcome `cancelled`; jobs and agent runs use `canceled`. Both are kept.

## Open questions

For the owner. The types work either way, and none of these has been decided:

1. Estimate a missing AI cost from a price list? Yes means passing `prices`; every estimate says so.
2. Save the text of error messages? This is `errorText: 'redacted'` or `'type'`. Grouping is the same.
3. Send the AI model, tool names, tokens and cost to an outside service? These are four separate switches in
   `AiExportFields`, with no default.

For the build:

4. Keep old copies until apps switch (recommended above), or allow re-exports for a few releases?
5. How long may a job wait or run before it is "stuck"? The type takes one limit for all jobs; real use may
   need one per job type.
6. Should the draft types be published before the first part is built? Once released, changing them can
   break anyone who used them.
