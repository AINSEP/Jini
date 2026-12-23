---
"@jini-ai/provider-plugins": minor
---

`openAppTrace` and `openDefaultLocalTrace` return `timings`, a reader that uses the writer's own SQLite
library. `TraceTimingSource` accepts `open` so other hosts can do the same. Reading a trace with `node:sqlite`
in a process that writes it with `better-sqlite3` could drop the writer's file locks: use `trace.timings`
there instead of `createTraceTimingsReader({ path })`.
