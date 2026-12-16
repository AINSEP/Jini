---
"@jini-ai/daemon": minor
"@jini-ai/mcp": minor
"@jini-ai/agent-runtime": minor
"@jini-ai/server": minor
"@jini-ai/chat": minor
---

Local owner chats now keep eligible Claude sessions between turns by default. AssistantHost supplies conversation identity and releases sessions on deletion or shutdown. Durable launch callbacks receive trusted chat identity. Hosted services must set `liveChats.multiPrincipal: true` to disable reuse and the local mailbox before the first turn.
