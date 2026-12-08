---
"@jini-ai/admin": patch
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

Use the shared reply-length choices from `@jini-ai/core/contracts/agents` in the assistant dock and native runner. Hosts can pass `replyLength` to `AgentExecutor.run`, and native Claude and Codex default to Short regardless of which host supplies the system instructions.
