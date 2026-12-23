---
'@jini-ai/core': patch
'@jini-ai/daemon': patch
---

Run traces: a tool call made through a CLI bridge is counted once, the default session id no longer holds a structured launch ref (which can contain the user message), and a delegated tool failure records one incident, not two.
