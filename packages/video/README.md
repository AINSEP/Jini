# @jini-ai/video

`@jini-ai/video` exports browser-safe types. `@jini-ai/video/node` runs local FFmpeg and FFprobe. The package does not install or ship either executable.

The Node entry resolves each tool independently. Pass `ffmpegPath` and `ffprobePath` to pin exact executables. Otherwise it looks at `FFMPEG_PATH` and `FFPROBE_PATH`, then at absolute directories in `PATH`. Supply your host's environment as `env` to enable both environment lookups. An invalid explicit path does not silently switch to a different binary.

- `createFfmpegVideoFrameExtractor({ limits, sniffContentType }, { env })` returns the frame extractor port. A CMS host can pass `VIDEO_FRAME_LIMITS` and `sniffContentType` from `@jini-ai/cms/media` in its composition root.
- `createFfmpegVideoCodecProbe({ maxInputBytes, sniffContentType }, { env })` returns the codec probe port. An unavailable probe leaves the codec unknown.
- `createFfmpegMediaTranscoder({ maxInputBytes, sniffContentType, messages, sealStagedFile, env })` returns the buffered and staged conversion ports. A direct buffered call can also use `transcode({ input, profile: 'web' | 'proxy', maxWidth? }, { signal, maxOutputBytes })`. The default width caps are 1920 pixels for web and 640 for proxy. Both produce fast-start H.264 MP4 with AAC when the input has audio.

The three adapters share a decoder lock by default. A host can inject its own `lock` from `createVideoExtractionLock({})`. Conversions and extraction accept an `AbortSignal`. FFmpeg opens only local, privately staged media and never receives shell arguments from the caller.

Hosts upgrading from older versions should import the video adapters from `@jini-ai/video/node`. CMS still owns the preview limits, tool registrations and import behavior. The tool metadata still lives in `@jini-ai/core`.
