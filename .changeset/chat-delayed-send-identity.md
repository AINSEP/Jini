---
'@jini-ai/chat': patch
---

A send that starts after you switched chats can no longer take the other chat's identity. The run keeps the conversation it was composed in, a send whose run context names a different conversation is refused before anything is dispatched, and `ensureConversationId` from a superseded pane resolves `null`.
