## 0.7.70

- Avoid repeating preview words when punctuation is typed during dictation.

- Release the microphone even when stopping live recognition fails.

- Close the live words response when the server returns no stream. Remove HTTP disconnect listeners when a live recording ends.

- Show the reason a hold failed in a note above the composer. Show microphone start failures in the existing tooltip while retaining the host notice for assistive technology.

## 0.7.68

- The microphone's recording dot shows whole. The composer no longer clips the mic button the way it clips a long label in the same footer slot, and the dot has a ring in the recording colour so it stays visible on light and dark surfaces.

- Say why a transcription failed, and what to do, for each reason the macOS speech helper names, over the speech IPC and on the mic control.

- Add `installFakeSpeechRecognition` and `FAKE_SPEECH_RECOGNITION_SCRIPT` to `@jini-ai/voice/testing`: a fake browser recognizer that can be installed into a running page.

- Export `createComposerPreview` from `@jini-ai/voice/react`, and let `PushToTalkMicButton` take a host-owned `controller`.

- Show live words while the key is held in a Mac app: the speech helper gains a `stream` command, `TranscriptionPort` and `SpeechBridge` gain an optional `openStream`, and `createPcmVoiceSource` previews the partial words. The finished-recording path remains the fallback. The speech helper keeps everything said before a pause, in live and finished recordings, instead of only the words after the last one.

- The wait for a transcript now grows with the recording (the macOS helper: 30 to 300 seconds; the controls wait 20 seconds longer), and the helper returns the words already recognized when it does run out. Apps that ship a prebuilt helper get this after rebuilding it.

- On-device browser speech installs its language pack on the first gesture, has a readable and subscribable readiness state, says when the pack is missing instead of "language not available", and reports unsupported in headless Chromium instead of crashing it. Dictation restarts when the browser ends a session during a hold, and keeps the words if it cannot.

- Add `prepare()` and `readiness()` to the macOS transcription port so a host can compile the helper at start, and a `wordMatch` option to `assertTranscriptionFixture`.

- Count a speech recognition permission that has not been asked for as available, so the first recording asks for it. Availability then carries `permission: "not-determined"`.

- Give the Web Speech `network` and `audio-capture` errors their own codes and messages.

## 0.7.66

- `onHoldTiming` on `usePushToTalk` and `PushToTalkMicButton` reports each hold's press-to-engage and engage-to-recording durations with an outcome code.

- While a hold lasts, `PushToTalkMicButton` shows the words heard so far in the composer textarea and leaves one final copy. `PushToTalkCapture.start` takes an optional `onPreview`, the Web Speech sources call it and now keep words that were still interim at release, and `createFakeVoiceSource` accepts scripted `previews`.

- A microphone that never opens now ends the hold after 15 seconds (`startTimeoutMs`) with the failure code `microphone-start-timeout`, not counting an unanswered permission question. A microphone that opens too late is cancelled at once.

- The macOS port accepts `prebuiltBinaryPath`, and `jini-voice-build-speech-helper` (or `buildUniversalSpeechHelper`) builds the universal helper an app signs and ships.

- When browser speech recognition ends before it ever started, report `microphone-did-not-start` and point at the microphone, instead of `empty-recording`.

- `useSpaceHoldToTalk` and `PushToTalkMicButton` accept `holdMs`. The default hold drops from 450 ms to 300 ms.

- Any other key pressed while a Space hold is still arming, arrows, Backspace and modifiers included, now cancels the hold.

- Holding Space now dictates when the composer already has text. A quick tap still types one space; a hold puts the draft and selection back as they were and appends the transcript.

- `@jini-ai/voice/testing` adds `createFakeVoiceSource` and `performSpaceHold`.

## 0.7.65

- Update the workspace Electron runtime to 45.8.2 and require that version or a compatible newer version for the optional desktop adapters.

## 0.7.64

- A Space or Enter hold started just as the mic button becomes available is no longer cancelled right away.

## 0.7.58

- Prefer a local speech playback voice that matches the browser language when no voice is selected.

- Report browser microphone permission and on-device recognition language errors with specific codes.

## 0.7.55

- Distinguish browser speech recognition permission and language failures. Prefer a local playback voice that matches the browser language when the caller leaves the voice unset.

## 0.7.49

- Cancel an active hold-to-talk recording when text composition starts.

## 0.7.48

- Keep the push-to-talk button at its normal size in narrow rows.

- Push-to-talk now logs a microphone that fails to open (the failure class only, never its message), and `usePushToTalk` returns a new `micFailure` field: `permission-denied` or `open-failed`.

## 0.7.47

- Hosts can now tell a message the person typed from one sent by code. `runContext` receives `origin`: `'composer'` only when the person typed and sent the words, `'programmatic'` for anything code wrote or sent, including a draft code filled and the person then edited. Treat an absent value as `'programmatic'`. `useComposerVoiceInput` now inserts transcripts with `composerHandle.insertDictation` when the composer has it, so microphone dictation counts as `'composer'`. `insertText` stays `'programmatic'`. A host that rewrites the person's own draft, for example to redact it before sending, can call `composer.setDraft(text, { keepOrigin: true })` to keep its origin.

- Encoded recordings can cross desktop IPC: `registerEncodedAudioIpc` (main) keeps the renderer's provider choice and aborts when the window or app closes, `exposeNativeEncodedAudioBridge` covers the preload, and `createBridgeTranscriber` adapts the bridge to the recorder.

- Hold actions accept a `trigger` name, so releasing one control (Space) no longer ends a hold started by another (the pointer). `PushToTalkMicButton` gains `keepHoldOutside`, and `primaryPointerHoldHandlers` gives host-drawn buttons the same primary-pointer hold that lasts until release.

- `@jini-ai/voice/browser` adds `createBrowserSpeechSynthesis`: on-device voices only, with stable `voiceURI` ids, a voices-changed subscription and abortable playback.

- `@jini-ai/voice/browser` adds `createOnDeviceWebSpeechVoiceSource`: recognition that runs only on the device, reports language-pack availability, downloads the pack with `prepare()` and never falls back to a server.

- `createMediaRecorderCapture` and `createMediaRecorderVoiceSource` accept `mimeTypes` (preferred formats, first supported wins) and `audioBitsPerSecond` for long recordings.

- Split macOS and Electron speech adapters into `@jini-ai/voice-macos`. The original desktop and macOS subpaths remain available for one release.
- Add independent packages for local Whisper transcription and typed Windows, iOS, and Android placeholders.
- Add opt-in browser Web Speech capture and a reusable WAV provider conformance helper.

## 0.7.20

- Centre the push-to-talk mic glyph in its button so it lines up with the neighbouring footer icons.

## 0.7.12

- **macOS host migration.** The configured `binaryPath` supplies a directory and name. The speech helper runs from a SHA-256 subdirectory beside that path, including with overrides. The port reads `sourcePath` through Node's filesystem to compute the hash before using the helper. Supply a readable Swift file even when injecting a filesystem for compilation.
- Honor the macOS speech helper path override when staging ASAR source and recompile when the Swift source changes. Say when the speech helper cache folder could not be created instead of reporting a compiler failure without details. Export speech channels for plain Node and reusable failure copy mappers, and show the unsupported-browser message when capture cannot start.
