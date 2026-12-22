---
"@jini-ai/agent-runtime": patch
---

A pinned model or alias now launches unchanged when the CLI's live model list cannot be fetched, so the CLI
decides whether to accept it instead of the run failing with `AGENT_MODEL_UNRESOLVED`.
