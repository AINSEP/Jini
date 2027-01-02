## 0.7.71

- Send every ordinary frame of a page error's stack again: anonymous, constructor, aliased, private, async, built-in and WebAssembly frames, and the frames Firefox and Safari write. Frames are written in Chromium's form with the file name alone. A name or file that is not shaped like code is left out and its frame is kept.

- Keep every frame of a Firefox or Safari error: those of getters and setters, and the whole stack when its first frame starts with the error's message.

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

- Record failures as they happened.

  - A request can say that it failed after a good status, or that an error status was expected, and can give its own outcome label.
  - A provider attempt that the run got past is saved as recovered.
  - A reported program failure keeps its exit code, signal and redacted stderr, and the SQLite trace saves them.
  - Cancelled work is no longer also reported as an error.
  - A resumed run records its new attempt as a trace linked to the first, and run events name the request that started the run.
  - The browser port announces lost events again when the batch that announced them was not accepted.
  - The SQLite log store counts and reports a record it cannot store instead of throwing, and keeps the first error when a rollback also fails.

## 0.7.70

- Add a bounded SQLite source for the existing server log reader with masked writes, paging, expiry and clear.

- Prioritize failed requests, queries, outbound calls and interrupted agent runs over routine browser events.

- Preserve safe loopback origins and report connection refusal and timeout reasons without copying transport messages.

- Keep distinct browser errors when repeated failures fill the delivery queue.

- Expose structured types, codes and source frames for browser errors and their causes without including message text in those facts.

- Optionally expire inactive log generations by modification age on writes.

- Allow spreadsheet hosts to observe calculation failures during CSV export and use the shared error formatter for rejected page paths.

- Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.

- Merge history from another read-only SQLite trace file through the active provider. Existing rows win on duplicate keys.

- Keep masked tool diagnostics and matching HTTP references, mark rejected calls as failed and signal store close failures. Bound interrupted reply recovery, show draft slugs as text and guard term and newsletter edits against stale versions.

- Share a run's trace read across panels and include failed tools outside a truncated SQLite timeline.

- Preserve underlying read, parsing and validation failures without changing public messages. Reserve room for cause codes and locations when recording long stacks.

- Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page. Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads. Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.

- Keep numeric loopback origins usable and describe outbound failures with a host and a short reason.

- Keep loopback calls identifiable and show bounded network failure reasons in timings.

- Allow hosts to mark a request as failed while preserving its HTTP response code through browser and server tracking.

- Opening an AI run now lists its failed tool calls with the tool name, the recorded input and the error message, and a table row no longer offers to open when there would be nothing to show. A trace read gives a failed call's input as it was recorded and masked; custom tables can show the same detail through the optional `rowDetail` property.

- `ObservabilityPage` takes `actions`, the host's own buttons, and shows them beside Refresh. A host that placed a button above the page can pass it here.

- A tab picked with the mouse no longer gets a focus box at the next key press. Keyboard focus still shows its ring.

- Isolate optional measurements from delivery, document usage filters and preserve spreadsheet values when recalculation fails.

- Register the read-only product usage tool when the host supplies the reader.

- Keep request-specific incident storage in Node hosts and share accepted receipts across HTTP and telemetry callbacks.

- The shared secret shape covers more `sk-` key types. A new root key file and its folder are flushed to disk. The history secret scan considers every path a file's contents had. OpenCode's personal tool approval applies alongside the person's existing permission rules. An MCP server passed to the agent harness can be marked `hostGated` when the host asks about its tools itself.

- Report fallback decisions through the error port and expose recorder connections, loss categories and the most recent successful write in readLosses. A burst of identical queued errors can share an occurrence count to leave room for distinct failures. For an isolated test server, verifyObservability from @jini-ai/core/errors/testing checks the saved evidence and recorder isolation.

- Report a browser event once per destination when frame and page listeners overlap.

## 0.7.68

- The Product usage table keeps the Count column beside the event name on a narrow screen, instead of moving it into the opened row. On a narrow screen the sort arrow also stays on the same line as its heading.

## 0.7.66

- The log-file sinks accept `extra`: host fields kept at the top level of a record, redacted, never replacing a built-in field; `hostLogFields` reads them back. The console tee takes an optional `formatLine` for the terminal copy, so an app can print structured lines.

## 0.7.65

- Record anonymous page-view counts locally in the standard observability server. Use a shared per-user trace location when a host omits its data directory. Report when retained page timings cannot supply a view count, and populate the version selector from retained versions.

- Deliver browser crashes and failed work ahead of routine events, preserve recent errors and failed jobs under trace size pressure, and let hosts set SQLite trace durability.

- Observability page: a second visual cleanup.

  New optional inputs on `ObservabilityPage`:

  - `errorTitle?: (errorType: string) => string | undefined` supplies a display title for an error type, used in the error tables and the heading of an opened error. Without it, or when it returns nothing, a dotted id is worded (`measure.sync` shows as "Measure sync failed"). The raw id stays in a `title` attribute. What is recorded and stored is unchanged.
  - `showTitle={false}` leaves out the page's own "Observability" title, for a host that already shows one.

  Visible changes: the time range and Refresh sit beside the title and are hidden where they change nothing; tab rows that do not fit wrap onto more lines instead of scrolling sideways, with 16px below the main tabs' divider; Errors opens on the first sub-tab with rows and shows counts; empty table columns and zero figures are left out; "too few to tell" is now a dash with a tooltip; First seen and Last seen are one column; single calls are a table; release fields offer the recorded versions.

  Styling: the accent is `--jini-observability-accent` (default `--jini-success`), and fields are filled with `--jini-observability-field` (default the page background) in place of `--jini-surface`.

- Page recording, global error reporting and the site diagnostics script no longer report the browser's "ResizeObserver loop" notice as a window error.

