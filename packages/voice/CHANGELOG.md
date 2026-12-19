## 0.7.30

- Raise the optional Electron peer minimum to 43.8.1 (#195).

## 0.7.20

- Centre the push-to-talk mic glyph in its button so it lines up with the neighbouring footer icons.

## 0.7.12

- **macOS host migration.** The configured `binaryPath` supplies a directory and name. The speech helper runs from a SHA-256 subdirectory beside that path, including with overrides. The port reads `sourcePath` through Node's filesystem to compute the hash before using the helper. Supply a readable Swift file even when injecting a filesystem for compilation.
- Honor the macOS speech helper path override when staging ASAR source and recompile when the Swift source changes. Say when the speech helper cache folder could not be created instead of reporting a compiler failure without details. Export speech channels for plain Node and reusable failure copy mappers, and show the unsupported-browser message when capture cannot start.
