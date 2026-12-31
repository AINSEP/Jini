---
"@jini-ai/voice": patch
---

The wait for a transcript now grows with the recording (the macOS helper: 30 to 300 seconds; the controls wait 20 seconds longer), and the helper returns the words already recognized when it does run out. Apps that ship a prebuilt helper get this after rebuilding it.
