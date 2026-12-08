---
"@jini-ai/admin": patch
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

Use the shared reply-length choices from `@jini-ai/core/contracts/agents/reply-length` in the assistant dock and native runner. Hosts can pass `replyLength` to `AgentExecutor.run`. Native Claude and Codex default to Short for a host-supplied system overlay. Bare kernel launches keep the host's arguments unchanged unless reply length is explicitly selected.

Short asks for a few sentences and one clear next step, Normal gives balanced guidance, and Detailed asks for a full explanation.
