---
'@jini-ai/protocol': patch
'@jini-ai/core': patch
'@jini-ai/agent-runtime': patch
'@jini-ai/daemon': patch
'@jini-ai/chat': patch
---

The long-chat notice and the context warning no longer read a reply's summed input count as the size of the chat. They use the last model call's size where the agent reports it (Claude, live Codex) and stay quiet where it does not. Token totals and costs are unchanged.
