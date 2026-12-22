---
"@jini-ai/chat": minor
---

A failed chat save is now visible to the host. `persistUserTurn` resolves with `saved` or the failure's reason and code (it still never rejects), `useAssistantChats` takes `onMessageSave` to hear every save including later retries, and `ChatPane` and `MessageList` take `messageNotices` to show a short notice under a user message.
