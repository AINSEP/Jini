# @jini-ai/voice

Voice owns the push-to-talk state machine, microphone capture, and desktop speech IPC. Hosts choose
whether voice input is available and where transcription runs. Nothing in the browser entries
selects a provider or sends audio over the network on its own.

| Import | Purpose |
| --- | --- |
| `@jini-ai/voice` | Framework-free capture and transcription contracts, push-to-talk state and indicators, and Space-hold rules (450 ms by default). |
| `@jini-ai/voice/react` | Mic control and hooks for capture, composer insertion, and Space-hold. Supply a `VoiceInputSource` or `null`. |
| `@jini-ai/voice/react/styles.css` | Opt-in mic styles, including live recording and reduced-motion presentation. |
| `@jini-ai/voice/browser` | Web Audio mono PCM capture for a `SpeechBridge`, or bounded MediaRecorder capture for a host-provided encoded-audio transcriber. |
| `@jini-ai/voice/desktop` | Trusted-sender IPC registration, the positional main-process adapter, and PCM-to-WAV encoding. |
| `@jini-ai/voice/desktop/preload` | Channel names and a narrow preload bridge. Bundle the host's preload and keep `electron` external. |
| `@jini-ai/voice/macos` | Lazy macOS-only port selection and the on-device recognizer. Availability probes do not request speech authorization. |
| `@jini-ai/voice/macos/speech-helper.swift` | Runtime Swift source. The Node binding stages ASAR-contained source in the writable, versioned helper cache before invoking `swiftc`. |
| `@jini-ai/voice/providers/elevenlabs` | Node-only catalog listing with injected HTTP, credentials and time. It does not transcribe or synthesize. |

React and Electron are optional peers. Only the React entry needs React, and only the native preload
binding needs Electron. The host owns its public bridge name, namespace, sender policy, strings,
and rollout flags. Pair a desktop `SpeechBridge` with `createPcmVoiceSource`; pair an explicit
browser transcription port with `createMediaRecorderVoiceSource`. The browser adapter sends the
actual recorded MIME type with the clip bytes. With no configured source, the mic reports
unavailability. Import the stylesheet explicitly where the mic is used, and provide the shared
Jini control theme tokens for its hover and recording states.

In Electron main, compose `buildDefaultTranscriptionPort({ platform, host })` with
`registerNativeSpeechIpc({ ipcMain, isTrustedSender, host, port })`. If bundling moves the Node
binding away from its sibling Swift file, pass `sourcePath` as the port factory's second-argument
override and point it to the packaged asset. In each host preload, call
`exposeNativeSpeechBridge({ globalName, channelNamespace })` with the same namespace as main.

The composer hook needs only a structural `insertText` handle. The owning composer bounds the
Space gesture to its own textarea. A quick tap still types a space, and the gesture never arms on
a nonempty draft or during IME composition.

## Host migration

| Host | Old → new |
| --- | --- |
| Tovu | In `apps/admin/src/components/AssistantDock/AssistantDock.tsx`, use the `/react` mic and composer hook. The dock kit binds `window.tovuVoice` to the `/browser` PCM source. Import `/react/styles.css` instead of the Admin mic CSS, and import the old Core speech contract from the Voice root. In main, replace `desktop-host/shell/speech/speech-ipc` with `/desktop` plus the `/macos` port factory. In both preloads, replace the `desktop-host/speech` bridge with `/desktop/preload`. Replace `desktop-host/speech/macos` and its Swift asset with `/macos` and `/macos/speech-helper.swift`. Keep the placeholder, flag, global lookup, wording, host policy, and file/import capabilities in Tovu. |
| Open Marketing | In `apps/studio/src/widgets/om-chat/assistant-dock.tsx`, replace `unavailableVoiceInput` with a bound `/react` button. Use the shared composer hook in `dock-composer.hooks.ts` or keep its compatible insertion callback. Bind a desktop bridge when one is registered, or an explicit browser transcription port. Neither is currently bound. Until then, pass `null` and show the disabled reason. |
| DIFM | In `apps/desktop/src/renderer/audio/record-audio.ts`, adopt the `/browser` MediaRecorder adapter with a thin conversion to DIFM's `AudioData` and `AudioBridge.transcribe`. There is no existing Jini voice import. Keep `ChatAudio`, shortcuts, Escape cancellation, provider/vault policy, the browser-local recognizer, and spoken-reply controls. |
| Jenzi | In `apps/admin/src/components/AssistantDock/AssistantDock.tsx`, switch the local mic and composer hook to `/react`, then use Voice capture, rules and styles when enabling the path. Adapt positional `transcribe(samples, sampleRate)` at the host edge if a real bridge becomes available. Keep the flag off while the desktop lacks a speech preload and leave the separate `apps/shell` no-op binding alone. |

These moves have no compatibility shims. Publish and verify the matching Jini release set before
migrating host pins. Upgrade Tovu's pins and change its imports together. OpenAI speech synthesis
and ElevenLabs TTS/SFX remain in Integrations' guarded media dispatch.
