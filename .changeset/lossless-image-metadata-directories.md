---
"@jini-ai/file-processor": minor
---

Lossless image metadata stripping:

- `allowedExifTags` also takes a list per EXIF directory (`{ image, exif, gps, interop }`), so keeping Interoperability ids no longer keeps the same numbers in the GPS directory. A plain list behaves as before.
- A file with more than one EXIF block is cleaned even when a block cannot be read; the unreadable block is removed whole.
- The size limit is 256 MiB (was 32 MiB), and the decode check accepts up to 268 million pixels (was 32 million).
