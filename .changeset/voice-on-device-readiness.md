---
"@jini-ai/voice": minor
---

On-device browser speech installs its language pack on the first gesture, has a readable and subscribable readiness state, says when the pack is missing instead of "language not available", and reports unsupported in headless Chromium instead of crashing it. Dictation restarts when the browser ends a session during a hold, and keeps the words if it cannot.
