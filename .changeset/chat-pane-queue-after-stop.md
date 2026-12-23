---
"@jini-ai/chat": patch
---

A message submitted while a host's `conversation.cancelAndWait()` is still waiting for the server is now sent once the reply stops, instead of waiting behind "Continue queue". Messages queued before the stop stay held, and hold everything queued after them.
