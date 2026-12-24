## 0.7.51

- New package `@jini-ai/observability`, holding everything that was in `@jini-ai/diagnostics`. `@jini-ai/diagnostics` is deprecated: every released entry still exists and forwards to the new package, so installed hosts keep working. Runtime behaviour, tool names, error codes and stored data are unchanged. Change imports as follows. | Old | New | |---|---| | `@jini-ai/diagnostics` | `@jini-ai/observability/support-bundle` | | `@jini-ai/diagnostics/observability` | `@jini-ai/observability` | | `@jini-ai/diagnostics/observability/<name>` | `@jini-ai/observability/<name>` | | `@jini-ai/diagnostics/<name>` (any other) | `@jini-ai/observability/<name>` |

## 0.7.50

- Clearing the trace history asks once. `observability_clear_trace` now declares `confirmation: 'policy'`, and `applyApprovalPolicy` leaves `requiresConfirmation` off a `'policy'` tool when the host asks for its declared class, so its card replaces the executor's gate.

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

Releases up to 0.7.48 are recorded in
[the observability changelog](https://github.com/AINSEP/Jini/blob/main/packages/observability/CHANGELOG.md).