- - `createForwardingIncidentReporter` now forwards `describe` as well as `record`. A record-only
    reporter can still be bound; `describe` then throws.
  - The line `createJsonConsoleLogger` writes for a failed diagnostics sink now has `errorCode`, so it
    reads back as a structured log record.
  - `planMessageFork` takes an opt-in `boundedScan`: it stops at the selected message and never reads a
    later one. `projectAcceptedInputMessages` takes `throughId` for the same early stop, and no longer
    reads the text of a user row that has no events.

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

## 0.7.64

- Keep the browser origin and current route pattern on recorded window errors. Recognize retained window errors whose recorder only saved the operation. Join tool failure reports to their AI trace receipts, retain the tool name, and omit recorder-generated stacks. List different recorded error messages in distinct groups.

- Show recorded AI model turns and named tool steps in trace details. Compare total prompt input across agent runtimes using a cache-inclusive count. Expose recorded application versions for release comparison through the observability reader and HTTP API. Read stored machine load beside page views, persist run sampler processor readings, and sample the host’s live agent inventory when supplied.

## 0.7.63

- The observability page's main tab row stays flat with a straight underline under a host theme that styles buttons and tab lists, its second-level tabs are a boxed segmented control, and long error titles are cut to one line with the whole text in `title`.

## 0.7.62

- Chat text redaction masks long letters-only and hyphenated values again after `password:`, and after `session:`, `token:`, `key:` and `secret:` when they stand alone. Short ordinary words stay readable. Log, error and export redaction are unchanged.

- Code-aware masking is about twice as fast on large source text. What it masks is unchanged.

- Server log buffers take `redact`, `decode` and `maxMessageLength` and can be subscribed to; log files take `redact`; `readLogFileEntries` and `readStructuredLogRecord` are added. New: `createJsonConsoleLogger`, `createLocalIncidentReporter`, `createForwardingIncidentReporter`, `asyncRoute`, `addNullable`, `allowedOriginsFor`, `toAgentPluginToolId`, `confirmationChoiceInterrupt`, `createConfirmationDelivery`, `parseWhyCommentsDiff` and the lost-comment helpers. `extractPostPlainText` takes `maxChars` and `spacing`; `planMessageFork` takes `limits` and `buildForkSeed` a `sourceHref`. Defaults are unchanged.

- `redactPageMessage` and `pageMessageRedactorSource()` also mask `exp:` and `wss:` locations written without slashes.

- Page message redaction masks `exp:` and `wss:` locations written without slashes.

- `redactText` and `redactLocalText` now mask a quoted cookie string that holds `name=value` pairs.

- Redacted text now masks every item of a bare list under a secret name, and of any list under a plural name such as `api_keys` or `tokens`.

## 0.7.58

- Keep first-token timing with content capture off, record startup stages through the configured trace port, and surface standalone tool failures on their run's trace. The AI run result also indicates when a successful reply had tool failures.

- Close gaps in credential redaction: custom auth headers, quoted Digest parameters and URL userinfo in local diagnostics, more field name aliases, camel-case activation code parameters, keys joined by an underscore, and a slow scan of long dashed text. A mail address answering a field that only mentions a credential is kept.

- Let hosts customize retained child-output lines with an optional `formatTailLine` callback.

- Preserve span, release and environment metadata when capturing and writing log records.

- Local redaction (`redactText`, `redactLocalText`, `redactJsonValue`) now masks every value held in a list, object or cookie pair under a secret name, not only a plain `name=value`. `redactSecrets` takes `containersOnly: true` for that subset of its rules.

- Better masking of session values. A name that is `session` or ends in `session` (including `_session` and `-session`), followed by `=` or `:`, now has its value masked, quoted or not and whatever its length. This applies to the page message redactor, which keeps the name and separator readable, and to the shared secret-only rules. Prose written as `session: word` is masked too.

- A tool call now reaches the local AI trace when it is asked for, with no end time, so a call waiting on a person is visible while the run is still live. Sinks opt in with the new `toolStarted` method.

- Keep the retained child-output tail empty when its configured length is zero.

## 0.7.56

- Keep ordinary text such as “Training session: 5 sets” and “session: morning” readable in chat history and page messages. A bare session label triggers masking for token-shaped values of at least 16 characters that contain both letters and digits. Explicit credential labels, quoted session keys, and cookie headers retain their existing masking.

## 0.7.55

- Mask values assigned to explicit session labels and require a prefix boundary when masking user text reproduced in page messages.

## 0.7.54

- Masking secrets in long text is faster again: rules for values inside brackets are skipped when the text has none, and rule patterns are built once instead of on every call. What is masked does not change.

- The memory warning also watches the JavaScript heap. A heap that grows by `memoryGrowthMb` within an hour is now warned of (`memoryValue: 'heap_added'`), even when the process's resident memory stays under its own thresholds. There is still one memory warning at a time. `createMemoryGrowthDetector` judges the heap only with the new `judgeHeap` option; without it the results are unchanged. `tick` takes an optional `heapUsedBytes`, which the server part now passes.

- Stop list masking at the end of the labeled value, preserving separate entries in the surrounding list.

- Mask strings inside an additional level of nested objects under a secret field.

- Secret masking: mask more list shapes.

- Show which process is growing in memory: a new optional `readProcessMemory` read, with a route, the `observability_read_process_memory` tool and a "Memory growth" list on the Resources tab. It has one row per process and compares its lowest early and late readings for total memory, the JavaScript heap, external memory, buffers and SQLite. The resource series also gives the lowest reading of each stretch.

- Keep the copied error name readable as an Error property and out of enumerable keys.

- Give tool search more weight to authored intent and exact vocabulary fragments, keep relevant plugin guides from dropping behind three competing tools, and restore audit search terms.

## 0.7.53

