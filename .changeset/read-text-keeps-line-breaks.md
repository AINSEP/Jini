---
'@jini-ai/agentic': patch
---

`page.read_text` keeps line breaks, tabs and runs of spaces in field and editor values, so reading a document and filling it back no longer flattens it. Bidirectional, zero-width and other control characters are still removed.
