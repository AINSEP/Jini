## 0.7.71

- Record failures as they happened.

  - A request can say that it failed after a good status, or that an error status was expected, and can give its own outcome label.
  - A provider attempt that the run got past is saved as recovered.
  - A reported program failure keeps its exit code, signal and redacted stderr, and the SQLite trace saves them.
  - Cancelled work is no longer also reported as an error.
  - A resumed run records its new attempt as a trace linked to the first, and run events name the request that started the run.
  - The browser port announces lost events again when the batch that announced them was not accepted.
  - The SQLite log store counts and reports a record it cannot store instead of throwing, and keeps the first error when a rollback also fails.

## 0.7.70

- Record the native completion event and masked, shortened error text for each failed child thread in the existing tool trace. Trace destinations keep their configured error text policy.

- Show a single job state when a new release finishes an attempt in the same millisecond as the previous report.

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Merge history from another read-only SQLite trace file through the active provider. Existing rows win on duplicate keys.

- Keep a failed job and its reason in historical totals when a successful retry falls after the selected period.

- Show completed job attempts by name and result in background job timings.

- Share a run's trace read across panels and include failed tools outside a truncated SQLite timeline.

- Local SQLite traces now keep metadata by default, including in development. To keep masked prompt, response and tool text, pass `capture: 'full'` to openAppTrace, openDefaultLocalTrace or the direct store, or set capture to full in the SQLite provider settings for each sink. Existing rows are unchanged. Error text still defaults to redacted independently.

- Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page. Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads. Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.

- Keep loopback calls identifiable and show bounded network failure reasons in timings.

- Allow hosts to mark a request as failed while preserving its HTTP response code through browser and server tracking.

- Preserve newly masked evidence during background cleanup of large traces.

- Opening an AI run now lists its failed tool calls with the tool name, the recorded input and the error message, and a table row no longer offers to open when there would be nothing to show. A trace read gives a failed call's input as it was recorded and masked; custom tables can show the same detail through the optional `rowDetail` property.

- Describe untyped crashes in plain language when reading SQLite traces and retain the original reason and error code.

- Mark empty go-live passes idle so local traces retain only slow or failed idle passes.

- Retry queued trace writes when SQLite is busy or out of space without waiting on the application thread.

- Honor the optional recordAiCost setting when opening a packaged SQLite trace.

- Allow separate trace table ages and byte budgets with a fixed pruning order under overall storage pressure.

- Report fallback decisions through the error port and expose recorder connections, loss categories and the most recent successful write in readLosses. A burst of identical queued errors can share an occurrence count to leave room for distinct failures. For an isolated test server, verifyObservability from @jini-ai/core/errors/testing checks the saved evidence and recorder isolation.

- Separate trace admission and batch accounting from connection lifetime and share the retention policy between pruning paths.

## 0.7.65

- Record anonymous page-view counts locally in the standard observability server. Use a shared per-user trace location when a host omits its data directory. Report when retained page timings cannot supply a view count, and populate the version selector from retained versions.

- Deliver browser crashes and failed work ahead of routine events, preserve recent errors and failed jobs under trace size pressure, and let hosts set SQLite trace durability.

## 0.7.64

- Keep the browser origin and current route pattern on recorded window errors. Recognize retained window errors whose recorder only saved the operation. Join tool failure reports to their AI trace receipts, retain the tool name, and omit recorder-generated stacks. List different recorded error messages in distinct groups.

- Show recorded AI model turns and named tool steps in trace details. Compare total prompt input across agent runtimes using a cache-inclusive count. Expose recorded application versions for release comparison through the observability reader and HTTP API. Read stored machine load beside page views, persist run sampler processor readings, and sample the host’s live agent inventory when supplied.

## 0.7.62

- `openAppFailureRecord` now keeps failure records for 30 days (was 60), still up to 250 MiB.

## 0.7.58

- Keep first-token timing with content capture off, record startup stages through the configured trace port, and surface standalone tool failures on their run's trace. The AI run result also indicates when a successful reply had tool failures.

- The ECharts chart provider draws three more kinds: `funnel`, `heatmap` and `combo` (bars with lines on a second axis, named through `axes.y2`). `chart.spec` refuses data these kinds cannot draw with a specific reason, and other providers leave them to the data table.

- Retain masked native failure diagnostics, observed child-thread outcomes, and the reason a watchdog or host shutdown ended a run.

- A tool call now reaches the local AI trace when it is asked for, with no end time, so a call waiting on a person is visible while the run is still live. Sinks opt in with the new `toolStarted` method.

- SQLite trace hosts can opt in to recording redacted outbound exception messages with `recordOutboundFailureText`. Type-only trace stores continue to omit the message.

- Keep explicit provider token totals in saved replies and model traces. An ambiguous zero from a runtime that uses it for missing prices remains unknown.

- Refresh the bundled telemetry SDK and its build-time file-matching dependency.

- A traced run now shows the input of its first turn, and the trace command waits for a running app to release the file instead of failing at once.