- Secret masking now hides a whole quoted value when brackets stand between the label and the quote, including every string of a list, also in indented code. Strict observability masking also hides signed-URL signature parameters and long hexadecimal `key=` values; text a person typed in chat keeps those. Observability also masks such a value after a colon: header names, JSON keys and cookie headers, including `set-cookie` as a list or a single string. A validation message listed under a secret label, such as `{"password":["This field is required."]}`, is now masked too. Nested objects stay readable. An entry of `pageSecretRedactionRules` may carry a `within` pattern; `redactPageSecretText` honours it, so pass the rules to it whole. `@jini-ai/core/redaction` additionally exports `VALUE_OPENERS` and `SIGNED_QUERY_RE`.

- `createObservabilityServer` can run the watch for work that does not stop: pass `warnings: { sink, settings? }`. It counts the work that goes through its recorder, counts the freezes of this process and reads its processor and memory once a minute; `applyWarningSettings` changes the limits while running. The watch also warns about memory: two new settings, `memoryGrowthMb` and `memoryLimitMb`, and `memoryValue` on a warning says which figure it carries. Without the option nothing changes.

- Warnings about storage that keeps growing. Give `createObservabilityServer` a `warnings.storage` probe and each storage it names is warned about when it adds 5 MB or more in each of 3 hours in a row, or 100 MB within one. Both limits are warning settings, `storageHourlyMb` and `storageJumpMb`, which a host that builds a whole `RunawaySettings` value now has to fill in. `createSqliteStorageProbe` is a ready probe for SQLite databases.

- Warnings about work that does not stop are now saved. There is a new signal kind, `runaway_warning`, an optional store read, `readWarnings`, a `/warnings` route and a read tool, `observability_read_warnings`. The SQLite trace keeps them in a new table, `runaway_warnings`, which is made with its first row and cleared and aged like the other signal tables. A store without these keeps working as before. Warnings are not exported. Warnings in `createObservabilityServer` are now on by default when the store can save and read them, and the `sink` option is optional. Pass `warnings: false` to turn them off. The observability page lists them under Resources, and its first tab shows a warning card while one is still going on. The warning limits can be changed while the app runs. Pass `warningSettings` to the page for a form under Resources, and to the observability tools for `observability_read_warning_settings` and `observability_change_warning_settings`. A new `enabled` setting, on by default, turns the warnings off while the app runs.

- Add a watch for work that does not stop. `createRunawayWatch` takes the calls and freezes a host reports and one processor reading a minute, and tells a sink when to show a warning (a call that keeps repeating, a processor that stays busy, frequent freezes), when to interrupt and when the warning is over. The types are in `@jini-ai/core/contracts/observability-module`. It saves nothing and starts no timer.

## 0.7.51

- Screen operation attributes before browser delivery, server admission and SQLite storage. Keep labels and measurements, alias conversation identifiers and discard private fields without dropping the record.

- Have AI trace export request error text only while the local store keeps it.

- A model turn now records `firstEventMs`, the time to its first thinking, text or tool event, so a turn that thinks or calls a tool first no longer looks silent until it writes. AI runs show it as "First activity" beside "First text" (formerly "First reply"). `ttftMs` is unchanged.

- Bound timing and failure-evidence candidate scans, alongside job summaries and inferred AI step counts. Report when figures use sampled data. Legacy read-only files can fall back to a bounded scan of recently inserted rows.

- Bound the exporter's per-run failure history and release completed SQLite read and checkpoint results.

- The error-saving self-test answers `not_checked`, not pass or fail, for a check it had nothing to read for. The page's own successful, fast reads are left out of Requests. A refused export save that carries no code of its own is shown as `observability_export_save_failed`. A crash that cannot be saved on a read-only disk reports the disk's code instead of `ENOENT`. A refused clear that carries no code of its own is shown as `observability_clear_failed`.

- Close an open failure when the selected time range or version changes. If a read no longer contains an open row, say that it is unavailable and hide its old details and actions.

- Calculate timing and AI failure reasons from the same operations as the counts. Label rows when the read uses a sample of the newest operations.

- Return the same redacted manifest and machine information included in the diagnostics archive.

- Give startup and pending store writes time to finish before draining the exporter. A failed host notification no longer prevents a committed crash from being exported.

- Apply each report's redaction to error names and bounded cause and aggregate evidence, and carry its redaction rules through to recording.

- Prefer queued incident evidence over its summary, and preserve trace correlation and validated route names when exporting finished operations.

- Preserve the redacted headline and frames of saved crash stacks when exporting them.

- A failed job with no error code reads as "no reason given" on the page and in the job read tool, not as a blank. The setup guide shows how to report a failed job with its error, how to join a page action to its server trace, and the default limits on kept data.

- Isolate local AI recording failures from application work and count each failed recording once, with or without export.

- Keep captured AI content out of the observability page and assistant tools even when a host enables full trace capture. Failure reasons continue to carry masked diagnostic text and codes.

- Ignore export settings changes once the observability server starts closing, so they cannot reopen an exporter.

- Keep conversation correlation local with stable aliases and preserve session lookup for existing data.

- Mask configured secrets in exported labels, codes, and other text using both the store and per-report settings. Export continues to include masked diagnostic messages and stacks when the store keeps them.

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

- Add `@jini-ai/observability/browser`: `recordPage` records page load, views, long tasks, window errors and, once per page view, first and largest content paint, first byte, interaction delay and layout shift. `createBrowserObservabilityPort` now has `record` for that paint signal. `createPageTimings` in `@jini-ai/ui` is deprecated in favour of the new entry and still works.

- An error a page reports keeps its name, code, causes and grouped errors, and the error ID the page showed. A page's report never replaces an error already saved under its ID. `ErrorReport` has a new optional `keepExisting` in its context. A row a page wrote under its own ID gives way to a later server report. A malformed name or code, or a chain past the limits, drops that label or cuts the chain instead of refusing the whole batch.

- Support-bundle files are masked with core's masking function, so a bundle now also hides email addresses, phone numbers and IP addresses. `redactText`, `redactJsonText` and `redactJsonValue` are unchanged.

