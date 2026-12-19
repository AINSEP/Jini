# @jini-ai/voice

Voice owns the push-to-talk state machine and browser microphone capture. Hosts choose
whether voice input is available and where transcription runs. Web Audio and MediaRecorder hand audio to the host-selected transcriber. The opt-in Web Speech adapter uses the browser-selected speech service, which may process audio remotely.

| Import | Purpose |
| --- | --- |
| `@jini-ai/voice` | Framework-free capture and transcription contracts, `voiceCaptureFailureCopy`, push-to-talk state and indicators, and Space-hold rules (450 ms by default). |
| `@jini-ai/voice/react` | Mic control, `microphoneFailure`, and hooks for capture, composer insertion, and Space-hold. Supply a `VoiceInputSource` or `null`. |
| `@jini-ai/voice/react/styles.css` | Opt-in mic styles, including live recording and reduced-motion presentation. |
| `@jini-ai/voice/browser` | Web Audio mono PCM capture for a `SpeechBridge`, or bounded MediaRecorder capture for a host-provided encoded-audio transcriber. Use `createWebSpeechVoiceSource()` to opt in to browser-managed recognition. |
| `@jini-ai/voice/desktop` | Deprecated. Channel names, trusted-sender IPC registration, the positional main-process adapter, and PCM-to-WAV encoding. This entry can be imported in plain Node. |
| `@jini-ai/voice/desktop/preload` | Deprecated. Channel names and a narrow preload bridge. Bundle the host's preload, keep `electron` external, and run it in Electron rather than standalone Node. |
| `@jini-ai/voice/macos` | Deprecated. Lazy macOS-only port selection and the on-device recognizer. Availability probes do not request speech authorization. |
| `@jini-ai/voice/macos/speech-helper.swift` | Deprecated. Runtime Swift source. The Node binding stages ASAR-contained source in the writable, source-hashed helper cache before invoking `swiftc`. |
| `@jini-ai/voice/providers/elevenlabs` | Node-only catalog listing with injected HTTP, credentials and time. It does not transcribe or synthesize. |

React and Electron are optional peers. Only the React entry needs React, and only the native preload
binding needs Electron (43.8.1 or newer). The preload export retains the standard import fallback for bundlers that do
not set the `electron` condition. The host owns its public bridge name, namespace, sender policy, strings,
and rollout flags. Pair a desktop `SpeechBridge` with `createPcmVoiceSource`; pair an explicit
browser transcription port with `createMediaRecorderVoiceSource`. The browser adapter sends the
actual recorded MIME type with the clip bytes. Memoize the source (for example, with `useMemo`
keyed by the bridge) so rendering does not cancel a hold. With no configured source, the mic reports
unavailability. Import the stylesheet explicitly where the mic is used, and provide the shared
Jini control theme tokens for its hover and recording states.

In Electron main, use [the macOS package](../voice-macos/README.md) to compose `buildDefaultTranscriptionPort({ platform, host })` with
`registerNativeSpeechIpc({ ipcMain, isTrustedSender, host, port })`. If bundling moves the Node
binding away from its sibling Swift file, pass `sourcePath` as the port factory's second-argument
override and point it to the packaged asset. In each host preload, call
`exposeNativeSpeechBridge({ globalName, channelNamespace })` with the same namespace as main.
Set `binaryPath` to a nominal helper path in a writable directory outside ASAR. The port inserts
a Swift source hash directory before the executable filename, including when `binaryPath` is overridden.

The composer hook needs only a structural `insertText` handle. The owning composer bounds the
Space gesture to its own textarea. A quick tap still types a space, and the gesture never arms on
a nonempty draft or during IME composition.

## Host migration

- Use `/react` for the mic and composer hook, and import `/react/styles.css`. Keep composer
  insertion, shortcuts, feature flags, and user-facing strings in the host.
- Import the speech bridge contract from the Voice root. Bind `/browser` capture to an existing
  desktop bridge or an explicit browser transcription port. Pass `null` and show the disabled
  reason when neither is configured.
- In desktop main, use `@jini-ai/voice-macos/desktop` for speech IPC and `@jini-ai/voice-macos` for the on-device port. Use its `/speech-helper.swift` asset and `/desktop/preload` bridge. Keep the sender policy, bridge name,
  and other preload capabilities in the host.

The core `/macos`, `/macos/speech-helper.swift`, `/desktop` and `/desktop/preload` exports are deprecated and available for one release. OpenAI speech synthesis and ElevenLabs TTS/SFX remain
in Integrations' guarded media dispatch.

## Platform packages

Install `@jini-ai/voice` and the adapter the app uses. macOS hosts use
`@jini-ai/voice-macos` and apps with a local Whisper installation use
`@jini-ai/voice-whisper`. The `voice-windows`, `voice-ios`, and `voice-android`
packages expose placeholder adapters with a typed unsupported error.

## Provider conformance

Import `assertTranscriptionFixture` from `@jini-ai/voice/testing`. Pass your
`TranscriptionPort` and `{ wavBuffer, expectedText }`, with bytes read from a WAV
and an exact expected transcript. The helper rejects on unavailability, a
transcript mismatch, or invalid timing. It can run in an app test or CI without
opening a microphone. The repository suite uses a 100 ms, 440 Hz mono PCM tone
and a byte-checking fake provider to verify the pipeline. Use a speech fixture
with your real provider to check recognition.
