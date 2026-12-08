---
"@jini-ai/admin": patch
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

Use the shared reply-length choices from `@jini-ai/core/contracts/agents/reply-length` in the assistant dock and native runner. Hosts can pass `replyLength` to `AgentExecutor.run` for native Claude and Codex runs with an explicit `systemPromptOverlay`. Those runs default to Short. Bare kernel launches, prompt augmenters, and other runtimes do not receive reply-length guidance.

Short asks for a few sentences and one clear next step, Normal gives balanced guidance, and Detailed asks for a full explanation.
