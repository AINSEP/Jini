---
"@jini-ai/core": minor
"@jini-ai/chat": minor
---

A tool result's image can now be a reference to a stored file instead of inline base64: `ToolResultMediaBlock` gains `{type:'image', mimeType, url, byteLength?}`. The chat tool card loads it from its `url`, lazily, and only for http(s) or same-site paths. Inline images render as before.
