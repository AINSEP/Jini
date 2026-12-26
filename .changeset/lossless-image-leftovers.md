---
'@jini-ai/file-processor': patch
---

Lossless image metadata scrubbing now trims bytes after the end of the picture and drops later EXIF blocks instead of refusing the file. New `CAPTURE_EXIF_TAGS` is an opt-in list that keeps capture time, camera, lens and exposure fields, and new `findImageMetadataLeftovers` reports what a file still carries.
