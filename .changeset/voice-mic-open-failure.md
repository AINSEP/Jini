---
"@jini-ai/voice": patch
---

Push-to-talk now logs a microphone that fails to open (the failure class only, never its message),
and `usePushToTalk` returns a new `micFailure` field: `permission-denied` or `open-failed`.
