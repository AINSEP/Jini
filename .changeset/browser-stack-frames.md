---
"@jini-ai/observability": patch
---

Send every ordinary frame of a page error's stack again: anonymous, constructor, aliased, private, async, built-in and WebAssembly frames, and the frames Firefox and Safari write. Frames are written in Chromium's form with the file name alone. A name or file that is not shaped like code is left out and its frame is kept.