- A large log in a support bundle no longer holds the app while it is masked: the file is masked in windows, with the event loop given a turn between them, and the output is unchanged. A whole JSON document is still masked in one go, because masking by field name needs it parsed. `@jini-ai/core/redaction` adds `redactSecretsInTurns`; the caller supplies its `turn`.

- Use measured sample counts for AI percentiles and processor averages, and display card figures in the same units as tables.

- A thrown error's `cause` chain and `AggregateError` members now go with it, masked: in the stack that is saved and sent, in an exported span's `errorMessage`, and as a `causes` context in Sentry. New in `@jini-ai/core/redaction`: `errorChain`, `thrownCauses`, `thrownMessages`, `thrownStack`.

- Look up one error by its id. The answer says whether it was found, removed by the age or size limit, or unknown, and carries the steps of its trace and the evidence saved with it. The page has a "Find by id" tab under Errors, and the assistant has `observability_read_error`, which adds related server log lines when `serverLogs` is given. Server logs can be narrowed by `errorId`, `runId` and `traceId`; the console tee's new `correlate` option puts those ids on each line.

- An error's name is now checked wherever it is written, including the first line of a stack and the labels of causes: only a name that looks like one from code is written, and `Error` otherwise. A stack that does not open with a safe name and the current message is no longer read for where its name ends: only its last run of frames is kept, under `Error` and the current message.

- A new read, `readErrorOccurrences`, lists the stored errors of one group with their stacks. The SQLite trace reader has it, it is served at `/errors/occurrences`, and on the observability page an error group opens to them.

- Errors now keep their masked message and stack unless the host asks for `errorText: 'type'`. `capture` governs prompt, reply and tool text only, so a `metadata` or `off` capture no longer drops what went wrong. Secrets, contacts and home folders are still masked. A host that relied on `metadata` capture to leave messages out must now set `errorText: 'type'`.

- A reported error now reads as one type in the saved copy, the export, OpenTelemetry and Sentry: the reporter's label, else the error's own name, else its class. The new `reportedErrorType` from `@jini-ai/core/errors/group` is that rule. The OpenTelemetry and Sentry adapters also keep `incident.id` when the id's digits could pass for a card number. A subclass of a built-in error that has its own name reads as that name, also when the reporter labels it by the built-in class.

- Refused export settings no longer stop the app: the host's `onFailure` receives `{ error }`, its own throw is ignored, and the export status says what was refused (`refused`). The export form now says that errors are sent with private details masked. The clear-data tool works again, and the OpenTelemetry port entry can be imported from the published package.

- The export sends a run's final failure when it differs from what a model turn already reported, and names a tool span after a tool whose name holds a slash.

- `ExportSettingsCard` turns export on and off and chooses what is sent. Pass `exportSettings` to `ObservabilityPage` to show it on the export tab.

- `createObservabilityServer` can send what it records to an outside service. It is off until the app passes an `exporter` and `exportSettings` that turn it on, with secrets read through `resolveCredential`. What is sent is built from closed field lists: spans, measurements and errors, and model, tool names and token counts only as `aiFields` allows. An error goes with its message and stack, with keys, emails, phone numbers and home folders masked, unless the app saves no error text (`errorText: 'off'`). Prompts, replies and cost are never sent (the Langfuse adapter, a separate choice, is the exception). A library that quotes user input inside its own error message would still have that input sent. An address holding a user name, password, query string or fragment is refused, as is `http://` to any other computer, a header that holds a value outside a short list of harmless names, and a secret's name that looks like the secret. The server gains `exportStatus()` and `applyExportSettings()`. `ObservabilityStoreOptions` gains `onCrashImported` and `processRole`.

- A failed call's output is no longer saved or exported as its error message. Traces keep error text only when its source marks it as an error message. A tool result carries the new `errorMessage` field for that; without it a failed tool call keeps its class, stage, sizes, name and times but no text. For Gemini CLI tools only the file, search and shell error types carry their message; any other type carries only its type name. A run error whose message is a raw response body, reply text or process output is marked `messageIsOutput`, and that text is saved only under full capture. Error messages kept below full capture are at most 512 characters. A provider's own error message can still quote part of a prompt.

- Failure reads say why: timing groups, AI totals and job totals carry the stored error text (most frequent first), when the last failure happened and whether the name is still failing. The page marks failure counts with an icon, shows that detail when a failing row is opened, offers "Copy details" and, when the host passes a target in `reporting`, "Report a problem", and the Overview lists what is failing now. An opened error offers the same two actions.

- Open failure evidence with the time range and version used to read its row. Changing the scope removes earlier results from the active failure list.

- `@jini-ai/observability/browser` exports `recordWindowErrors` for frames, and an error thrown in another window is reported with its name, message and stack.

- Long error names made of words, such as `ConditionalCheckFailedException`, are now sent as they are instead of becoming `Error`; runs shaped like keys or hashes are still left out. An exported error's group id is computed from the thrown type, code and operation, so errors whose names may not be sent stay in separate groups.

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

- Contact details are now masked in every log. Email addresses, phone numbers and IP addresses are hidden, and user folders are written as `~`, in the log buffer, log files, their fields and the error reporter's host record. `installConsoleTee` now masks by default; before, it changed nothing unless the host passed `redact`. Ids, times, ports and version numbers stay readable.

- Memory figures: the Resources page calls its mean figures "average" instead of "typical" and says that a row covers every process of one role. A reading stored once for each active run is counted once. The signal tables are now trimmed when the trace file is over its size limit, not only by age.

- The memory growth detector keeps its whole window at any sampling interval. Past `maxSamples` it now folds neighbouring points together instead of dropping the oldest, so sustained growth is reported at the usual 30-second readings.

- The browser measurement route and port no longer forward cost, and a page that still sends it has it ignored. The SQLite trace keeps token counts only: `cost_usd` and `cost_source` stay in its tables, empty.

