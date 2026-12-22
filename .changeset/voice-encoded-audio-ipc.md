---
"@jini-ai/voice": minor
---

Encoded recordings can cross desktop IPC: `registerEncodedAudioIpc` (main) keeps the renderer's provider choice and aborts when the window or app closes, `exposeNativeEncodedAudioBridge` covers the preload, and `createBridgeTranscriber` adapts the bridge to the recorder.
