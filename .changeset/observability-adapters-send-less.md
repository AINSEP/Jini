---
'@jini-ai/provider-plugins': minor
'@jini-ai/observability': patch
'@jini-ai/core': patch
---

The Sentry and OpenTelemetry adapters now send less. This changes what current users receive:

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