- One error now has one group id, saved or exported. The rule moved to `@jini-ai/core/errors/group`, and export uses it with the app's `appRoot` and `minifiedOrigins`. Exported group ids are now 32 characters and differ from those sent before. `ImportedCrash` has a new optional `groupId`. Root: the store and export each hashed their own facts.

- New package `@jini-ai/observability`, holding everything that was in `@jini-ai/diagnostics`. `@jini-ai/diagnostics` is deprecated: every released entry still exists and forwards to the new package, so installed hosts keep working. Runtime behaviour, tool names, error codes and stored data are unchanged. Change imports as follows. | Old | New | |---|---| | `@jini-ai/diagnostics` | `@jini-ai/observability/support-bundle` | | `@jini-ai/diagnostics/observability` | `@jini-ai/observability` | | `@jini-ai/diagnostics/observability/<name>` | `@jini-ai/observability/<name>` | | `@jini-ai/diagnostics/<name>` (any other) | `@jini-ai/observability/<name>` |

- The observability page shows processor use over time, an Export tab with how the last send went, and a button that clears recorded data after the `confirm` slot says yes. `mountObservabilityRoutes` takes `exportStatus`, and `createObservabilityClient` takes `clear` and `exportStatus`, both off unless set. `ObservabilityTabId` gains `'export'`.

- The page stylesheet's own custom properties are named `--jini-observability-*` (border, muted, back, radius, table height and the four chart colours, `--jini-observability-chart-1` to `-4`). The page lists a launch with no recorded stop as "Ended unexpectedly".

- The observability page keeps a filter's select and choices when it goes back to "All", offers every job state, and narrows AI runs by result (`outcome` on `AiRunsQuery`). Server logs honour the end of the time range (`untilIso`), and an opened error shows its log lines, or those logged around the same time, labelled as such.

- Make the observability page easier to read. A table too wide for its place moves its least important columns into the opened row instead of scrolling sideways; table columns carry that order as `dropOrder`. Times are shown in seconds once the largest figure reaches 10 s, and large figures drop the decimal. Without the host's own `Chart`, a line chart is drawn as plain SVG in the theme's colours, with the figures in a closed list. When the tabs and the filters do not fit on one row, the filters move to their own row above the tabs.

- The observability page no longer cuts off the timing tables or the Pages table at narrower widths, the selected tab stays clear of the fade at the end of the tab row, and the error id box holds a whole id.

- The observability page opens on an Overview tab (counts, slowest operations, latest errors) when the reader has two or more of the areas it sums up, or reads lost records.

- On the observability page, Retry keeps the keyboard focus while the read runs, and moves it into the panel when the read works.

- The observability page shows single AI runs, the steps of one trace, the calls behind a timing row, missing tools and server logs, and filters by agent, model, operation name, process, job state and log level. Each part appears only when the host supplies its read.

- On the observability page a chart now shows a lone reading as a dot, a short time no longer breaks over two lines on a narrow screen, and sort buttons are at least 24px high.

- Page speed per page. The reader gains an optional `readPagePaintTotals`, the routes serve it at `/page-paints/totals`, and the observability page shows it on a Pages tab.

- The observability page now has tabs for server requests, database queries, outside services, background jobs, memory and freezes, and start-up, each shown only when the reader has the read it needs. Database queries are grouped by operation and table, where they were all one row before.

- Add the observability page. `@jini-ai/observability/client` reads the module's routes with the host's own `fetch`, and `@jini-ai/observability/react` (React as an optional peer, with `observability/react/styles.css`) shows the AI and errors tabs. The host can keep the open tab, pass its own parts, add panels and set ranges and locale. The core page contract gains `activeTab`, `onTabChange`, `locale`, column descriptions, sort and cell marks for the table part, and `split` for a tab with a second row.

- Keep the shared page's hook overrides internal, omit chat identifiers from its tool-gap contract, and report recording as inactive when closing begins.

- A page's own telemetry posts no longer fill the trace file. A successful post to the telemetry ingress that takes 50 ms or less leaves no request row and is not exported. A failed or slow one is still recorded. The ingress marks its own answer with the `x-jini-quiet-request` response header, so this works wherever a host mounts it, as long as the host passes response headers on.

- The assistant can read what the observability page shows: one read-only tool per reader method (`observability_read_examples`, `_trace_spans`, `_launches`, `_ai_runs`, `_ai_totals`, `_error_groups`, `_error_occurrences`, `_crashes`, `_resource_samples`, `_resource_series`, `_freezes`, `_jobs`, `_job_totals`, `_startup_steps`, `_page_paints`, `_page_paint_totals`) and `observability_read_export_status`. Each needs `system.read` and is registered only when the reader the host passes as `traceTimings`, or `readExportStatus`, has the read, so a host that already passes a reader gets new tools. No existing tool name changes.

- `recording` on the observability server is now `false` until the store has really opened, so a read-only disk no longer reports that it is recording. The store is asked to open at start. `ObservabilityStore` has optional `open` and `opened`, and the SQLite trace store has both.

- Observability routes and reads: only known query error codes are answered as bad requests; `origin` is required with `ingest`; a request event keeps no query string; the refused-batch code is `observability_invalid_batch`; store options take `homeDir`, `appRoot` and `exactSecrets`; job totals say when the backlog is truncated; start-up steps filter by role and launch; and a store that samples memory by itself is not sampled a second time.

- New entry `@jini-ai/observability/routes`. `mountObservabilityRoutes` gives the app's mount function one `ServerRoute` per read the reader has, plus a clear route and a browser measurement route when asked. The routes check no sign-in: the app's mount function checks each route's `access`.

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

- New entry `@jini-ai/observability/server`. `createObservabilityServer` opens the store through the passed opener (capture is `'metadata'` unless asked), refuses a store that applies another `errorText` than asked, samples the process's memory and processor use, saves event-loop freezes, and returns the recorder, reader, crash reporter, clear and close.

- Release observability resources when startup or error-text validation fails.

- A tool named `server/tool` is now exported under its name instead of none.

