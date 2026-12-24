---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

A large tool result no longer holds the host while it is masked for the saved event: the event loop
gets a turn about every 20 ms, with the same masked output. `@jini-ai/core` adds
`redactValueInTurns` and `redactSecretsInTurns`. The caller supplies their `turn`, so core holds no timer.
