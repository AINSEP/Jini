---
'@jini-ai/file-processor': patch
---

Lossless metadata removal no longer lets text through in animated WebP frames, PNG colour profile names, JPEG headers, or GIF looping blocks. A JPEG header thumbnail is removed, and a header or looping block with extra bytes is refused.
