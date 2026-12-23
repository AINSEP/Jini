---
'@jini-ai/cms': patch
---

Resetting one theme file now returns a content hash for the restored text, in the same `hash` field as reading and saving, so a following save can check the right version.
