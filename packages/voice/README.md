# @jini-ai/voice

Voice owns the push-to-talk state machine and browser microphone capture. Hosts choose
whether voice input is available and where transcription runs. Web Audio and MediaRecorder hand audio to the host-selected transcriber. The opt-in Web Speech adapter uses the browser-selected speech service, which may process audio remotely.

| Import | Purpose |
| --- | --- |
| `@jini-ai/voice` | Framework-free capture and transcription contracts, `voiceCaptureFailureCopy`, push-to-talk state and indicators, and Space-hold rules (300 ms by default). |
| `@jini-ai/voice/react` | Mic control, `microphoneFailure`, and hooks for capture, composer insertion, and Space-hold. Supply a `VoiceInputSource` or `null`. |
| `@jini-ai/voice/react/styles.css` | Opt-in mic styles, including live recording and reduced-motion presentation. |
| `@jini-ai/voice/browser` | Web Audio mono PCM capture for a `SpeechBridge`, or bounded MediaRecorder capture for a host-provided encoded-audio transcriber. Use `createWebSpeechVoiceSource()` to opt in to browser-managed recognition. |
| `@jini-ai/voice/http` | Server side of live words over HTTP: a Fetch API handler over a host's transcription port. |
| `@jini-ai/voice/desktop` | Channel names, trusted-sender IPC registration, the positional main-process adapter, and PCM-to-WAV encoding. This entry can be imported in plain Node. |
| `@jini-ai/voice/desktop/preload` | Channel names and a narrow preload bridge. Bundle the host's preload, keep `electron` external, and run it in Electron rather than standalone Node. |
| `@jini-ai/voice/macos` | Lazy macOS-only port selection and the on-device recognizer. Availability probes do not request speech authorization. |
| `@jini-ai/voice/macos/speech-helper.swift` | Runtime Swift source. The Node binding stages ASAR-contained source in the writable, source-hashed helper cache before invoking `swiftc`. |
| `@jini-ai/voice/macos/desktop` | Canonical main-process speech IPC and PCM-to-WAV encoding. |
| `@jini-ai/voice/macos/desktop/preload` | Canonical Electron preload bridge. |
| `@jini-ai/voice/whisper` | Local WAV transcription through a host-installed whisper.cpp CLI and model. |
| `@jini-ai/voice/android` | Typed unsupported Android transcription adapter. |
| `@jini-ai/voice/ios` | Typed unsupported iOS transcription adapter. |
| `@jini-ai/voice/windows` | Typed unsupported Windows transcription adapter. |
| `@jini-ai/voice/providers/elevenlabs` | Node-only catalog listing with injected HTTP, credentials and time. It does not transcribe or synthesize. |
| `@jini-ai/voice/providers/openai` | Transcribe encoded audio with a host-provided credential and HTTP transport. |

React and Electron are optional peers. Only the React entry needs React, and only the native preload
binding needs Electron (45.8.2 or newer). The preload export retains the standard import fallback for bundlers that do
not set the `electron` condition. The host owns its public bridge name, namespace, sender policy, strings,
and rollout flags. Pair a desktop `SpeechBridge` with `createPcmVoiceSource`; pair an explicit
browser transcription port with `createMediaRecorderVoiceSource`. The browser adapter sends the
actual recorded MIME type with the clip bytes. Memoize the source (for example, with `useMemo`
keyed by the bridge) so rendering does not cancel a hold. With no configured source, the mic reports
unavailability. Import the stylesheet explicitly where the mic is used, and provide the shared
Jini control theme tokens for its hover and recording states.

In Electron main, compose `buildDefaultTranscriptionPort({ platform, host })` with
`registerNativeSpeechIpc({ ipcMain, isTrustedSender, host, port })`. If bundling moves the Node
binding away from its sibling Swift file, pass `sourcePath` as the port factory's second-argument
override and point it to the packaged asset. In each host preload, call
`exposeNativeSpeechBridge({ globalName, channelNamespace })` with the same namespace as main.
Set `binaryPath` to a nominal helper path in a writable directory outside ASAR. The port inserts
a Swift source hash directory before the executable filename, including when `binaryPath` is overridden.

On a Mac that has not yet been asked for speech recognition permission, `isAvailable()` answers
`{ available: true, permission: "not-determined" }`; the first recording shows the macOS question.
Only a denied or restricted permission is unavailable. A helper built from an earlier release is
read the same way.

A failed transcription over the speech IPC says what to do when the helper's reason is one it
names (permission denied, restricted or not given, no on-device recognition, no recognizer for the
language, timed out, helper unavailable), and `PushToTalkMicButton` shows that sentence. Any other
failure keeps the general sentence. Nothing extra to wire.

### Live words in a Mac app

