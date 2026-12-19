# @jini-ai/voice-whisper

Local speech-to-text for Jini voice using the [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp).
Install this package in apps that use Whisper, then supply absolute or
working-directory-relative paths to a compatible `whisper-cli` executable
and model file. The app manages installation, model selection and distribution.
The provider processes complete WAV files locally and performs no downloads.

```ts
import { createWhisperTranscriptionPort } from "@jini-ai/voice-whisper";

const port = createWhisperTranscriptionPort({
  executablePath: "/app/bin/whisper-cli",
  modelPath: "/app/models/ggml-base.en.bin",
});
```

Supply WAV audio in the format your CLI build accepts, typically 16-bit mono PCM
at 16 kHz. Use `@jini-ai/voice/testing` with a known speech clip to verify the
configured executable and model in your app or CI.