- After a hard kill the number of lost records cannot be known, and it is now said rather than left to look like none. `ObservabilityLosses` has an optional `note`, filled by the server module, and the saved error of a process that ended unexpectedly says that records it had not yet written are lost and are not counted.

- The overview shows an unknown count, not zero, while nothing is being recorded. A stored count of lost records that cannot be read is now shown as such (`ObservabilityLosses.inStoreUnread`), and the card of lost records says what its count leaves out.

- The observability page offers a version filter when the reader keeps launch records and more than one version ran in the time range. Every read is then asked for that version.

- Give reporters masked class names and standard error fields on failures and their linked errors. Leave custom fields out of the report.

- Query active failure groups directly for the overview. Show incomplete or failed reads with a retry action, and carry job failure-list truncation through to the page.

- Keep recording failures out of application work and count refused records.

- A template such as `password={pwd}` that a person types in chat is no longer masked. Only a bare name in braces with no digits, quoted or not, is left as written. `redactSecretShapes` takes `keepPlaceholders` for this and is strict without it, so logs, saved errors and exports mask it.

- Redaction now leaves `true`, `false`, `null`, `undefined`, a comparison, and the call a declared variable is set from as they are beside a name such as `password` or `token`, and no longer masks the first word of a sentence that follows a tool name ending that way.

- A quoted assignment such as `password="…"` is now masked in saved chat text, logs and exports. The quotes stay and the value is hidden, with double, single or JSON-escaped quotes. A value cut off before its closing quote is masked to the end of its line. Before, only an unquoted value was masked.

- A request span can carry its database work: how many calls and how long they took (`db.query_count`, `db.query_time_ms`). A host that measures them passes them when the request ends, or calls `markRequestDatabaseWork` with the tracking middleware. Slow requests and a trace's steps show "Database calls" and "Database time" when present, and the export sends the two numbers.

- The secret-only redaction now masks a value named in camel case (`dbPassword`, `clientSecret`, `refreshToken`), not only the label on its own or joined with `_` or `-`. Paging and tokenizer names such as `nextPageToken`, switch values, and code references stay readable.

- Clear trace history and prune large traces in bounded transactions, allowing the store to stop between batches. Deleted pages can be reused and incremental reclamation can return pages to the filesystem.

- `createStartupStepRecorder` (from `@jini-ai/observability/server`) saves an AI run's start-up stages under that run's trace; give it to the agent executor's `startupSpanSink`. `FinishedOperation` gains an optional `traceId`, which the SQLite trace port honors when there is no `traceparent`.

- Keep timing refusals specific by returning the file name and redacting details sent through the API and tools.

- The timings tool takes `minCount`, as the HTTP timings route does, so names recorded only a few times can be left out.

- Clearing the recorded history is declared as a `policy` approval, so a host whose approval policy asks for deletes asks once, with its own card. Without such a policy the executor still asks.

- Rank the slowest operations after filtering for groups with enough timing samples.

## 0.7.48

- The browser observability port now drops the oldest queued event when its queue is full, so the newest are kept, and `droppedCount()` reports how many were lost. Queued events are sent with `keepalive` when the page is hidden or unloaded; `dispose()` stops watching for that. A `true` from `reportError` means queued, and a later burst can still push that event out.

- Browser timings are now stored with the duration the page measured, not about 0 ms. Adds an optional `ObservabilityPort.recordFinished`, percentile and slowest-span reports over the SQLite trace file (`readTraceTimings`, `readSlowestTraces`, `trace-run.mjs --timings`), and two read-only assistant tools. `openDefaultLocalTrace` accepts `capture`. SQLite trace provider retention now trims the oldest rows of the whole file, not only those of its own app, scenario and commit, so an older commit can no longer force out the newest rows.

- `describeReportedError` now keeps a redacted tail of a failed program's stderr with its exit code and signal, and `ProgramFailure` carries `exitCode` and `signal`. A diagnostics export also redacts a log's tail before cutting it, so a secret split at the cut is no longer exported in part.

- Request spans join the trace named by a valid incoming `traceparent` header, and all-zero ids are rejected. `RequestTrackingOptions` takes an optional `traceparent`, and `traceIdsFromTraceparent` reads one. An incoming request is recorded even when its header says the caller did not sample it. The OpenTelemetry port now implements `recordFinished`, so finished work keeps its own start and end times and its named parent; its span ports take an optional `startTime` and `endTime`.

- Use the latest successful publish address for an origin when the publish history includes timestamps.

- Resolve live page checks within the recorded publish base path.

- Apply the site-relative path policy to redirects within a publish directory.

- Update HTML parsing and serialization to parse5 8.1.1.

- A `BEGIN PRIVATE KEY` line with no `END` line no longer masks everything after it. Only key-like content following the header is masked, so prose and code samples that mention the header keep their text. A block with an `END` line is masked as before.

- `createStreamingRedactor({ vendorKeys: true })` masks provider key shapes and private key blocks while still returning text during `push`, so a live reply can be cleaned of keys the host does not know. It can be combined with `exactSecrets`. `redactVendorKeys` is the batch form; the vendor key list now lives in core and `redactSecretShapes` uses it. For hosts: a run of 4096 or more key characters that contains a key prefix (for example a long base64 blob starting with `eyJ`) is masked live but not in the batch result; `maxHold` raises that limit.

- Timing reports, the slowest-span list and their examples now read the last 24 hours unless `since` is given (`since: 0` reads everything), use an index on span start times, and a report ranks at most the newest 200,000 rows, setting `truncated` when it left some out.

- The local trace can be emptied: `openAppTrace(...).clear({ before? })` removes all rows, or those from before a time, and returns the disk space while the app keeps writing. New assistant tool `observability_clear_trace`, which asks for approval before it runs; pass `clearTrace` to enable it.

## 0.7.47

- `readLogFileIncidents` reads the log tail back as parsed records, host fields included. A broken or half-written line is counted in `skipped` and never thrown.

