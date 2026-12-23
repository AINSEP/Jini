---
'@jini-ai/agent-runtime': patch
---

An Ollama reply that requests tools but whose stream ends before the `done: true` record no longer runs or publishes those tool calls. The turn reports an error instead.
