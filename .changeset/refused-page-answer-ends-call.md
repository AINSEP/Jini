---
"@jini-ai/chat": patch
---

When the daemon refuses a page answer with HTTP 403, the browser bridge now closes that attachment and opens a fresh one, so the waiting tool call ends at once instead of running to its deadline.
