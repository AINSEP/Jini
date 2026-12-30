---
"@jini-ai/admin": patch
"@jini-ai/chat": patch
---

A host that can announce conversation changes (`refreshSignal.subscribe`, or `subscribeMessages` on the admin chats port) now replaces the five-second idle reload of the open chat.
