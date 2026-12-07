---
"@jini-ai/voice": minor
"@jini-ai/core": minor
"@jini-ai/admin": minor
"@jini-ai/chat": minor
"@jini-ai/desktop-host": minor
"@jini-ai/agent-runtime": minor
---

Consolidate voice capture, push-to-talk, speech IPC, and on-device macOS recognition in
`@jini-ai/voice`. The Core speech contract, Admin voice helpers and CSS, Chat Space rules,
Desktop Host speech subpaths, and Agent Runtime's ElevenLabs voice-catalog exports move without
compatibility shims. The catalog's `createElevenLabsVoiceClient` is now at
`@jini-ai/voice/providers/elevenlabs`. OpenAI synthesis and ElevenLabs TTS/SFX stay in Integrations.

| Host | Migration |
| --- | --- |
| Tovu | In `AssistantDock.tsx`, use `/react` for mic and composer hooks, bind `window.tovuVoice` through the `/browser` PCM source, and import `/react/styles.css`. Use the Voice root for the old Core speech contract, `/desktop` with the `/macos` port factory in main, and `/desktop/preload` in both preloads. Use `/macos` and `/macos/speech-helper.swift` for the recognizer and its asset. Keep the host flags, notices, globals, and other preload capabilities. |
| Open Marketing | In `assistant-dock.tsx`, replace `unavailableVoiceInput` with the `/react` control, keeping or reusing the composer insertion callback. Bind a desktop bridge or an explicitly supplied browser transcription port. Until one exists, show the disabled reason. |
| DIFM | In `record-audio.ts`, use the `/browser` MediaRecorder adapter behind a thin conversion to `AudioData` and `AudioBridge.transcribe`. Keep DIFM's controller, shortcuts, cancellation, provider policy, local recognizer and spoken replies. |
| Jenzi | Move the mic and composer hook in `AssistantDock.tsx` to `/react` and use Voice capture, rules and CSS when enabling the feature. Adapt positional transcription at the edge if a real bridge exists. Keep the flag off and leave the shell no-op alone. |

Verify the packed release set before migrating the hosts. Update Tovu's pins and callers together.
