---
"@jini-ai/office": minor
---

`@jini-ai/office/pdf/signing` adds `createAsyncPdfSigning`, for hosts whose database is asynchronous. It works over a store port scoped by workspace, keeps each person's saved signature private, and publishes each signed copy once even when a request is retried. `createPdfSigningPort` accepts either service. The SQLite signing store is unchanged.

The PDF commands in `@jini-ai/office/pdf/tools` accept either signing service, a `PdfToolLibrary` whose reads may be asynchronous, and an access check that may return a promise, which they await. Register one set of commands for each signing scope. A check that returns a promise is now refused by the SQLite signing service and library at the points inside a write where they cannot wait for it.


Command handlers and approval text that were synchronous now return promises. A host that runs commands through `runPdfCommand` or `bindPdfToolCommands` needs no change; one that calls a definition directly must await it.
