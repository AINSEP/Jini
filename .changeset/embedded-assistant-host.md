---
"@jini-ai/daemon": minor
"@jini-ai/registry": minor
"@jini-ai/server": patch
---

Expose an embedded assistant host and a durable JSON conversation-store adapter. Apps inject their run policy, native runtime, listener and storage while the daemon owns execution, the run-bound tool bridge and shutdown. The registry catalog builder now has an in-memory backend, and the standalone server reuses the same daemon run services without changing its public API.
