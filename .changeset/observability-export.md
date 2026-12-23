---
'@jini-ai/observability': minor
'@jini-ai/core': minor
---

`createObservabilityServer` can send what it records to an outside service. It is off until the app
passes an `exporter` and `exportSettings` that turn it on, with secrets read through
`resolveCredential`. What is sent is built from closed field lists: spans, measurements and errors
without message text or cost, and model, tool names and token counts only as `aiFields` allows. An
address holding a user name, password, query string or fragment is refused. The server gains
`exportStatus()` and `applyExportSettings()`. `ObservabilityStoreOptions` gains `onCrashImported`.
