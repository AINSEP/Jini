---
"@jini-ai/agent-runtime": patch
---

Claude Code tool results now carry their images in `media` (`{type:'image', mimeType, data}`) instead of JSON-stringified into `content`, the same shape Codex results use. The text of the result stays in `content`.
