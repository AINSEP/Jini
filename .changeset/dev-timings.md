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
