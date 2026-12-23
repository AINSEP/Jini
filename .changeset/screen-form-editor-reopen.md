---
"@jini-ai/admin": patch
---

A form editor opened again over a cached read no longer stays on "Loading form…". The read tag was an empty object, which the query cache treats as unchanged, so the fresh result kept the previous editor's tag and was never applied.
