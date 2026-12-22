---
"@jini-ai/desktop-host": patch
---

`createFileLogger` now creates the log folder and reports the first failed write, with its error code, through diagnostics or the console.
