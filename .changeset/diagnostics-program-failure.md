---
'@jini-ai/diagnostics': minor
'@jini-ai/platform': minor
---

`describeReportedError` now keeps a redacted tail of a failed program's stderr with its exit code and
signal, and `ProgramFailure` carries `exitCode` and `signal`. A diagnostics export also redacts a
log's tail before cutting it, so a secret split at the cut is no longer exported in part.
