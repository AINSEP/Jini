---
"@jini-ai/voice": patch
---

When browser speech recognition ends before it ever started, report `microphone-did-not-start` and
point at the microphone, instead of `empty-recording`.
