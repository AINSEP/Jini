---
'@jini-ai/provider-plugins': minor
'@jini-ai/diagnostics': minor
'@jini-ai/core': minor
---

The local trace can be emptied: `openAppTrace(...).clear({ before? })` removes all rows, or those
from before a time, and returns the disk space while the app keeps writing. New assistant tool
`observability_clear_trace`, which asks for approval before it runs; pass `clearTrace` to enable it.
