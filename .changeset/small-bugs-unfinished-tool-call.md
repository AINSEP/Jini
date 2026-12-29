---
"@jini-ai/chat": patch
---

A tool call with no result is no longer reported as done after a successful run. Once the run has ended it reads as interrupted, and `deriveToolStatus` returns `error` for it.