While the key is held, `createPcmVoiceSource(bridge)` streams the recording to the helper and the
mic control shows the words heard so far. A host that uses `registerNativeSpeechIpc` with the macOS
port and `exposeNativeSpeechBridge` has nothing to add. A host with its own wiring needs three things:

- its port's `openStream({ sampleRate, onPartial })`;
- the channels of `speechStreamChannels({ channelNamespace })` (registered by `registerNativeSpeechIpc`
  only, not by `registerSpeechIpc`);
- `on({ channel, listener })`, returning an unsubscribe, on the `ipcRenderer` port given to
  `createSpeechBridge` or `exposeSpeechBridge`.

The release is authoritative: the final transcript replaces the preview. The page keeps the whole
recording and transcribes it as before when live recognition is not there or fails (an older helper,
a crash, a limit, a page or main process without these channels). The helper protocol is documented
in `src/macos/speech-stream-protocol.ts`.

An app that ships its own helper (`prebuiltBinaryPath`) has live words only after rebuilding it with
`jini-voice-build-speech-helper`.

Without a prebuilt helper the first use compiles it, which can take many seconds. Start that when
the app starts, and read the state while it runs:

```ts
const port = buildDefaultTranscriptionPort({ platform: process.platform, host });
void port.prepare?.();                 // { ready: true } or { ready: false, reason }
port.readiness?.();                    // "not-prepared" | "getting-ready" | "ready" | "failed"
```

Calls made meanwhile, `isAvailable()` included, share the same compile and wait for it. A failed
compile is tried again by the next call. With `prebuiltBinaryPath` there is nothing to compile.

A Mac without Apple's developer tools has no `swiftc`, so a packaged app should ship the helper.
While packaging, on a Mac with those tools, run:

```sh
jini-voice-build-speech-helper ./build/speech-helper
```

It compiles the published Swift source for arm64 and x86_64 (macOS 11 or newer) into one universal
file; `buildUniversalSpeechHelper({ outputPath })` from `/macos` does the same. Jini ships no binary,
so sign the file with the app. Pass its path, outside ASAR, as `prebuiltBinaryPath`. It is used as
it is, never compiled or written to. If it is missing or not executable, the port reports
`prebuilt-helper-missing` or `prebuilt-helper-not-executable` and does not fall back to compiling.

The wait for a transcript grows with the recording: the macOS helper allows 30 seconds plus its
length, at most 300, and returns the words it has if that runs out. `usePushToTalk` waits 20 seconds
longer than the helper. An app that ships its own helper has to rebuild it to get this.

A hold gives up if the microphone has not opened after 15 seconds (`startTimeoutMs`; `Infinity`
waits without limit), shows the `microphone-start-timeout` sentence, and leaves the next hold free.
Where the Permissions API reports the browser's permission question as unanswered, that time is not
counted. Where the API is missing or does not know `microphone`, the limit counts from the start.
Releasing cancels the pending capture, and one that opens after the limit is cancelled again, so a
custom `PushToTalkCapture.cancel` must cover a pending acquisition and tolerate a second call.

Pass `onHoldTiming` to find a slow start. Each engaged hold reports `pressToEngageMs`,
`engageToRecordingMs` (when it recorded) and an `outcome` code, and nothing else. It is reported when
the microphone opens or fails, or when the hold ends first (`released-before-recording`).

### Live words in a web page

A page served by a server that can recognise speech (for example one running the Mac speech helper)
gets live words over HTTP. The server mounts `createSpeechStreamHttpHandler`, a Fetch API handler,
under a path of its choice:

```ts
import { createSpeechStreamHttpHandler } from "@jini-ai/voice/http";

const speech = createSpeechStreamHttpHandler({
  port: transcriptionPort,
  authorize: request => signedInUserMayDictate(request),
});
// Route every request under /api/speech/ to speech.handle(request); call speech.dispose() on shutdown.
```

`authorize` is required and runs before every request. Where the host authenticates with cookies it
must also refuse cross-site requests. By default at most 8 streams are open at once, each may carry
five minutes of 48 kHz audio and stay open for six minutes, and one with no audio for 15 seconds is
dropped. A stream is also dropped when its caller disconnects or cancels.

In the page, the opener is the `openStream` of the host's `SpeechBridge`:

```ts
import { createHttpSpeechStreamOpener } from "@jini-ai/voice/browser";

const openStream = createHttpSpeechStreamOpener({ url: "/api/speech", fetch: window.fetch.bind(window) });
const source = createPcmVoiceSource({ ...bridge, openStream });
```

It resolves `undefined` when there is no stream to be had, so the finished recording is transcribed
by `bridge.transcribe` as before. This transport carries live words only; `bridge` still says whether
voice is available and transcribes recordings.

