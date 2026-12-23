---
"@jini-ai/provider-plugins": patch
---

The SQLite trace saves a crash before the process ends: `fatal.reportFatal` on `openDefaultLocalTrace`,
`openAppTrace`, `openSqliteTrace`, both provider factories and `createSqliteTraceStore` writes a masked record beside the trace file, which the next open imports
into the `errors` table and a new `crashes` table. `appRoot` keeps code locations relative to the application.
`openSqliteTrace` also takes `launch`, `homeDir` and `appRoot`, and the factories take `appRoot`.
`clear` and retention cover saved crashes too. The file's schema version is unchanged.
