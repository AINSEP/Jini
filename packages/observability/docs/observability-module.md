# One observability module

Status: built. The types are in `@jini-ai/core/contracts/observability-module`, and the local trace store keeps
the records and answers the reads. The server part opens the store, samples the process every 30 seconds, saves
event-loop freezes over 500 ms and, when the app asks, exports. It installs no crash handler, so the app calls
`fatal` from its own, and a computer waking from sleep may be saved as one long freeze. The routes serve the
reader, clear it and accept browser measurements; they check no sign-in themselves. The browser part records page
figures, the page shows the reads, and the assistant has a tool for each. The ready-made exporter is
`createOtlpExporter` in `@jini-ai/provider-plugins`. The older
browser ingress and timing routes are marked deprecated. The setup guide is in the
[package README](../README.md#set-up-observability).

The aim is that an app adds observability once, from `@jini-ai/observability`, and picks its own tabs,
time ranges, labels and extra panels.

**The rule.** No module imports another module. Types live in `@jini-ai/core`; everything else is
passed in by the app. So this package may import `@jini-ai/core` and nothing else from `@jini-ai`.

## The four parts

| Entry point | Runs in | Does | The app passes in |
|---|---|---|---|
| `.` (exists) | anywhere | recording, error capture, sending one event to several places | where to record |
| `./browser` | browser | page load, view, long-task and paint times; window errors | where to record |
| `./server` | Node | saving, memory and processor samples, freezes, crash capture, export | the store opener, exporters, credential lookup |
| `./routes` | anywhere | HTTP handlers over a reader | a mount function that applies its sign-in check |
| `./react` | browser | the page and its tabs | data, table, card, chart, translate |

The browser entry belongs to the recording part. It is separate so that a server never loads it.
React becomes an optional peer of `./react` only, the way `kysely` already is for
`./tool-audit/repo`. `./node` stays as it is.

## The page

`ObservabilityPage` from `./react`, styled by `./react/styles.css` and themed by
the `--jini-*` variables. Only `data` is needed; `createObservabilityClient` builds it over the routes, and
`slots` replaces any of the plain translation, table, card and chart parts.

| Tab id | Second row | Reads |
|---|---|---|
| `overview` | | counts, slowest operations and latest errors from the reads of the other tabs; shown when at least two of those areas have a read, or when the host reads lost records |
| `pages` | `speed`, `views` | `readPagePaintTotals`, `readPagePaints` |
| `server`, `database`, `outside` | | `readTimings` |
| `ai` | `models`, `tools`, `tokens` | `readAiTotals`, `readTimings` (tools) |
| `jobs` | | `readJobTotals`, `readJobs` |
| `errors` | `browser`, `server`, `crashes` | `readErrorGroups`, `readErrorOccurrences` (opens a group to its errors and stacks), `readCrashes` |
| `resources` | `memory`, `growth`, `freezes` | `readResourceSeries`, `readProcessMemory`, `readFreezes` |
| `startup` | | `readStartupSteps` |
| `export` | | `readExportStatus`; the settings form when the host passes `exportSettings` |

- A tab, or one part of it, is left out when its read is absent. A failed read shows the server's text, code
  and error id, with Retry, which asks every block on the page again.
- The `overview` tab shows lost records when there are any. "Records not saved" counts since the app started.
  "Records not saved, all runs" is the count written in the store since it was last cleared, so a restart does
  not read as none; the store keeps no start date for it, and the two can overlap. "Records not sent" is what
  the exporters dropped.
- A table too wide for its place moves its least important columns into the opened row, one at a time. A
  host's own table gets the same order as `dropOrder` on its columns.
- One measure has one unit. Times are in seconds once the largest reaches 10 s.
- Without a `Chart` from the host, a line chart is drawn as SVG, with its figures in a closed list, and
  other chart kinds are tables.
- A tab with a second row is addressed as `tab/sub`, such as `errors/crashes`. Keep it in the address with
  `activeTab` and `onTabChange`, or start on one with `defaultTab`.
- `tabs` picks and orders the tabs, `labels` renames them, `addedTabs` and `addedPanels` add the app's own,
  and `hiddenPanels` leaves single parts out. `ranges`, `defaultRange` and `locale` set the time choices and
  the number and time format.
- With `readLaunches`, a version filter appears when more than one app version ran in the time range.
- Page views include the one-minute machine load average from the most recent sample in the same
  launch, up to 60 seconds before the view was recorded. The value is blank when no such sample
  exists or the sampling host is on Windows.
- Memory and processor use on the `resources` tab are averages and peaks of the readings. A row there covers
  every process of one role, so it is not the role's total.
- Memory growth on the same tab has one row per process. Growth is the lowest reading in the last third of
  the time less the lowest in the first third, so an ordinary rise and fall does not count. A process also
  grows while it starts, so a row over a few minutes says little.
- Typical is the median; Slow and Slowest 1% are the 95th and 99th percentile. With fewer than 20 samples
  the page says there are too few to tell.
- A button clears what was recorded. It is there only with `clearTrace` and the `confirm` part.
- A row in a timing table opens the single calls behind it (`readExamples`). A stored call, an error and an AI
  run show their trace's steps (`readTraceSpans`). The AI tab lists single runs (`readAiRuns`).
- The AI tab shows missing tools with `readToolGaps`, and the Server tab shows logs with `readServerLogs`.
  Hosts supplying tool gaps project the stored audit entries to `ObservabilityToolGap` and omit the chat identifier.
  The module's own routes serve neither: the host passes both reads itself.
- Filters: agent and model on the AI runs and totals, a name search on timing tables, the process on crashes,
  memory, freezes and start-up, the state on jobs, and the level and text on server logs. A list of choices
  appears only when the rows hold more than one.

## What moves

| Before | Now | Old entry point |
|---|---|---|
| `diagnostics/src/*` | `observability/src/` (moved) | every `@jini-ai/diagnostics` entry that was released, deprecated, forwarding here |
| `server/src/observability/{default,providers}.ts` | `observability/src/server/` (written; the provider binding is not in it) | stays. `server` already imports this package, so the rule is broken there today |
| `http-kit/src/browser-observability*.ts` | `observability/src/routes/browser-ingest.ts` (written) | `@jini-ai/http-kit`, deprecated |
| `cms/src/admin-http/routes/system/{timings,observability-status,server-logs,browser-telemetry}` | `observability/src/routes/` (timings written) | the four `@jini-ai/cms` entries: timings deprecated; the other three have no replacement yet |
| `ui/src/browser/page-timings.ts` | `observability/src/page-recording/`, entry `./browser` | `@jini-ai/ui/browser`: see below |
| `ui/src/react/observability/*`, `admin/src/screens/observability/*` | `observability/src/react/` | the `ui` exports and about 20 `@jini-ai/admin/screens/observability/*` entries: see below |
| `provider-plugins/src/observability-sqlite-trace/*` | **stays** | unchanged |
| `provider-plugins` OpenTelemetry, Sentry, Langfuse | **stay** | unchanged |

The local SQLite store stays because it already imports only core. The app passes its opener to the
server part, which is what the rule asks for. Moving it would also move a packaged plugin and its
native driver, and gain nothing.

### No re-exports

If `http-kit`, `cms`, `ui` or `admin` re-exported from `observability`, each would import another module,
and none of them does today outside tests. So the old files stay in place, unchanged, marked `@deprecated`
once their replacement exists, and are deleted after every app has switched. The cost is two copies of some
code for a while, and fixes made twice. `chat` also imports this package today, for secret redaction. That is
a separate exception this work does not fix.

## Existing apps

Adding the types breaks nothing. The design keeps it that way:

- An app that only calls `openAppTrace`, `openDefaultLocalTrace` or `createDefaultLocalObservability`
  changes nothing. Every new store and reader member is optional, and an absent read means "not
  recorded".
- The admin page's present `TracePort` fits `ObservabilityPageData` as it is.
- `formerIds` keeps saved links to old tab ids working.

These later steps **would break or change** something, so each needs its own release note:

- **Saving message text.** `openDefaultLocalTrace` and `openAppTrace` take `errorText`; absent, the masked
  message and stack are kept, whatever `capture` says, and `'type'` keeps no message. A `metadata` app that
  kept none before must now ask for `'type'`. An older store ignores the
  option and **saves messages anyway**, so a store reports the setting it applies, and the server part must
  refuse to go on if they differ.
- **What the new server part keeps.** It always passes `capture: 'metadata'`, so prompts and results are
  not saved unless the app asks for `'full'`. The store's own default is `'full'`, and the existing entry
  points keep the defaults they have. An app that switches and wants full text must say so.
- **Deleting the old entry points**, once every app has switched.
- **The new page uses app-supplied parts**, so an app that styles the admin page's class names will
  see different markup when it switches.
- **Route addresses.** The CMS paths contain a workspace and the CMS permission names. Handlers here
  use short relative paths, and the CMS keeps its present addresses by adding its own prefix.

## The trace file stays at version 5

An older version of the store refuses a file above version 5, so raising the number would stop recording
after a rollback. New data goes into new tables made with `CREATE TABLE IF NOT EXISTS`, the way `launches`
was added: run timing and retries, jobs, freezes, start-up steps, page figures, crash details, and the facts an
error group needs (origin, type, file, function, group id).

- **No existing column changes.** Processor use needs one new nullable column on `resource_samples`, added
  as `launch_id` was, or a small table beside it.
- Each new table carries its own launch id. Today's triggers fill it in for the old tables only.
- Clearing and age limits must cover the new tables. An older version does not know them, so after a rollback
  their rows stay until the newer version runs again.
- **The app's version** is stored with the launch. Both `openAppTrace` and `openDefaultLocalTrace` take
  `appVersion`; `openDefaultLocalTrace` records a launch only when it is given.

## Grouping errors

An error's type is the reporter's label, else the error's own name, else its class. A label and a name are
each used only when they look like a name from code. `Error` says nothing, and a label that only repeats the
built-in class gives way to a subclass's own name.

A group id is a hash of the error's type, file and function. It leaves out the line, which moves with every
edit, so a group survives a new version. Renaming the function or moving the file starts a new group, and two
faults of one type in one function share one.

The saved copy and the exported copy have one id: both use core's `errorGroup` rule, with the same home
folder, app folder, secrets and `minifiedOrigins`. A failed AI run is exported as an error only when an
incident was reported for it; otherwise it is a span, with no group id.

Minified code needs its source map to do this, and packaged desktop builds here strip maps by default. With no
map, the app lists that origin in `minifiedOrigins`, and its errors are grouped by type, code and operation
label. That is coarser but stable, and the row says so in `groupedBy`. If the app does not list it, nothing is
lost, but every release starts new groups.

## Saving a crash

A crash handler has only until it returns. Today's store waits for the event loop before each batch, so
an error reported there is never written. `FatalCrashReporter.reportFatal` is the way around it: it takes
one crash, returns only when the record is saved or has failed, says which, and never throws. A store that
cannot do this leaves `fatal` out. The SQLite trace store has it, except for a trace held only in memory.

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

1. Redact, then write to a temporary file in `<trace file>.crashes`, readable only by its owner. Flush it to
   disk and rename it, so a half-written file is never imported. The file name comes from a hash of the store
   tags and `crashId`.
2. When the store next opens the trace (on its first write or clear, or at once when it records launches), it
   imports finished files before its first batch, in one transaction, and deletes each file only after that
   commits. A damaged file is removed; one from a newer version of the package is left.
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

**Left out of the record:** the message (only when `errorText` is `'type'`; otherwise it is kept with secrets removed),
the error's other properties, prompts and replies, request addresses and bodies, command-line arguments,
environment variables, user and computer names, and folders outside the app. Locations are paths inside
the app. Today's stored stacks keep full paths, so they cannot be reused as they are: the crash record
rebuilds each frame, keeping a path under the host's `appRoot` or from `node_modules/`, and otherwise the file
name alone. Without `appRoot`, the application's own files keep only their names.

**What it cannot catch.** A killed process, a native crash or running out of memory may never reach a handler.
Those still show only as a launch that ended unexpectedly. A crash before the store is opened is not saved
either. Writing to a stalled network folder can block, since a file write has no timeout. Clearing recorded data
also deletes waiting files, before the rows, and an import reads them under the write lock, so a cleared
crash does not come back. A file with a later whole-number version is left for the newer package; any other
unknown version counts as damaged and is removed, as is anything that is not a plain file. At most 20 wait at
a time, and a further crash is refused (`saved: false`), so an app that crashes at every start keeps its
first ones. Imported crashes are in the `crashes` table, added when the first one arrives, and are removed by
age with the other rows.

**The "ended unexpectedly" notice** is written when the store next opens and records a launch. An earlier launch
of the same app and scenario with no recorded stop and no running process gets a crash with reason
`ended_unexpectedly`, unless it already saved one for its own process role. It is offered to export like any
imported crash. Launches recorded by earlier versions are not reported. An app that exits without closing the
store, including one restarted by killing it, gets one. Where the process cannot be checked, the notice waits
until the computer restarts.

So call `observability.close()` on every normal way out: quit, a handled signal, a restart and a failed
start. Without it each quit is recorded as a crash. A forced quit, or a development server that is
killed, is recorded as one too.

## One app, wired

Names such as `requireAccess` and `AppTable` are the app's own. `createOtlpExporter` comes from
`@jini-ai/provider-plugins/observability-opentelemetry/exporter`; do not run it together with the
OpenTelemetry adapter for the same service, or everything arrives twice.

```ts
// Server
const observability = createObservabilityServer(
  { appName, dataDir, openStore: openDefaultLocalTrace },
  {
    // `capture` is left out, so it is 'metadata': no prompts or results are saved. Errors keep their
    // masked message and stack.
    store: { appVersion },
    exporter: createOtlpExporter,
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
mountObservabilityRoutes({ host, authorize: authorizeObservability, reader: observability.reader });

// On every normal way out. A process that exits without this is recorded as a crash.
await observability.close();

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

### A host on `node:sqlite`

`openDefaultLocalTrace` uses `better-sqlite3` unless the host gives its own `open` and `openReader`,
and
`@jini-ai/provider-plugins/observability-sqlite-trace/load` has both, on `node:sqlite`:

```ts
const openStore = (required, options) => openDefaultLocalTrace(required, {
  ...options,
  open: openSqliteTraceDatabase,
  openReader: openSqliteTraceReadConnection,
});
```

Both come from one SQLite library, because a second one on the same file in one process can corrupt it.

## What the assistant can read

One read-only tool per reader method, plus export status, so the assistant can see what the page shows. Each
one uses the same reader and the same access check as the page, and is left out when the read is absent.

- **Timings, logs and tool gaps:** `readTimings` is `observability_read_timings`, `readSlowest` is
  `observability_read_slowest`, `readServerLogs` is `system_read_server_logs`, `readToolGaps` is `tool_gaps_list`.
- **The rest** are each named `observability_read_` and then: `examples`, `trace_spans`, `launches`, `ai_runs`,
  `ai_totals`, `error_groups`, `error_occurrences`, `error`, `crashes`, `resource_samples`, `resource_series`, `process_memory`,
  `freezes`, `jobs`, `job_totals`,
  `startup_steps`, `page_paints`, `page_paint_totals`, `export_status`.
- **One error by its id:** `readError` answers `found`, `expired` (the age or size limit removed it) or
  `unknown`. It never claims an id was not saved. The answer carries the steps of the error's trace, and the
  tool adds related server log lines when `serverLogs` is given.
- **Log lines by id:** server logs narrow by `errorId`, `runId` and `traceId`. A line carries them when the
  host's `correlate` option of the console tee returns them.

## What counts as error text

A failed call's output is not its error message. Text is kept as an error message only when its source
says that it is one; with no such mark, nothing is kept. Every failed call still keeps its error class,
failure stage, sizes, name and times, and its output is saved only under full capture.

- **Tools.** `tool_result.errorMessage` is the only source. It is set for a thrown error, for
  `ToolExecutionResult.error` when the status is not `completed`, and from a CLI's own structured error
  field (Codex `item.error` on an MCP call, Gemini `error.message` for its file, search, shell, permission
  and unregistered-tool error types only; any other Gemini type is kept as its type name, without the
  message). A shell command's output, a result's text blocks and structured content, a result flagged
  `isError` and a failed batch are output.
- **Model and run errors.** A provider's own message field (`error.message`; Ollama's `error` string) is
  kept, masked and at most 512 characters. A raw response body, assistant text that was already sent as
  the reply and a stream delta are marked `messageIsOutput` where they are created, and are saved only
  under full capture. Stderr is never used as a run's message.

A provider's message is written by the provider and can still quote part of a prompt.

## Failed runs in the error list

Every AI run that ends `failed` is a row of the error list at every capture level. Cancelled and
interrupted runs are not.

- **What the row keeps.** The failure's code, HTTP status, exit code, signal and run id, and its error
  message under the rules above. With `errorText: 'type'` it keeps the type and code only. The stderr
  tail needs full capture.
- **One failure, one row.** When the error that ended the run was reported under an incident id, the run
  writes a placeholder under that id and the reported error replaces it, whichever arrives first. The row
  keeps the run's trace id, which opens the run's steps. A different trace id on the reported error is
  kept in the `incident.trace_id` attribute. An error the run recovered from keeps its own row.
- **Without an id** the row is `run.failure:<trace id>`, updated if the run is delivered again.
- **Known limit: a run that fails before its process starts** keeps only a general cause, and can show as two
  rows. A fix is planned for the next release.
- **Known limit: a host's own report.** A host that calls `reportError` for a run failure without putting that
  error ID on the run's error event gets two rows.

## Errors from a page

A page sends an error's name, code, message, stack, causes and grouped errors, masked in the page. The server
checks each one again, holds them to 5 levels and 8 causes, and rebuilds the error, so a report keeps its real
type and code. A code or name that does not look like a label is left out, and a chain past those limits is cut:
the saved report then has the attribute `error.causes_cut`. Neither refuses the rest of the batch. An error from
another window, such as a frame's, is read the same way.

A report that already carries an error ID, such as one the page showed, keeps it. `ERR-0000-0000-0000-0000`
and text that is not an error ID are not used, and the report gets a new one. A page can send any ID, so its
report never replaces a saved one: when an error is already saved under that ID, the page's copy is not saved.
A row saved from a page under such an ID gives way to a later report that may replace a row, such as the
server's own.

## What export sends

An error goes with its type, code, message and stack. Message and stack pass through `redactErrorText`,
the function the store saves them with, which hides keys, email addresses, phone numbers and home folder
paths. An error's name inside a stack or a cause follows the rule for the type: it is written only when it
looks like a name from code, and `Error` otherwise. A stack that does not open with such a name and the
error's current message keeps only its last run of frames, under `Error`. Everything else is names and numbers. That is true of everything that sends, not only of
`ObservabilityExporter`:

1. **The module's exporter** is handed records built from closed field lists, never the error itself. An
   error's message and stack are `null` when the app saves no error text.
2. **The Sentry and OpenTelemetry adapters** are handed the whole error and mask it before anything leaves.
   They cannot see the store's `errorText` setting, so they always send the masked text.
3. **OpenTelemetry** sends no cost, and sends model, tool names and token counts only as its `aiFields`
   option allows.
4. **Attributes** are a fixed list, and a value that does not look like a name from code is left out. The
   computer's name is not sent.
5. **Native crash uploads** contain process memory, so the rule cannot hold for them. They are off unless
   the Sentry adapter is given `nativeCrashUpload: true`.
6. **The Langfuse adapter** sends cost, and prompts and replies when capture is full. It is a separate choice that says so.
7. Tests put a secret, a prompt, an email, a phone number and a home path into the inputs, and find none
   of them in what is sent.

Secrets for these services are passed in through `resolveCredential`. Settings hold only their names, and an
address with a user name, password, query string or fragment is refused.

## What a support bundle holds

Log files, crash reports, the manifest and the machine info pass through core's masking function first, so a
bundle hides what the logs hide, email addresses, phone numbers and IP addresses included, whichever program
wrote the file. The support bundle's own rules for user folders and sensitive keys run after it. The exported
`redactText`, `redactJsonText` and `redactJsonValue` apply only their own rules.

## Where the rule is awkward

- **The app writes more wiring.** Four parts, a store, exporters, a sign-in wrapper and four interface
  parts. A ready-made preset cannot live here, because it would have to import the other modules.
- **The sign-in check cannot be enforced.** Handlers trust the app to check `route.access`. A type can
  ask for it but not prove it, so the mounting code needs a test in each app.
- **Slots are generic.** Core has no React, so they are typed over `Node` and not over `ReactNode`.
- **The error boundary** in `ui` wraps that package's own fallback, so the app must pass one in.
- **`bindDefaultObservabilityProviders` also uses the analytics package**, and types from the plugins
  package. Both must be passed in before it can move.
- **Some shapes exist twice.** `provider-plugins` copies a few types of this package because it may not
  import it, and two different types are both called `ProcessMemoryReading`. Moving the shared ones to
  core fixes that, as a separate change.

## Known limits of the types

- Export records have no field for a prompt or contact, but a type cannot stop someone putting such text
  into a name. The code that builds them needs tests for that.
- Masking catches keys, email addresses, phone numbers and home folder paths. A library that quotes user
  input inside its own error message would still have that input sent.
- Token metrics are available by default. A host can set `store.recordAiCost: true` to keep known model
  costs in its local SQLite trace and show them with AI run metrics. The browser route discards cost.
  Langfuse still handles costs under its own configuration.
- The largest item shown, the interaction delay and the layout shift of a page are recorded only where the
  browser reports them.
- Approval waiting time is not measured yet either. The approval code knows which runs are waiting, but keeps no
  times. Until it does, `approvalWaitMs` is absent and a run that waited for a person looks slow.
- The existing AI trace spells an outcome `cancelled`; jobs and agent runs use `canceled`. Both are kept.

## Decisions

1. No cost anywhere for now: nothing estimates it, stores it for the module, shows it or sends it. Tokens only.
   The Langfuse adapter is the exception: it sends cost to the service the app chose.
2. The error's message and code are saved on this computer. One function hides private details before
   saving. Exports carry the message and stack too, masked by the same function, so an error can be read
   where it is sent. An app that saves no error text exports none.
3. Exports carry the AI model, tool names and tokens, as far as the host's `AiExportFields` allows.
4. Old entry points stay where they are, unchanged, and are marked `@deprecated` once their replacement
   exists. Nothing is re-exported, except that `@jini-ai/diagnostics` forwards to this
   package.

## Open questions

5. Answered: the store has one default limit (15 minutes) and the host may give its own, plus one per job
   name (`jobStuckLimits`). A read may pass `stuckAfterMs`, which a job name's own limit still overrides.
6. No longer open: the parts that use the types are built.

### Authorization in earlier builds

Earlier builds relied entirely on the host mount wrapper. Keep that wrapper when running an
earlier build during a rollback. The current mounter requires the host authorization callback.

```ts
/** Implemented by the host.
 *
 * @agent-note The module's handlers do no sign-in check of their own. An implementation must run the
 * host's check for `route.access` before `route.handler`, and refuse an access value it does not
 * know. Mounting a handler without one publishes the app's recorded data. */

/** @file HTTP handlers over a reader, for any server.
 *
 * @agent-note The handlers check no sign-in. `host.mount` must run the app's check for
 * `route.access` before `route.handler`; see `ObservabilityRouteHost`. */
```

Earlier builds used different retention defaults. The previous app opener documented the reason:
```ts
/** A host's own trace file keeps more history than `openDefaultLocalTrace`, so builds can be compared. */
```

The two openers now share the same defaults.
