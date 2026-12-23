---
'@jini-ai/chat': patch
---

A queued message or draft restored from storage, and a retried message, no longer claims that its command was typed or that all its text is the person's own. Only live input sets `leadingCommandTyped` and `allTextOwn`.
