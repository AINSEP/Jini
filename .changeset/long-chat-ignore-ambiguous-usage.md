---
"@jini-ai/chat": patch
"@jini-ai/daemon": patch
"@jini-ai/protocol": patch
---

Only use an input count for the long-chat notice when it measures a single call. Older saved counts with unspecified scope no longer trigger false notices.