`preferSpeechBridge({ preferred, fallback })` from `@jini-ai/voice` combines two bridges and uses the
second while the first is unavailable. `transcriptionWaitMs({ recordingMs })`, from the same entry, is
how long to wait for a recording's transcription.

### On-device recognition in the browser

`createOnDeviceWebSpeechVoiceSource()` never falls back to a server. It needs a language pack, which it
installs on the person's first click or key press (a fresh browser refuses the install at page load).
Pass `autoInstall: false` to install only through `prepare()`, from a gesture of your own.

`source.readiness` has `getState()` and `subscribe(listener)`. `status` is `checking`, `unsupported`,
`needs-download`, `downloading`, `ready` or `failed`, with a `reason` code for `unsupported` and
`failed`. Browsers report no download progress, so none is offered. `usePushToTalk` follows it by
itself: the button shows the download and becomes usable when it ends. Everyone who asks shares one
install; a failed one is tried again by the next `prepare()`.

```ts
const source = createOnDeviceWebSpeechVoiceSource({ language: "en-US" });
const stop = source.readiness.subscribe(({ status, reason }) => render(status, reason));
```

A headless browser reports `unsupported` without asking: in Chromium's headless shell, calling
`SpeechRecognition.available()` or `install()` crashes the page. Full Chromium in headless mode works,
but sends the same `HeadlessChrome` user agent, so it loses on-device recognition too. A test that knows
its browser can pass `allowHeadless: true`. The fake recognizer from `@jini-ai/voice/testing` works
either way.

A browser may end recognition while the key is still held. It is started again and the words are
joined. If it cannot go on (a fatal error, or sessions that keep ending at once), `start`'s
`onInterrupted(failure)` is called and `stopAndTranscribe()` returns the words heard so far.
`usePushToTalk` then inserts them and shows that dictation stopped.

While a hold lasts, `PushToTalkMicButton` shows the words heard so far in the composer textarea
(the one `resolveTextarea` finds), at the end of the draft, and removes them just before the
transcript is inserted. A host writes no code for this. A custom `PushToTalkCapture` takes part by
calling `onPreview(text)` from `start`'s options; the Web Speech sources do, the PCM source does
over a bridge with `openStream`, and the encoded-audio source cannot. Cancel removes the preview; a
failed or empty transcription keeps it as ordinary text. If the person types, deletes or sends during
the hold, previewing stops and their text is left alone: if at least half of the shown words are still
in the box only the later words are inserted, otherwise the whole transcript is. Undo does not step
through the preview writes.

### One recording for the button and the host

Pass `controller` to make the button drive a recording the host owns, for example to also start it
from a shortcut. The button and its Space hold then use it, and unmounting the button does not
dispose of it. `createComposerPreview` keeps the live words in the textarea:

```tsx
import { createComposerPreview, PushToTalkMicButton, usePushToTalk } from "@jini-ai/voice/react";

const controller = usePushToTalk({ source, onTranscript }, {
  createPreview: () => createComposerPreview(() => textareaRef.current),
});

<PushToTalkMicButton source={source} onTranscript={onTranscript} controller={controller} />
```

The composer hook needs only a structural `insertText` handle. The owning composer bounds the
Space gesture to its own textarea. A quick tap still types a space, anywhere in the text. A hold
works with text already in the box: when it engages, the draft and selection are put back as they
were before the keystroke, and the transcript is appended through the insertion handle. If anything
else changed the text meanwhile, the hold does not engage, and any other key pressed before it engages (a modifier on
its own included) cancels it. It never arms during IME composition.
Set `holdMs` on `PushToTalkMicButton`, or in `useSpaceHoldToTalk`'s second argument, to change how
long Space must be held. The microphone does not open before then.

## Host migration

- Use `/react` for the mic and composer hook, and import `/react/styles.css`. Keep composer
  insertion, shortcuts, feature flags, and user-facing strings in the host.
- Import the speech bridge contract from the Voice root. Bind `/browser` capture to an existing
  desktop bridge or an explicit browser transcription port. Pass `null` and show the disabled
  reason when neither is configured.
- In desktop main, use `@jini-ai/voice/macos/desktop` for speech IPC and `@jini-ai/voice/macos` for the on-device port. Use the `/macos/speech-helper.swift` asset and `/macos/desktop/preload` bridge. Keep the sender policy, bridge name,
  and other preload capabilities in the host.

The existing `/desktop` and `/desktop/preload` imports remain compatible aliases for `/macos/desktop` and `/macos/desktop/preload`. OpenAI speech synthesis and ElevenLabs TTS/SFX remain in Integrations' guarded media dispatch.

## Platform and provider subpaths

Install `@jini-ai/voice` and import the subpath that matches the host. The `/android`, `/ios`,
and `/windows` entries expose placeholder adapters with a typed unsupported error.

### Whisper

