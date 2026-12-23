---
"@jini-ai/provider-plugins": minor
"@jini-ai/core": minor
---

The SQLite trace store records observability signals (run timing and retries, jobs, start-up steps, freezes,
page paints, resource samples) through `signals`, keeps grouping facts for errors, and reads them back with
`createTraceObservabilityReader` and on `timings`. A job is stuck after 15 minutes unless `jobStuckLimits`
says otherwise. The new tables are made on first use and the file stays at schema version 5.
