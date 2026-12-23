---
'@jini-ai/provider-plugins': minor
'@jini-ai/observability': patch
---

The Sentry and OpenTelemetry adapters now send less. This changes what current users receive:

- Sentry: no error message. An error arrives as its type, its code and source file positions. An issue grouped or searched by message text will no longer be.
- Sentry: native crash upload (`crashUpload`) is no longer offered, because a minidump holds process memory.
- Both: only a fixed list of attribute names is sent, on errors, spans and metric labels. A host's own attribute names are dropped.
- Both: a value that does not look like a name from code is left out; an operation then shows as `operation` and an error type as `Error`.
- Both: provider, model and tool names are sent only when the host passes them in the new `aiFields` factory option. Token counts likewise.
- OpenTelemetry: no cost and no conversation id.

The self-test error (`observability_send_test_error`) therefore arrives in Sentry without its message; find it by the operation `telemetry.test`.

Langfuse is unchanged and is a separate choice: with full capture it sends prompts and replies.
