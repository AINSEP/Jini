---
"@jini-ai/daemon": patch
"@jini-ai/mcp": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/server": patch
"@jini-ai/chat": patch
---

Local owner chats now keep eligible Claude sessions between turns by default. AssistantHost supplies conversation identity and releases sessions on deletion or shutdown. Durable launch callbacks receive trusted chat identity. Hosted services must set `liveChats.multiPrincipal: true` to disable reuse and the local mailbox before the first turn.
