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

Use `/react` for mic and composer controls, `/react/styles.css` for mic styles, and the Voice root
for speech contracts. Bind `/browser` to a host-supplied desktop bridge or transcription port, or
pass `null` until one is available. Use `/desktop` for main-process IPC, `/macos` for the optional
on-device port and helper asset, and `/desktop/preload` for the preload bridge. Keep composer
insertion, feature flags, sender policy, and other capabilities in the host. Verify the packed
release set and update host pins and callers together.
