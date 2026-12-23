---
'@jini-ai/core': minor
'@jini-ai/diagnostics': minor
'@jini-ai/http-kit': patch
'@jini-ai/provider-plugins': minor
---

Browser timings are now stored with the duration the page measured, not about 0 ms. Adds an optional
`ObservabilityPort.recordFinished`, percentile and slowest-span reports over the SQLite trace file
(`readTraceTimings`, `readSlowestTraces`, `trace-run.mjs --timings`), and two read-only assistant
tools. `openDefaultLocalTrace` accepts `capture`.

SQLite trace provider retention now trims the oldest rows of the whole file, not only those of its own
app, scenario and commit, so an older commit can no longer force out the newest rows.