- The trace command line tool now says why a trace file could not be read (SQLite's result code and its fixed description, such as a busy or damaged file) instead of only the error class.

- Refresh `es-toolkit` to 1.53.1 in the bundled chart provider. Hosts using the optional diagram integration should refresh their lockfile to pick up `es-toolkit` 1.53.1 or later in the 1.x line through Mermaid.

## 0.7.54

- The memory warning also watches the JavaScript heap. A heap that grows by `memoryGrowthMb` within an hour is now warned of (`memoryValue: 'heap_added'`), even when the process's resident memory stays under its own thresholds. There is still one memory warning at a time. `createMemoryGrowthDetector` judges the heap only with the new `judgeHeap` option; without it the results are unchanged. `tick` takes an optional `heapUsedBytes`, which the server part now passes.

- Mask additional prefixed credentials in OpenTelemetry exception text and let providers omit exception messages and stacks.

- Show which process is growing in memory: a new optional `readProcessMemory` read, with a route, the `observability_read_process_memory` tool and a "Memory growth" list on the Resources tab. It has one row per process and compares its lowest early and late readings for total memory, the JavaScript heap, external memory, buffers and SQLite. The resource series also gives the lowest reading of each stretch.

- Preserve safe trace fields across SQLite stores in the same process while applying exact-secret masking from committed reports. Rules are sealed with a process-local key, and unreadable rules still withhold text.

## 0.7.53

- Warnings about storage that keeps growing. Give `createObservabilityServer` a `warnings.storage` probe and each storage it names is warned about when it adds 5 MB or more in each of 3 hours in a row, or 100 MB within one. Both limits are warning settings, `storageHourlyMb` and `storageJumpMb`, which a host that builds a whole `RunawaySettings` value now has to fill in. `createSqliteStorageProbe` is a ready probe for SQLite databases.

- Warnings about work that does not stop are now saved. There is a new signal kind, `runaway_warning`, an optional store read, `readWarnings`, a `/warnings` route and a read tool, `observability_read_warnings`. The SQLite trace keeps them in a new table, `runaway_warnings`, which is made with its first row and cleared and aged like the other signal tables. A store without these keeps working as before. Warnings are not exported. Warnings in `createObservabilityServer` are now on by default when the store can save and read them, and the `sink` option is optional. Pass `warnings: false` to turn them off. The observability page lists them under Resources, and its first tab shows a warning card while one is still going on. The warning limits can be changed while the app runs. Pass `warningSettings` to the page for a form under Resources, and to the observability tools for `observability_read_warning_settings` and `observability_change_warning_settings`. A new `enabled` setting, on by default, turns the warnings off while the app runs.

- The SQLite trace no longer writes a row for every one of a flood of identical quick successes. It saves the first 10 a minute, then one span that carries their count, total and longest time. A saved trace stays complete: what runs inside a request is saved or folded with it, and repeats inside one request are only counted under that request. Failed and slow work, AI runs, tool calls, budget cuts and errors are always saved, with the whole trace they happen in. Timing reports keep the same counts and totals. A span with a `repeat.count` attribute stands for that many calls, so count it that way when querying the file directly.

## 0.7.52

- Publish `dist/telemetry-reporter`, which the shipped OpenTelemetry contract types import. A host's type check no longer fails on the missing module or silently reads the type as `any`.

## 0.7.51

- Screen operation attributes before browser delivery, server admission and SQLite storage. Keep labels and measurements, alias conversation identifiers and discard private fields without dropping the record.

- A model turn now records `firstEventMs`, the time to its first thinking, text or tool event, so a turn that thinks or calls a tool first no longer looks silent until it writes. AI runs show it as "First activity" beside "First text" (formerly "First reply"). `ttftMs` is unchanged.

- Limit failure evidence to selected groups and return only their highest-ranked reasons and latest failure. Use a scoped SQLite index to find linked evidence.

- Bound timing and failure-evidence candidate scans, alongside job summaries and inferred AI step counts. Report when figures use sampled data. Legacy read-only files can fall back to a bounded scan of recently inserted rows.

- Bound the exporter's per-run failure history and release completed SQLite read and checkpoint results.

- Bound trace retention work per pass, reclaim space from expired signals, crashes and launches, and clear history in batches.

- The error-saving self-test answers `not_checked`, not pass or fail, for a check it had nothing to read for. The page's own successful, fast reads are left out of Requests. A refused export save that carries no code of its own is shown as `observability_export_save_failed`. A crash that cannot be saved on a read-only disk reports the disk's code instead of `ENOENT`. A refused clear that carries no code of its own is shown as `observability_clear_failed`.

- Calculate timing and AI failure reasons from the same operations as the counts. Label rows when the read uses a sample of the newest operations.

- Include SQLite trace records rejected for invalid identifiers in the lost-write count.

- Drop and diagnose invalid protected attributes while retaining the rest of the telemetry record.

- Add `redactErrorText` to `@jini-ai/core/redaction`: one masking step for error text saved on this computer. It hides secrets, email addresses, phone numbers and the user folder in paths. A 10 or 13 digit epoch time starting with 1 is no longer masked as a phone or card number by any redaction function. User folders under `/System/Volumes/Data`, `/Volumes/<disk>`, `/var/home` and `/export/home` are hidden without `homeDir`, and a one-segment `homeDir` such as `/root` no longer matches in the middle of a path. The SQLite trace store now applies it to stored error messages and stacks, and takes an optional `homeDir`.

- Keep captured AI content out of the observability page and assistant tools even when a host enables full trace capture. Failure reasons continue to carry masked diagnostic text and codes.

- The Langfuse sink now sends a failed turn's or run's captured error text, masked, instead of only the short label. Where capture kept no text, the label is sent as before.

- Apply the same redaction to fallback error labels as to captured error text in Langfuse.

- Keep conversation correlation local with stable aliases and preserve session lookup for existing data.

- Include the former session pseudonym when a session lookup receives the original secret settings.

- Apply report redaction to linked retry codes, error grouping facts, and agent names in later AI runs.

- Apply an incident's configured secrets to evidence already saved for its trace and to later evidence for recently reported traces. The masking rules stay in memory.

- The Sentry and OpenTelemetry adapters now send less. This changes what current users receive:

  - Sentry: an error arrives as its type, its code, its message and source file positions, with keys, emails, phone numbers and home folders masked in the message.
  - Sentry: native crash upload (`crashUpload`) is now off by default, because a minidump holds process memory. A host that uses it must pass `nativeCrashUpload: true`.
  - Sentry: the computer's name is no longer sent.
  - OpenTelemetry: an exception event now carries the masked message and stack, and the code. No cost metric is sent, and token metrics only with `aiFields.tokens`.
  - Both: only a fixed list of attribute names is sent, on errors, spans and metric labels. A host's own attribute names are dropped.
  - Both: a value that does not look like a name from code is left out; an operation then shows as `operation` and an error type as `Error`.
  - Both, and the built-in export: one rule in `@jini-ai/core/redaction` decides what counts as a name (`exportSafeName` and its model, route, host and request forms). A file path, a phone number or a tool name with a slash is left out.
  - Both: provider, model and tool names are sent only when the host passes them in the new `aiFields` factory option. Token counts likewise.
  - OpenTelemetry: no cost and no conversation id.

  Langfuse is unchanged and is a separate choice: with full capture it sends prompts and replies.

- A failed model turn, tool call or agent run now carries its masked error message into the saved trace and into what is exported, at every capture level, while error text is saved. New optional fields: `AiTraceSink.keepsErrorText`, `AiTraceToolCall.errorText` and `ExportedSpan.errorMessage`. Prompts, replies and successful tool results are not affected.

- An error a page reports keeps its name, code, causes and grouped errors, and the error ID the page showed. A page's report never replaces an error already saved under its ID. `ErrorReport` has a new optional `keepExisting` in its context. A row a page wrote under its own ID gives way to a later server report. A malformed name or code, or a chain past the limits, drops that label or cuts the chain instead of refusing the whole batch.

- Saved crashes: a cleared crash no longer comes back, a bad trace id no longer loses the crash, links and files of no known version are removed, one failed removal no longer stops the rest, temporary files are unique, and long stack lines are skipped.

- The SQLite trace store takes `onCrashImported`, called once for each crash of an earlier launch as it is imported, with its masked message and stack where the app saves error text.

- Use measured sample counts for AI percentiles and processor averages, and display card figures in the same units as tables.

- A thrown error's `cause` chain and `AggregateError` members now go with it, masked: in the stack that is saved and sent, in an exported span's `errorMessage`, and as a `causes` context in Sentry. New in `@jini-ai/core/redaction`: `errorChain`, `thrownCauses`, `thrownMessages`, `thrownStack`.

- Look up one error by its id. The answer says whether it was found, removed by the age or size limit, or unknown, and carries the steps of its trace and the evidence saved with it. The page has a "Find by id" tab under Errors, and the assistant has `observability_read_error`, which adds related server log lines when `serverLogs` is given. Server logs can be narrowed by `errorId`, `runId` and `traceId`; the console tee's new `correlate` option puts those ids on each line.

- A new read, `readErrorOccurrences`, lists the stored errors of one group with their stacks. The SQLite trace reader has it, it is served at `/errors/occurrences`, and on the observability page an error group opens to them.

- Errors now keep their masked message and stack unless the host asks for `errorText: 'type'`. `capture` governs prompt, reply and tool text only, so a `metadata` or `off` capture no longer drops what went wrong. Secrets, contacts and home folders are still masked. A host that relied on `metadata` capture to leave messages out must now set `errorText: 'type'`.

- A reported error now reads as one type in the saved copy, the export, OpenTelemetry and Sentry: the reporter's label, else the error's own name, else its class. The new `reportedErrorType` from `@jini-ai/core/errors/group` is that rule. The OpenTelemetry and Sentry adapters also keep `incident.id` when the id's digits could pass for a card number. A subclass of a built-in error that has its own name reads as that name, also when the reporter labels it by the built-in class.

- Refused export settings no longer stop the app: the host's `onFailure` receives `{ error }`, its own throw is ignored, and the export status says what was refused (`refused`). The export form now says that errors are sent with private details masked. The clear-data tool works again, and the OpenTelemetry port entry can be imported from the published package.

- A failed call's output is no longer saved or exported as its error message. Traces keep error text only when its source marks it as an error message. A tool result carries the new `errorMessage` field for that; without it a failed tool call keeps its class, stage, sizes, name and times but no text. For Gemini CLI tools only the file, search and shell error types carry their message; any other type carries only its type name. A run error whose message is a raw response body, reply text or process output is marked `messageIsOutput`, and that text is saved only under full capture. Error messages kept below full capture are at most 512 characters. A provider's own error message can still quote part of a prompt.

- Failed AI runs appear in the error list at default capture. Every failed run is saved as an error with its code, status and exit code, plus its message where error text is kept. A run whose error was reported under an incident id shares one row with that report. A destination with less than full capture no longer receives output that a full-capture destination keeps, and every error message it receives is at most 512 characters. Process output (stderr) is never used as a run's error message, and the local trace file saves text marked as output only as a label below full capture. Known limits: a run that fails before its process starts keeps only a general cause, and can show as two rows (a fix is planned for the next release). A host that calls `reportError` for a run failure without putting that error ID on the run's error event also gets two rows.

- Failure reads say why: timing groups, AI totals and job totals carry the stored error text (most frequent first), when the last failure happened and whether the name is still failing. The page marks failure counts with an icon, shows that detail when a failing row is opened, offers "Copy details" and, when the host passes a target in `reporting`, "Report a problem", and the Overview lists what is failing now. An opened error offers the same two actions.

- Count dropped browser batches and store records once, retain losses in local history until a full clear, and export committed child-process crash records once.

- Records that are lost are now counted and shown.

  - The overview shows how many records were not saved and how many were not sent, and a new read tool,
    `observability_read_losses`, returns the first number. Hosts wire `losses` on the routes and the client.
  - The loss counts also give what the store has written down over all runs (`inStore`), so a restart does not read
    as none.
  - A reported error that cannot be read is counted as lost.
  - Records dropped when export settings change, and writes refused after shutdown starts, are counted.
  - The browser-events route keeps a batch that holds an event of an unknown kind: it skips that event and
    counts it, instead of refusing the batch.
  - A log record or line too long for its size limit is cut and marked ` [cut]` instead of dropped, and
    `cutCount` on the log buffer and file sinks says how often.
  - When the host's ID port fails, the error reporter mints a unique ID rather than giving every such
    failure the same one, if the host passes it a `randomHex` source. The SQLite trace store does the
    same for a row that arrives without one.

- Memory figures: the Resources page calls its mean figures "average" instead of "typical" and says that a row covers every process of one role. A reading stored once for each active run is counted once. The signal tables are now trimmed when the trace file is over its size limit, not only by age.

- The browser measurement route and port no longer forward cost, and a page that still sends it has it ignored. The SQLite trace keeps token counts only: `cost_usd` and `cost_source` stay in its tables, empty.

- One error now has one group id, saved or exported. The rule moved to `@jini-ai/core/errors/group`, and export uses it with the app's `appRoot` and `minifiedOrigins`. Exported group ids are now 32 characters and differ from those sent before. `ImportedCrash` has a new optional `groupId`. Root: the store and export each hashed their own facts.

- The OTLP exporter sends errors and metrics even when the collector refuses another signal of the same batch.

- Add `createOtlpExporter` (`@jini-ai/provider-plugins/observability-opentelemetry/exporter`): the exporter the observability module's export settings turn on, for any OTLP over HTTP collector. It sends spans, metrics and errors (type, code, masked message and stack), reads secrets through `resolveCredential`, follows no redirects, and never quotes a response. Do not run it together with the OpenTelemetry adapter for the same service, or everything arrives twice.

- The observability page keeps a filter's select and choices when it goes back to "All", offers every job state, and narrows AI runs by result (`outcome` on `AiRunsQuery`). Server logs honour the end of the time range (`untilIso`), and an opened error shows its log lines, or those logged around the same time, labelled as such.

- Page speed per page. The reader gains an optional `readPagePaintTotals`, the routes serve it at `/page-paints/totals`, and the observability page shows it on a Pages tab.

- The observability page now has tabs for server requests, database queries, outside services, background jobs, memory and freezes, and start-up, each shown only when the reader has the read it needs. Database queries are grouped by operation and table, where they were all one row before.

- A page's own telemetry posts no longer fill the trace file. A successful post to the telemetry ingress that takes 50 ms or less leaves no request row and is not exported. A failed or slow one is still recorded. The ingress marks its own answer with the `x-jini-quiet-request` response header, so this works wherever a host mounts it, as long as the host passes response headers on.

- `recording` on the observability server is now `false` until the store has really opened, so a read-only disk no longer reports that it is recording. The store is asked to open at start. `ObservabilityStore` has optional `open` and `opened`, and the SQLite trace store has both.

- Observability routes and reads: only known query error codes are answered as bad requests; `origin` is required with `ingest`; a request event keeps no query string; the refused-batch code is `observability_invalid_batch`; store options take `homeDir`, `appRoot` and `exactSecrets`; job totals say when the backlog is truncated; start-up steps filter by role and launch; and a store that samples memory by itself is not sampled a second time.

- A self-test of error saving replaces the test-error action. It saves one made-up error holding a made-up
  secret and email, reads it back by its error ID, checks the masking and sends nothing outside this machine.
  The marked row is left out of error lists, counts and export. `createObservabilityServer` offers it as
  `selfTest`, and `ObservabilityReader` has a new optional `readError`.

  Hosts must change their wiring:

  - The tool `observability_send_test_error` is now `observability_run_self_test`, and takes `runSelfTest`
    instead of `sendTelemetryTest`.
  - The route `POST .../system/observability/test-error` is now `.../system/observability/self-test`
    (`observabilitySelfTestRoute`, dependency `runSelfTest`), and the status flag is `canRunSelfTest`.
  - The admin screen's API, port and types are renamed to match.

  `createTelemetryTestProbe` is still exported for a host that wants to check its outside providers.

- The SQLite trace store writes an error name on a span only when it reads as a name from code.

- A tool named `server/tool` is now exported under its name instead of none.

- The SQLite trace store masks every text of a saved error the same way (label, level, code, details and attributes now lose the home folder too), and also masks AI error codes, budget run ids, a crash report's own secrets in its ids, and stack frame addresses before their scheme is cut off. `errorText` now has no default: unset follows `capture`, and a given `type` wins over `full` capture. A `type` already saved by the settings form therefore applies in full capture as well.

- The SQLite trace loader exports `openSqliteTraceReadConnection`, the read-only counterpart of `openSqliteTraceDatabase`, so a host on `node:sqlite` writes no driver of its own.

- The SQLite trace store records observability signals (run timing and retries, jobs, start-up steps, freezes, page paints, resource samples) through `signals`, keeps grouping facts for errors, and reads them back with `createTraceObservabilityReader` and on `timings`. A job is stuck after 15 minutes unless `jobStuckLimits` says otherwise. The new tables are made on first use and the file stays at schema version 5.

- The SQLite trace store keeps more records when the app is busy. A write transaction's time limit grows with the queue, the bundled drivers reuse prepared write statements, and the WAL checkpoint runs after the queue has gone quiet instead of inside a commit. SQLite's automatic checkpoint stays as the limit, at 4,000 pages.

- After a hard kill the number of lost records cannot be known, and it is now said rather than left to look like none. `ObservabilityLosses` has an optional `note`, filled by the server module, and the saved error of a process that ended unexpectedly says that records it had not yet written are lost and are not counted.

- The SQLite trace now reports a launch that ended unexpectedly as a crash. At the next start that records a launch, each earlier launch of the same app and scenario with no clean stop and no running process gets one crash with reason `ended_unexpectedly`, unless it already saved a crash for its own process role. `onCrashImported` is told about it, so an app that sends crashes outside sends this one too. A new `processRole` option on the openers (`launch.role` on the factories) names the role. Launches recorded by earlier versions are not reported. An app that exits without calling `dispose` will now get a crash record for that launch, including a development server that is restarted by killing it.

- Validate the method, route pattern and outbound host before including them in OpenTelemetry spans.

- Query active failure groups directly for the overview. Show incomplete or failed reads with a retry action, and carry job failure-list truncation through to the page.

- Keep recording failures out of application work and count refused records.

- Report damaged crash files with a content-free reason and count them as lost records before removing them.

- A request span can carry its database work: how many calls and how long they took (`db.query_count`, `db.query_time_ms`). A host that measures them passes them when the request ends, or calls `markRequestDatabaseWork` with the tracking middleware. Slow requests and a trace's steps show "Database calls" and "Database time" when present, and the export sends the two numbers.

- Save request span names and attributes using the method and the validated route pattern supplied at completion.

- Keep SQLite retention lookups bounded for traces with active children, and resume unfinished candidate scans before pressure removes newer evidence.

- Use only error evidence from the matching trace owner, launch and reporting window. Self-test errors are excluded from failure reasons.

- Decide whether an AI failure is still active from the most recently completed success or failure. Running, cancelled and interrupted runs leave that status alone.

- Clear trace history and prune large traces in bounded transactions, allowing the store to stop between batches. Deleted pages can be reused and incremental reclamation can return pages to the filesystem.

- `createStartupStepRecorder` (from `@jini-ai/observability/server`) saves an AI run's start-up stages under that run's trace; give it to the agent executor's `startupSpanSink`. `FinishedOperation` gains an optional `traceId`, which the SQLite trace port honors when there is no `traceparent`.

- Keep timing refusals specific by returning the file name and redacting details sent through the API and tools.

- Preserve records written by another connection during a trace clear, including records assigned a reused row ID.

- `openDefaultLocalTrace` takes `errorText`, `appVersion`, `windowsRoot` and `homeDir`, and reports the `errorText` it applies. A launch is recorded only when `appVersion` is given. A given `errorText` wins over `capture`, so `'type'` keeps no error message even in a `full` capture. Through the provider factories the `errorText` setting still applies only to captures other than `full`, and `'redacted'` now also keeps AI run and turn error messages there.

- Redact linked evidence in short transactions. Reads withhold pending text, and reopening an interrupted trace clears the pending text before resuming writes.

- The SQLite trace saves a crash before the process ends: `fatal.reportFatal` on `openDefaultLocalTrace`, `openAppTrace`, `openSqliteTrace`, both provider factories and `createSqliteTraceStore` writes a masked record beside the trace file, which the next open imports into the `errors` table and a new `crashes` table. `appRoot` keeps code locations relative to the application. `openSqliteTrace` also takes `launch`, `homeDir` and `appRoot`, and the factories take `appRoot`. `clear` and retention cover saved crashes too. The file's schema version is unchanged.

- `openDefaultLocalTrace` and `openAppTrace` take the host's own SQLite library as `open` and `openReader`, for example `node:sqlite`. With both given, `better-sqlite3` is never loaded. Giving only one is refused.

- Give queued incident reports time to finish masking during shutdown. Reports that run out of time leave a marker so reads withhold their linked text and the next open clears it.

- SQLite trace store: one refused record no longer loses its whole batch. When a commit fails on a constraint or type error, the records are saved one by one and only the refused ones are counted as lost. A full or read-only disk still drops the batch without retrying. AI run times are rounded to whole milliseconds, and a run event without `tags` is saved. The writer now commits in slices of about 2 ms and yields between them, and opens the file with `PRAGMA synchronous = NORMAL`, so a batch no longer holds up the app's requests.

- The SQLite trace store refuses a file that holds another program's tables, instead of adding trace tables to it. The failure has the code `sqlite_trace_not_a_trace_file` and reaches `onFailure`. New, empty and older trace files open as before.

- Count child records toward trace maintenance progress and trim expired error markers in bounded batches.

- Check retention eligibility within small indexed windows, resuming beyond retained rows on later passes.

- Rank the slowest operations after filtering for groups with enough timing samples.

- Save reports and protect linked SQLite evidence in one transaction. Small traces are masked exactly. Larger traces stay hidden from reads while maintenance clears their stored text. Later writes keep the same protection across processes and restarts.

## 0.7.50

- Allow chart columns to declare date, currency, percent, or plain number meanings and how missing data is drawn. These meanings format axes, tooltips, and table values consistently.

- Percent series declared on different scales now share one plot scale in the ECharts and Recharts providers, so 0.5 and 50 are both drawn as 50%. New `chartPlotSpec` does the rescaling.

## 0.7.49

- Format fractional chart values as percentages on axes, labels, and tooltips with an optional percent style.

## 0.7.48

- - `openAppTrace({ appName, dataDir, development })` opens a host's own SQLite trace file: on in
    development, off otherwise unless `enabled`, `metadata` capture outside development, database
    queries over 50 ms recorded one by one. It never throws.
  - Request spans carry `db.query_count` and `db.query_time_ms`.
  - `openDefaultLocalTrace` accepts `recordDbQueries`.
  - The SQLite kernel treats the disabled observability port as none, so it adds no timing work.

- Chart specs take `format.precision` (and `axes.*.format.precision`), the most fraction digits a chart label shows. With `notation` set too, a donut's centre total reads like its legend and tooltip. The data table still shows exact values.

- Charts (Recharts and ECharts) have fourteen series colors instead of six. The first six are unchanged. New host tokens `--jini-chart-7` to `--jini-chart-14` have light and dark defaults. From the fifteenth series the colors repeat with a second cue: a dash pattern, plus a marker shape on lines and points. A host that overrides only `--jini-chart-1` to `-6` gets Jini's defaults for the new slots.

- Browser timings are now stored with the duration the page measured, not about 0 ms. Adds an optional `ObservabilityPort.recordFinished`, percentile and slowest-span reports over the SQLite trace file (`readTraceTimings`, `readSlowestTraces`, `trace-run.mjs --timings`), and two read-only assistant tools. `openDefaultLocalTrace` accepts `capture`. SQLite trace provider retention now trims the oldest rows of the whole file, not only those of its own app, scenario and commit, so an older commit can no longer force out the newest rows.

- Request spans join the trace named by a valid incoming `traceparent` header, and all-zero ids are rejected. `RequestTrackingOptions` takes an optional `traceparent`, and `traceIdsFromTraceparent` reads one. An incoming request is recorded even when its header says the caller did not sample it. The OpenTelemetry port now implements `recordFinished`, so finished work keeps its own start and end times and its named parent; its span ports take an optional `startTime` and `endTime`.

- Keep SQLite tracing available when the optional background lookup index fails to build.

- The Recharts provider now draws a `null` cell on a bar or line chart as a gap instead of refusing the whole chart. Pie charts still need a number in every row. A refused cell's row and column are named in the `UnsupportedChartSpecError` message, which now carries the code `UNSUPPORTED_CHART_SPEC`.

- Timing reports, the slowest-span list and their examples now read the last 24 hours unless `since` is given (`since: 0` reads everything), use an index on span start times, and a report ranks at most the newest 200,000 rows, setting `truncated` when it left some out.

- `openAppTrace` now keeps 60 days and 250 MiB of trace history by default, so timings can be compared across builds. `openDefaultLocalTrace` keeps seven days and 50 MiB.

- The local trace can be emptied: `openAppTrace(...).clear({ before? })` removes all rows, or those from before a time, and returns the disk space while the app keeps writing. New assistant tool `observability_clear_trace`, which asks for approval before it runs; pass `clearTrace` to enable it.

- Build the span trace lookup index off the host thread when upgrading a populated trace file with a bundled SQLite opener.

- New `readTraceLaunches` reader (and `readLaunches` on the timings reader) lists process starts and which ones ended unexpectedly. The timing, slowest-trace and example reads accept `appVersion` and `arch` filters.

- `openAppTrace` records one row per process start in its trace file (application version, OS, architecture, processor and computer model, memory, Node and Electron versions, start and clean stop), and each row written afterwards carries that launch's id. No computer name, user name, serial number or path is stored. New options: `appVersion`, and `windowsRoot` for a computer where Windows is not in `C:\Windows` (used to read the computer model).

- A trace that is off now marks its timing and launch reports `recording: false`, so a screen or tool can say recording is off instead of showing the empty report as if nothing were slow.

- Let both SQLite trace provider factories record and share one launch per process and trace file.

- `openAppTrace` and `openDefaultLocalTrace` return `timings`, a reader that uses the writer's own SQLite library. `TraceTimingSource` accepts `open` so other hosts can do the same. Reading a trace with `node:sqlite` in a process that writes it with `better-sqlite3` could drop the writer's file locks: use `trace.timings` there instead of `createTraceTimingsReader({ path })`.

- `readTraceSpans({ path }, { traceId, limit })` returns the spans of one trace, oldest first, as `{ spans, truncated }`, for a drill-down from a timing report. Readers from `createTraceTimingsReader` have it as `readTraceSpans`; it is optional on `TraceTimingsReader`. It applies no time window.

## 0.7.47

- Stop charts from cutting off the first digit of value axis numbers.

- The SQLite trace observability provider takes `recordDbQueries`: `failed`, or a number of milliseconds to record failed queries and slower ones. Other database queries are never written. The default records all of them.

- SQLite traces with `capture` set to `metadata` or `off` no longer hold error messages. A reported error keeps its type, code, ids and code locations, including those of its causes. To keep redacted messages as before, set the new `errorText` setting to `redacted`. `full` capture is unchanged.

- Fix SQLite trace retention freezing the process once the trace file passed its size limit. Old rows are now found through new time indexes (added to existing trace files the first time they are opened), outside the write transaction, in short passes that back off, so other processes sharing the file are no longer locked out for seconds at a time.

## 0.7.44

- `openDefaultLocalTrace` accepts `retention: false` (keep every record) and an `onFailure` callback; the README now says bundled apps must declare `better-sqlite3`.

- `openDefaultLocalTrace` accepts `scenario` and `commit` tags (also on `LocalTraceOpenOptions`).

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- Report whether SQLite trace errors were admitted to the local write queue so callers can issue accurate receipts.

## 0.7.29

- Rebundle the @jini-ai/core 0.7.29 licence metadata in each provider plugin. No plugin code changes.

## 0.7.28

- Rebundle the @jini-ai/core 0.7.28 licence metadata in each provider plugin. No plugin code changes.

## 0.7.27

- Rebundle the @jini-ai/core 0.7.27 licence metadata in each provider plugin. No plugin code changes.

## 0.7.26

- Rebundle the @jini-ai/core 0.7.26 licence metadata in each provider plugin. No plugin code changes.

## 0.7.24

- Rebundles @jini-ai/core 0.7.24 licence metadata in each provider plugin; no plugin code changes.

## 0.7.23

- Rebundles @jini-ai/core 0.7.23 licence metadata in each provider plugin; no plugin code changes.

## 0.7.22

- Rebundles @jini-ai/core 0.7.22 licence metadata in each provider plugin; no plugin code changes.

## 0.7.20

- Recharts provider: draw multi-series bar and line charts, axis titles and number formats, size axes to their labels and keep the legend inside the card.

## 0.7.19

- Refresh provider bundles and keep the SQLite trace adapter aligned with core.

## 0.7.18

- Ships the SQLite trace provider documentation in the sealed distribution alongside the matching core and protocol peers.

## 0.7.17

- Re-bundles core 0.7.17 into the observability-opentelemetry, observability-sentry, observability-sqlite-trace and xai plugins. No API change; peers stay `^0.7.16`.

## 0.7.16

- Adds `@jini-ai/provider-plugins/observability-sqlite-trace`: a SQLite trace plugin with a host-supplied open factory, a timeline reader and the `trace-run` CLI.
- Re-bundles core and protocol 0.7.16; peers `^0.7.16`.

## 0.7.15

- Re-bundles core and protocol 0.7.15; peers `^0.7.15`.

## 0.7.14

- Rebuilt against @jini-ai/core 0.7.14 (bundled).

## 0.7.13

- Rebuilt against @jini-ai/core 0.7.13 (bundled).

## 0.7.6

### Changes

- Improve telemetry exporter failure isolation and safe reporting across provider adapters.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Publish stable versioned provider paths and catalog metadata with matching core and protocol peer ranges.
- Expose typed OpenTelemetry factory ports and accept injected commerce helpers in the Stripe provider.

## 0.7.2

## 0.7.1

## 0.7.0

## 0.6.23

- Security hardening.

# @jini-ai/provider-plugins

## 0.6.22

- Rebuilt with core, diagnostics, plugins and ui 0.6.22: the Sentry and OpenTelemetry server bundles carry the current redaction, and bundled license records are current.

## 0.6.19

- ECharts pie and donut specs now draw every series as an equally wide concentric ring, preserving the donut hole, category palette, shared legend and series/category/value tooltips. Single-series options are unchanged; missing/null shares, negative shares and all-zero rings retain the core table fallback.
- Publishable again, for the providers with no package of their own: the browser chart providers. Exports `./charts-recharts/*` and `./charts-echarts/*` (each its own `plugins/<id>/` folder), `./package.json`, `./catalog` and `./plugins/*`; `files` lists only the two chart payloads. `build`/`prepack` type-check, then build both charts. Removed: the `./build` export (workspace tooling; pack tests import the builder from source). Recharts, React, ECharts, zrender and tslib are bundled into the artifacts and stay development dependencies. `catalog.json` lists only the two chart artifacts.
- The builder swaps only `plugins/<id>`, so building a second id into the same package keeps the first.
- The builder bundles each manifest-declared `browserProviders` script and stylesheet from the same `client/` path under the source (`.ts`/`.tsx` for scripts) for the browser (ESM, es2022, minified, `NODE_ENV=production`), refuses any remaining import (no Node-builtin allowance), retains bundled licenses, covers the assets in the integrity map and validates the declarations before staged publication.
- New browser-only provider source `charts-recharts` (browser provider `plugin.recharts`, kinds bar, line and pie), restored from the deleted `@jini-ai/charts-recharts` workspace with Recharts 3.10.1 and React 19.2.7 pinned exactly. It carries the three fixes that were hand-patched into the first host's shipped bundle: bar labels get their band less 4px and three lines on a 58px axis, so dock-width labels stop truncating; bar and line charts of whole counts get whole-number y ticks, `min(5, max(2, span + 1))` of them with the span measured from zero, so a largest count of 1 draws 0–1; fractional data keeps Recharts' defaults. Its server entry registers nothing. JSX is type-checked only through `tsconfig.charts.json`, and only `src/charts-*` tests run in jsdom.
- Recharts bar labels keep each " · " separator on the line of the word before it (a no-break space), so a narrow band never draws the dot alone on a line (the first host's 47b4199e0 patched the same symptom into its shipped bundle by binding the dot forward, which re-truncates the next word at ~300px).
- The artifact integration test covers browser-only sources. For each one it checks the packed declaration, `validateBrowserProviders`, client assets with no imports, a server entry that registers nothing, install and load with no server provider, host admission of the retained bytes, and a mount of the built bundle.
- New browser-only provider source `charts-echarts` (`jini/charts-echarts`, browser provider `plugin.echarts`, kinds bar, line, area, pie, donut, scatter and stacked-bar) on Apache ECharts 6.1.0, pinned exactly. It draws multi-series specs, axis names and `format`/axis number formats; scatter reads `categoryKey` as the numeric x and each series as a y; whole-number data gets whole ticks. It registers only the charts and components those kinds use, always renders SVG (never canvas) with ECharts' aria description on, paints with the host's `--jini-chart-*` tokens (palette defaults in its own stylesheet), and replaces series and axes on every update so a dropped series or a former kind leaves nothing behind. `supportsEChartsSpec` refuses what it would draw incompletely (unknown kinds, text or nested values, all-gap data, mismatched or negative or all-zero pie shares, non-numeric scatter x, malformed locales), so the host falls back to the next provider or the table. Its server entry registers nothing. The artifact integration test packs, admits and mounts its built bundle.

## 0.6.17

### Patch Changes

- Handle npm 12 pack JSON through the shared parser in artifact tests; align release-version fixtures with 0.6.17.

## 0.6.13

### Patch Changes

- e46b6ec: The Langfuse AI-trace sink moved out of `@jini-ai/agent-runtime` into the `ai-trace-langfuse` provider plugin (contract `ai_trace`), which bundles the `langfuse` SDK. Removed: the `@jini-ai/agent-runtime/ai-trace/langfuse` subpath (`createLangfuseAiTraceSink`, `loadLangfuseAiTraceSink`, `toLangfuseCall`). The runtime core has no Langfuse reference; a core-wide boundary test refuses vendor SDK imports or dependencies in any other package.
- 63bacc5: OpenTelemetry and Sentry observability adapters moved out of `@jini-ai/diagnostics` into the `observability-opentelemetry` and `observability-sentry` provider plugins of `@jini-ai/provider-plugins`. Removed: the `@jini-ai/diagnostics/observability/opentelemetry` and `/observability/sentry` subpaths and every `@opentelemetry/*` / `@sentry/node` dev and optional peer dependency. The OTel plugin accepts any OTLP/HTTP endpoint plus generic request headers. Packages bundled into plugin artifacts now ship their LICENSE file.
- 212cf50: The PostHog product-analytics adapter moved out of `@jini-ai/analytics` into the `analytics-posthog` provider plugin (contract `product_analytics`). Removed: the `@jini-ai/analytics/product/posthog` subpath and the optional `posthog-node` peer. `@jini-ai/analytics/product` is verified to bundle for a browser target with no Node builtin.
- 31819c8: The Stripe `PaymentsProvider` adapter moved unchanged out of `@jini-ai/capability-providers` into the `payments-stripe` provider plugin (move only: commerce's payment contract is canonical, conversion is deferred, and no host selects or activates it). Removed: the `@jini-ai/capability-providers/adapters/stripe` subpath. The hardwiring check treats `provider-plugins/` sources as provider adapters.
- 63342e9: The PostHog, Sentry, OpenTelemetry and Langfuse provider plugins show short display names ("PostHog", "Sentry", "OpenTelemetry", "Langfuse") instead of "<vendor> <category> provider".
- 4a9d6ca: Provider factories accept a neutral host `attribution` input (`attributes`, `groups`, `tags`; the host names the keys): OTel adds the attributes to every span's resource (`service.name` stays the host's), PostHog adds them to every event's properties (not overridable by the event) plus `$groups`, Langfuse adds them to trace metadata and appends the tags.
- 1f2464f: Add admitted server-provider factory contributions and generation-scoped resource disposal to the
  existing plugin host. Introduce one self-contained provider artifact distribution with a tiny
  fixture, integrity maps, bundled license texts, and build-on-pack support.
  Pending initialization settles on retirement or a configurable `initializeTimeoutMs`, so a
  hung factory cannot block boot or shutdown; shutdown also awaits in-flight direct lease disposal.
- 146be48: `ai-trace-langfuse`: a host-supplied (borrowed) client is never shut down by the provider; dispose and the sink's `shutdown` only flush it. A factory-built client is still shut down on dispose.
- 839dba9: `observability-opentelemetry`: the OTLP exporter, sampler, span limits and batch settings come from injected configuration only; standard `OTEL_*` environment variables (headers, endpoint, compression, sampler, resource attributes) no longer change what the plugin exports or where.
- 223fc22: Provider declarations may declare `settings` (public and secret fields, `name` = factory input key) so a host can render its secure settings card and decide "configured?" without executing plugin code. The OTel, Sentry, PostHog and Langfuse provider plugins declare theirs; the OTel factory also accepts the OTLP `Name=Value,…` header text and defaults `tracerName` to `serviceName`.
- 106d9dd: Provider settings fields can declare a `default`, `options` (a select of `{ value, label }`) and `allowCustom` (free text beside the options); public fields only. PostHog and Langfuse declare their cloud regions (PostHog US by default, Langfuse EU); OpenTelemetry takes a username/instance ID + token and builds `Authorization: Basic` (or `Bearer` with no username) itself, keeping raw extra headers as an advanced field (a card saved with raw headers still applies).

Release notes are maintained by Changesets.
