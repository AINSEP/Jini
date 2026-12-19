# Reporting failed runs

Use `FailureRecord` from `@jini-ai/core/redaction` in drivers and apps. The same exports are
available from `@jini-ai/core`. Keep the record on the error, event and saved message so
support can read the original cause after a reload.

| Field | Meaning |
| --- | --- |
| `code` | A typed error or provider code, otherwise a transport fallback such as `HTTP_429` or `AGENT_EXIT_7`. |
| `status` | HTTP status when observed. |
| `vendorMessage` | Up to the first 2,048 characters of the scrubbed message. |
| `stderrTail` | Up to the last 2,048 characters of scrubbed process output. |
| `exitCode`, `signal` | Observed process outcome. Zero is preserved. |
| `runId` | Run correlation ID supplied by the lifecycle or caller. |

Only `code` is required. A missing value stays absent. Use the code for classification
and `failureReason({ failure })` for an issue report. Render this text as plain text.

## Collect evidence at the source

```ts
import { failureError, failureReason, fromHttpResponse, fromThrown } from '@jini-ai/core/redaction';

async function requireSuccess(response: Response, apiKey: string) {
  if (response.ok) return response;
  const failure = await fromHttpResponse({ response }, { exactSecrets: [apiKey] });
  throw failureError({ message: 'Image request rejected', failure });
}
```

`fromHttpResponse` consumes the error body once, reading up to 16 KiB. It selects
provider fields such as `error.message`, `error_description` or `detail`, and accepts plain
text. A consumed, unreadable or unrecognized JSON body still yields status and code.
For a child process, use `fromChildExit({ exitCode, signal, stderrTail }, { runId })`.
For a caught value, `fromThrown` keeps an attached record, gives a typed wrapper's code
priority, and fills missing text from its message. Pass a fallback `code` in the options
when the operation has a more specific classification.

All three constructors strip terminal controls and apply the core redactor before the
field limits. Supply known credentials in `exactSecrets` at the source, especially when
a vendor echoes an unlabeled token. A pattern matcher cannot identify every secret or
private value. Review free text before sharing it publicly. Keep raw request bodies,
environment variables, stack traces and headers out of the record.

## Publish and display a failure

In a driver that owns the terminal transition, report the error before finishing the run.

```ts
const failure = fromThrown({ error }, { runId, exactSecrets: [apiKey] });
const message = failureReason({ failure });
await lifecycle.emit({ runId, input: { event: 'error', data: {
  message, failure, error: { code: failure.code, message },
} } });
await lifecycle.finish({ runId, status: 'failed', code: null, signal: null, resumable: false });
```

The daemon adds available process evidence to the last error when committing a failed
`end`. A child that exits without an error frame still gets a record. Read `run.failure`
and `run.reason` from the resulting status. A retained terminal event restores the same
information on restart. Resuming clears the previous attempt's terminal evidence.
Success and cancellation do not acquire failure records.

Chat saves the record on the status event and uses it in the terminal notice and the
admin failure card. Older events can still supply text. OAuth errors keep their public
message and retry policy. Access `error.failure` explicitly for scrubbed provider details,
which are excluded from automatic JSON serialization.

## Traces and retention

The standard daemon lifecycle records a local failure trace by default. Read
`lifecycle.readFailureTrace?.({ runId })?.error?.failure` while the failed run is retained.
This sink records only the terminal failure. Its counters cover no model turns. It sends
nothing to an external service and opens no database. A custom lifecycle may omit the reader.

A host can also pass `aiTrace: { sink }` to `composeJiniKernel`. Full capture includes
`run_finished.error.failure`. Metadata and off modes omit the record from that destination.
With the [SQLite trace plugin](../packages/provider-plugins/src/observability-sqlite-trace/README.md)
in its default full mode, look up the run with `readTraceTimeline({ db, by: { runId } })`.
The `run.failure` incident's `attributes` contain the record as JSON. Replaying the same
trace updates that incident. The configured trace file has its own retention policy.
