---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

Refused export settings no longer stop the app: the host's `onFailure` receives `{ error }`, its own
throw is ignored, and the export status says what was refused (`refused`). The export form now says
that errors are sent with private details masked. The clear-data tool works again, and the
OpenTelemetry port entry can be imported from the published package.
