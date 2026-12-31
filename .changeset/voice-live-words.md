---
"@jini-ai/voice": minor
---

Show live words while the key is held in a Mac app: the speech helper gains a `stream` command, `TranscriptionPort` and `SpeechBridge` gain an optional `openStream`, and `createPcmVoiceSource` previews the partial words. The finished-recording path remains the fallback.

The speech helper keeps everything said before a pause, in live and finished recordings, instead of only the words after the last one.
