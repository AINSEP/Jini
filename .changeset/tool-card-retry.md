---
"@jini-ai/chat": patch
---

`ChatPane`, `MessageList` and `MessageRow` take an optional `onRetryToolCall`; with it, a failed
tool card shows a Retry button once the run has stopped. Without it nothing changes.
