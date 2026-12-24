---
"@jini-ai/core": patch
"@jini-ai/observability": patch
---

An error's name is now checked wherever it is written, including the first line of a stack and the labels of
causes: only a name that looks like one from code is written, and `Error` otherwise.
