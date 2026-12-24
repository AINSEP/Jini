---
"@jini-ai/platform": patch
---

A file lock whose new file cannot be read back for a moment (Windows can refuse with EPERM) is now removed and taken again, instead of the caller waiting on its own lock until it times out.
