---
'@jini-ai/observability': minor
'@jini-ai/core': minor
---

`createObservabilityServer` can send what it records to an outside service. It is off until the app
passes an `exporter` and `exportSettings` that turn it on, with secrets read through
`resolveCredential`. What is sent is built from closed field lists: spans, measurements and errors, and model, tool names
and token counts only as `aiFields` allows. An error goes with its message and stack, with keys,
emails, phone numbers and home folders masked, unless the app saves no error text
(`errorText: 'off'`). Prompts, replies and cost are never sent (the Langfuse adapter, a separate
choice, is the exception). A library that quotes user input
inside its own error message would still have that input sent. An address holding a user name,
password, query string or fragment is refused, as is `http://` to any other computer, a header that
holds a value outside a short list of harmless names, and a secret's name that looks like the secret.
The server gains `exportStatus()` and `applyExportSettings()`. `ObservabilityStoreOptions` gains
`onCrashImported` and `processRole`.