- `@jini-ai/diagnostics/log-file` adds `createRotatingTextLogSink` for plain lines, with the same rotation, size limits and file permissions as the JSON sink. The JSON and incident sinks take `fields`, the host's own values, and store them redacted. `createPrivateKeyLineRedactor` is now also exported from `@jini-ai/core/redaction`.

## 0.7.45

- Restore facts that tool descriptions had lost: which tools accept a chat attachmentRef, that a missing observation is not evidence of absence, the failed-commit result shape, and how permanent deletion from Trash works.

## 0.7.44

- Restore everyday search words on the site evidence tool.

## 0.7.32

- Export `safeErrorSummary` for bounded, core-redacted summaries of thrown values and expose `redactedError` through both diagnostics entry points.

## 0.7.29

- Add the Node-only `@jini-ai/diagnostics/log-file` entry with a bounded log ring, a rotating redacted log file sink, a tail reader that spans rotated files, and one-call console log capture (#160).

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Align screenshot diagnostics with the desktop host.

- The Node `./web-evidence/page-body` entry gets `parse5` from Diagnostics dependencies.

# @jini-ai/diagnostics

## 0.7.6

### Changes

- Redact error events before export and isolate telemetry sink failures.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add page capture, live-URL inspection, DNS, server-log tools, and bounded redacted output retention.
- Skip undecodable tool-gap rows without consuming the result limit.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0

## 0.6.22

- Secret scrubbing: scheme names with no value are no longer treated as credentials; multi-word and prefixed labels are covered, Markdown code boundaries are kept.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.16

### Minor Changes

- Add a pure host-fact policy for outbound observability and require explicit export eligibility in
  Sentry and OpenTelemetry provider factory options. Denied runtimes retain local admission while
  Sentry events, spans, native crash uploads and OTLP trace/metric export stay off. Consent remains
  independent. Hosts must supply the policy decision; rebuild and replace installed provider artifacts.

  Migration: Hosts must now pass `exportEnabled: true` in provider factory options to permit export.

## 0.6.13

### Patch Changes

- 8395a5f: `combineObservabilityPorts`: a tracker whose `run()` throws (before or after its callback) or never calls it no longer blocks the application work or later scopes; the callback runs exactly once and its own result or error reaches the caller.
- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- 4c95673: Redact selected error codes before export, invalidate stale product-analytics consent approvals,
  and share platform-neutral privacy validation between product analytics and visitor ingestion. Async product-analytics consent now
  requires `consentRevision`: without it a promised approval is dropped (fail closed); synchronous
  consent is unchanged. `combineObservabilityPorts` now wraps a
  single enabled adapter too, so its throws never reach the caller.
- 0b413ae: PROTOTYPE (cloud/observability-1025, not for release): `ObservabilityPort` gains `trackOperation` (feature-level unit of work) and `reportError` (incident report, adapter-redacted). Breaking for hand-written port implementations: both methods are required. Noop stays zero-allocation; `combineObservabilityPorts` fans out to several enabled adapters (none → noop; one or more → each adapter isolated); `describeReportedError` gives error-tracker adapters a redacted, capped type/message/stack.
- 803a949: Observability vendor adapters as provider subpaths: `@jini-ai/diagnostics/observability/opentelemetry` (moved from the first host's core) and `@jini-ai/diagnostics/observability/sentry`, each returning `{ port, dispose }` with optional peer SDKs. Review fixes: attribute strings and `Error.name` redacted and capped; fan-out isolates each adapter's tracker creation and end; Sentry root operations start fresh traces and never call `NodeClient#init()` or channel injection. `withToolCallObservability` exports a fixed label for unregistered tool ids and adds `user.id` (pseudonymous principal).
- 63bacc5: OpenTelemetry and Sentry observability adapters moved out of `@jini-ai/diagnostics` into the `observability-opentelemetry` and `observability-sentry` provider plugins of `@jini-ai/provider-plugins`. Removed: the `@jini-ai/diagnostics/observability/opentelemetry` and `/observability/sentry` subpaths and every `@opentelemetry/*` / `@sentry/node` dev and optional peer dependency. The OTel plugin accepts any OTLP/HTTP endpoint plus generic request headers. Packages bundled into plugin artifacts now ship their LICENSE file.
- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [4c95673]
- Updated dependencies [6ecbdb2]
- Updated dependencies [af776cd]
- Updated dependencies [63bacc5]
- Updated dependencies [212cf50]
  - @jini-ai/core@0.6.13
  - @jini-ai/analytics@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Tool inputs apply a sole near-miss and declared input aliases; plugin-load outcomes are reported; `web_fetch` reads SVG/JS as text; `content_read` suggests its resource first; the browser falls back to system Chrome.
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.5.4 — 2026-10-22

- 2026-10-22: Security queue fixes, complexity refactors, coverage.

## 0.5.3 — 2026-10-15

- The public-page browser capture uses a fixed 1,000,000-char raw-HTML cap instead of `maxChars * 4` (0625844e), so a large style head no longer eats the readable-text budget; `maxChars` still caps the text.

## 0.5.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.5.0).

## 0.5.0 — 2026-10-05

### BREAKING (for hosts that implement the observability ports themselves)

- `ObservabilityPort` gains `trackDbQuery`, `trackOutboundCall` and `trackAgentRun`; `TraceSpanPort` gains `addEvent`, and `setStatus` takes an optional `description`; `TracerPort.startSpan` takes `kind: 'server' | 'client' | 'internal'` and an optional `{ parent }`. Ports built with `createObservabilityPort`/`createOtelObservabilityPort` or the no-op port need no change. `RequestTracker.run` is optional, so request trackers written before scoping still satisfy the port.

### Added

- DB, outbound and agent-run signals: `instrumentStorageKernel` (in place, via a Kysely capture plugin; no SQL text crosses the port), `trackHttpClient`, and `trackFetch` (one outbound span per call of any fetch-shaped function; identity for the no-op port). The OTel adapter redacts: outbound URLs keep scheme/host/port only, inbound targets drop the query and blank secret shapes, errors are exported by type only.
- `isNoopObservabilityPort` and shared frozen no-op trackers, so decorators skip wrapping when observability is off.
- New `./observability/node` entry with `createAsyncLocalSpanScope` (`SpanScopePort` on `AsyncLocalStorage`); without a span scope every span is a root.

### Fixed

- The OTel adapter's `trackRequest` records the `requestId` option as the `http.request.id` span attribute (it was ignored) and returns it on the tracker.
- Internal `@jini-ai/core` dependency is a caret range (`workspace:^`) instead of an exact pin.

## 0.4.0 — 2026-10-02

### BREAKING

- Observability clocks and conservative secret patterns come from core; evidence copy is neutral and adapters remain isolated.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- The OTel adapter's `trackRequest` now honors `{ requestId }`: the id is recorded as the `http.request.id` span attribute and returned on the tracker. It was previously dropped.
- **BREAKING:** Remove local `ClockPort`/`DiagnosticsClockPort`; all clocks use `Clock.nowMs()` from `@jini-ai/core/primitives`. Add core as a package dependency.
- Share the eleven byte-pinned credential patterns with core while retaining all redaction/scanner export names and diagnostics-specific policy. Bundle text and JSON redaction also mask standalone provider credential shapes; ordinary IDs, hashes and paths stay readable.
- Off-origin evidence copy now says "the inspected origin".

- **BREAKING:** All 12 existing root functions now take a required-argument object and, when applicable, a separate optional-settings object. Filesystem, clock, machine snapshot and archive creation use injected ports. `createNodeDiagnosticsPorts({})` supplies the Node/JSZip adapter. Previous positional signatures have no compatibility wrappers; export names and the package version remain unchanged.
- Complete publication metadata for `./redaction/secrets-only`, `./observability`, `./web-evidence`, `./web-evidence/playwright` and `./domain-dns`, with per-entry runtime declarations. The first three subpaths are universal; the root, browser adapter and DNS checks require Node. Existing exports are retained.
- Add current API migration documentation and package-wide source-neutrality and export/barrel contract tests. Application-key redaction rules, telemetry SDK adapters, authorization and transport policy remain caller-owned. The earlier integration step required no new dependency; shared kernel adoption above adds core.

- Add secret-only redaction, explicitly configured observability, bounded browser evidence with an optional Playwright subpath, and public DNS/TLS checks. New APIs use required-argument and optional-argument objects with injected ports; existing root exports and version stay unchanged.

## 0.1.2

### Patch Changes

- Add top-level `main`/`types` fields alongside the existing `exports` map. A consumer on
  TypeScript's classic `moduleResolution: "node"` (node10) — which ignores `package.json#exports`
  entirely — could not resolve this package's types at all (`TS2307: Cannot find module`) even
  after the previous exports-map fix restored `require()` at runtime; type resolution and runtime
  resolution are separate algorithms. Verified against a real external consumer (whose
  tsconfig uses this legacy resolution mode): adding these two fields, with its tsconfig completely
  unchanged, made the error disappear. Also fixes absolute-path `require()` (distinct from a bare
  specifier, which already worked) for the same reason — `main` was previously absent.

  Purely additive: every modern resolver (Node's own runtime `exports` resolution, TypeScript's
  `bundler`/`node16`/`nodenext`) prefers `exports` over `main`/`types` when both are present, so
  this changes nothing for a consumer already on a modern resolver.

## 0.1.1

### Patch Changes

- Add a `"default"` export condition to every published package's `exports` map — every one of
  them lacked it, which meant `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED` for any
  CommonJS consumer (found via a real external integration attempt; Node needs `require(esm)`
  support, i.e. Node >=22.12, for this to resolve).

  `@jini-ai/agent-runtime`:

  - **New**: `RuntimeBuildOptions.permissionMode` (`'bypass' | 'restricted'`) lets a caller opt a
    run OUT of the auto-approve-every-permission-prompt flag every def with one
    (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`) previously pushed
    unconditionally, with no way to turn it off. Omitting it keeps today's default (bypass)
    behavior unchanged.
  - **New**: `ClaudeStreamEvent`, `CopilotStreamEvent`, and `QoderEvent` are now real exported
    discriminated unions instead of `Record<string, unknown>` — a real external consumer guessed a
    nonexistent field name (`event.text` instead of the actual `event.delta`) against the old
    untyped sink and silently lost every streamed token with no compile or runtime error.
  - Fixed a doc/implementation mismatch in `claude-stream.ts`: the module doc claimed `tool_result`
    events carry `{ tool_use_id, content, is_error }`; the actual emitted shape is
    `{ toolUseId, content, isError }`.

  `@jini-ai/daemon`: `AgentExecutorRunInput.permissionMode` forwards the new
  `RuntimeBuildOptions.permissionMode` through to `buildArgs`, so a host can actually reach the new
  opt-out from the daemon's real run-input surface, not just from `@jini-ai/agent-runtime` in
  isolation.

  `@jini-ai/agentic`: `setAtPointer` no longer throws on a malformed (e.g. missing leading `/`)
  `updateDataModel` path — degrades to a no-op like its sibling `getAtPointer`, matching this
  package's own "a bad binding must not crash the renderer" contract. That path is agent-authored
  wire data with no error boundary above it in any host, so the uncaught throw could unmount an
  entire chat UI from ~40 bytes of malformed input.

  `@jini-ai/chat-react`: a local (client-resolved) A2UI button action is no longer a silent no-op —
  `A2uiSurfaceCard` now surfaces the resolved value. New `ExtEventErrorBoundary` confines a
  `kind: 'ext'` event group's renderer to its own card instead of letting a render/effect-phase
  throw from agent-controlled content unmount the whole chat root (there was no error boundary
  anywhere in this package or its hosts before this).
