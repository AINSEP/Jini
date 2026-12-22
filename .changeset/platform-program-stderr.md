---
"@jini-ai/platform": patch
---

A rejected `runProgram` now exposes the last 8 KiB of the program's stderr as `stderr` on the original promise. The rejection reason is unchanged.
