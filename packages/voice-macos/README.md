# @jini-ai/voice-macos

Local macOS speech recognition and Electron speech IPC. Install this package
alongside `@jini-ai/voice` in the desktop app. Use `@jini-ai/voice-macos` for the
on-device transcription port, `@jini-ai/voice-macos/desktop` for main-process IPC,
and `@jini-ai/voice-macos/desktop/preload` in the Electron preload.

The host owns the trusted-sender check, bridge name, and channel namespace.
Keep Electron external when bundling the preload. For packaged apps, stage
`@jini-ai/voice-macos/speech-helper.swift` and pass its packaged path as
`sourcePath` if the bundler relocates it. Point `binaryPath` at a writable
location outside ASAR. The helper uses on-device recognition and requires a
Mac with Swift tooling and the appropriate speech assets and permissions.
