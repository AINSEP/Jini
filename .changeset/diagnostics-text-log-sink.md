---
"@jini-ai/diagnostics": minor
"@jini-ai/core": minor
---

`@jini-ai/diagnostics/log-file` adds `createRotatingTextLogSink` for plain lines, with the same rotation, size limits and file permissions as the JSON sink. The JSON and incident sinks take `fields`, the host's own values, and store them redacted. `createPrivateKeyLineRedactor` is now also exported from `@jini-ai/core/redaction`.
