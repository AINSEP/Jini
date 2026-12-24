---
"@jini-ai/agent-runtime": patch
---

Keep the main reply's context measurement separate from interleaved subagent calls so that large child contexts cannot trigger a long-chat notice for the parent.
