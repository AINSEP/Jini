---
"@jini-ai/voice": patch
---

Cancelling or releasing a browser PCM hold while microphone permission is pending rejects the cancelled start when permission settles. Late-granted tracks are stopped without opening an audio graph, and frames queued before recording stops are ignored.
