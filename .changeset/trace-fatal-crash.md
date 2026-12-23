---
"@jini-ai/provider-plugins": patch
---

The SQLite trace saves a crash before the process ends: `fatal.reportFatal` on `openDefaultLocalTrace`,
`openAppTrace` and `createSqliteTraceStore` writes a masked record beside the trace file, which the next open imports
into the `errors` table and a new `crashes` table. `appRoot` keeps code locations relative to the application.
`clear` and retention cover saved crashes too. The file's schema version is unchanged.
