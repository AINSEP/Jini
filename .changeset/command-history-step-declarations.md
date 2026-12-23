---
"@jini-ai/core": patch
---

`CommandHistoryStep` no longer refers to an unexported interface, so an app that exports a function returning it can emit declaration files.
