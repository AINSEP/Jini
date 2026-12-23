---
"@jini-ai/agent-runtime": patch
"@jini-ai/protocol": patch
"@jini-ai/daemon": patch
---

A failed Claude result now reaches the host as an `error` event with the CLI's own text, so a spent
plan limit no longer shows only as an exit code. When the CLI says when the limit resets, the run's
error payload carries it as `resetsAtMs` (epoch milliseconds).
