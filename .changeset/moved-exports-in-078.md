---
"@jini-ai/admin": patch
"@jini-ai/chat": patch
"@jini-ai/core": patch
"@jini-ai/desktop-host": patch
"@jini-ai/ui": patch
---

### Moved/removed exports in 0.7.8

- `@jini-ai/admin/screens/voice-input/hooks/mic-button-view.hooks` → `@jini-ai/voice/react`.
- `@jini-ai/admin/screens/voice-input/hooks/mic-capture` → `@jini-ai/voice/browser`.
- `@jini-ai/admin/screens/voice-input/hooks/push-to-talk-state.hooks` → `@jini-ai/voice`.
- `@jini-ai/admin/screens/voice-input/hooks/space-hold-config` → `@jini-ai/voice`.
- `@jini-ai/admin/screens/voice-input/push-to-talk-mic-button.css` → `@jini-ai/voice/react/styles.css`.
- `@jini-ai/admin/screens/voice-input/voice-unavailability` → `@jini-ai/voice/react`.
- `@jini-ai/chat/react/features/voice-input/space-hold-rules` → `@jini-ai/voice`.
- `@jini-ai/core/contracts/speech-transcription` → `@jini-ai/voice`.
- `@jini-ai/desktop-host/shell/speech/mac-on-device-transcriber` → `@jini-ai/voice/macos`.
- `@jini-ai/desktop-host/shell/speech/speech-ipc` → `@jini-ai/voice/desktop` for IPC, `@jini-ai/voice/macos` for default transcription setup.
- `@jini-ai/desktop-host/speech` → `@jini-ai/voice/desktop` for host IPC and WAV encoding, `@jini-ai/voice/desktop/preload` for the bridge, and `@jini-ai/voice/macos` for transcription port setup.
- `@jini-ai/desktop-host/speech/macos` → `@jini-ai/voice/macos`.
- `@jini-ai/desktop-host/speech/macos/speech-helper.swift` → `@jini-ai/voice/macos/speech-helper.swift`.
- `@jini-ai/ui/html-editor` → `@jini-ai/canvas/html-editor`, with the concrete editor adapter at `@jini-ai/canvas/adapters/grapesjs`.
- Annotation canvas exports from `@jini-ai/ui/renderers`, including `AnnotationCanvas` and `useAnnotationCanvas`, moved to `@jini-ai/canvas/annotation-canvas`. The other renderer exports remain on `@jini-ai/ui/renderers`.
- `@jini-ai/ui/sketch-editor` → `@jini-ai/canvas/sketch-editor`. Import `realSketchEditorEngine` from `@jini-ai/canvas/adapters/excalidraw`.
