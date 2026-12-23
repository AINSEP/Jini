---
"@jini-ai/daemon": patch
---

When a chat's live agent process does not start, the message now runs as a one-shot process, with a status line giving the reason, instead of failing. Hosts still on the deprecated warm-chat option keep the old failure.