Local speech-to-text for Jini voice using the [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp).
Supply absolute or
working-directory-relative paths to a compatible `whisper-cli` executable
and model file. The app manages installation, model selection and distribution.
The provider processes complete WAV files locally and performs no downloads.

```ts
import { createWhisperTranscriptionPort } from "@jini-ai/voice/whisper";

const port = createWhisperTranscriptionPort({
  executablePath: "/app/bin/whisper-cli",
  modelPath: "/app/models/ggml-base.en.bin",
});
```

Supply WAV audio in the format your CLI build accepts, typically 16-bit mono PCM
at 16 kHz. Use `@jini-ai/voice/testing` with a known speech clip to verify the
configured executable and model in your app or CI.

## Provider conformance

Import `assertTranscriptionFixture` from `@jini-ai/voice/testing`. Pass your
`TranscriptionPort` and `{ wavBuffer, expectedText }`, with bytes read from a WAV
and an exact expected transcript. The helper rejects on unavailability, a
transcript mismatch, or invalid timing. Real recognizers vary capitals, punctuation and the odd
word: pass `{ wordMatch: { maxWrongWords: 1 } }` as a third argument to ignore the first two and allow
that many wrong words. A dropped or added word still fails. It can run in an app test or CI without
opening a microphone. The repository suite uses a 100 ms, 440 Hz mono PCM tone
and a byte-checking fake provider to verify the pipeline. Use a speech fixture
with your real provider to check recognition.

## Testing voice without a person

`@jini-ai/voice/testing` also has helpers for browser and component tests and for agents. Do not
import it from production code.

- `createFakeVoiceSource({ transcript, previews, previewIntervalMs, openDelayMs, neverOpens,
  failWith })` is a `VoiceInputSource` that opens no microphone. `previews` are reported in order
  as words heard while the key is down, so a test can read them from the textarea mid-hold.
- `performSpaceHold({ textarea }, { holdMs, repeats, wait })` sends keydown, key repeats and keyup,
  and types the space a real keyboard would have typed. Pass `wait` to drive fake timers.

### A fake recognizer in a running page

`createFakeVoiceSource` has to be passed in by the app. To drive a build that is already running,
replace the browser's recognizer instead; this works for both Web Speech sources. Nothing is
recorded or sent.

1. Install: add `FAKE_SPEECH_RECOGNITION_SCRIPT` as an init script, or evaluate it in the page
   (`installFakeSpeechRecognition()` does the same inside a test and returns the uninstall).
2. Set what will be heard: `window.__fakeSpeech.words = "good morning"`. Optional: `wordMs` (250),
   `startMs` (100) and `error`, a Web Speech error code such as `"network"`.
3. Hold Space in the composer.
4. Read the textarea: words appear one at a time while the key is down, and stay once after release.

```ts
import { FAKE_SPEECH_RECOGNITION_SCRIPT } from "@jini-ai/voice/testing";

await page.addInitScript({ content: FAKE_SPEECH_RECOGNITION_SCRIPT }); // before the app loads
await page.goto(appUrl);
await page.evaluate(() => { (window as any).__fakeSpeech.words = "good morning"; });
await page.locator("textarea").click();
await page.keyboard.down(" ");
for (let i = 0; i < 10; i += 1) {        // further downs arrive as key repeats
  await page.waitForTimeout(100);
  await page.keyboard.down(" ");
}
await page.keyboard.up(" ");
await expect(page.locator("textarea")).toHaveValue("good morning");
```

Settings are read at each `start()`. `window.__fakeSpeechUninstall()` restores the browser's own
recognizer. A source that has already probed availability keeps that answer, so install before the
voice control mounts where the browser has no recognizer of its own.

To exercise real capture in Chrome or Chromium, launch it with its fake media flags and drive real
key events. The WAV file takes the place of the microphone:

```ts
const browser = await chromium.launch({ args: [
  "--use-fake-ui-for-media-stream",              // answers the permission question
  "--use-fake-device-for-media-stream",
  "--use-file-for-fake-audio-capture=/path/to/speech.wav", // 16-bit PCM WAV, repeated
] });
const page = await browser.newPage();
await page.goto("http://localhost:3000");        // capture needs https or localhost
await page.getByRole("button", { name: "Hold to talk" }).waitFor();
await page.locator("textarea").click();
await page.keyboard.down(" ");
await page.waitForTimeout(150);
for (let i = 0; i < 10; i += 1) {                // further downs arrive as key repeats
  await page.keyboard.down(" ");
  await page.waitForTimeout(100);
}
await page.keyboard.up(" ");
```

Give the page a source that uses the microphone (`createMediaRecorderVoiceSource` or
`createPcmVoiceSource`) with a test transcriber. Browser speech recognition
(`createWebSpeechVoiceSource`) uses a recognition service that these flags do not replace.
