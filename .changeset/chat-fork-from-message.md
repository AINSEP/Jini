---
"@jini-ai/chat": patch
---

Add a host-wired "fork" action beside Copy on chat messages. `ChatPane` takes `onForkFromMessage({ messageId, sessionId })`; `MessageRow`/`MessageList` take `onFork({ messageId })`. The button is hidden when no handler is passed, before the conversation has an id, and while a run is in progress.
