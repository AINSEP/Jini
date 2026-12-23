---
'@jini-ai/file-processor': patch
---

Lossless metadata removal now checks the order and image data of every animated PNG frame, and refuses a file where a frame cannot be read.
