---
"@jini-ai/voice": minor
---

A microphone that never opens now ends the hold after 15 seconds (`startTimeoutMs`) with the failure
code `microphone-start-timeout`, not counting an unanswered permission question. A microphone that
opens too late is cancelled at once.
