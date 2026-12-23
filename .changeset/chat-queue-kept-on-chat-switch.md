---
'@jini-ai/chat': patch
'@jini-ai/admin': patch
---

A message queued behind a running reply is no longer lost when you switch chats and come back, even without a queue storage port. A message whose attachment was still uploading comes back held until the file is added again. Hosts that remount `ChatPane` per chat pass `queueMemory` (created with `createChatQueueMemory`; `useAssistantChats` and `useStoredConversations` return one).
