---
"@jini-ai/chat": patch
---

A tool call that failed because the page was not connected now shows one plain sentence in the chat instead of the model-facing `frontend_disconnected (retryable)` text. The model and the copied diagnostic keep the original.
