---
"@jini-ai/core": minor
"@jini-ai/chat": minor
---

- `runOperation` takes the caller's `signal`. When it has aborted and the work throws that abort, the
  operation ends `cancelled` and nothing is reported. Any other failure is still reported.
- Page executors in `createFrontendSessionBridge` get `{ signal }` as a third argument, so they can stop
  when the call is cancelled.
- `sniffBinaryMedia` names HEIC, TIFF and Photoshop files, recognizes fragmented MP4, and reports Apple
  M4V as video instead of audio. Check your own list of accepted types: these files used to give
  `undefined`.
