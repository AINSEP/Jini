---
'@jini-ai/office': minor
'@jini-ai/agent-plugins': minor
---

The assistant can now see document formatting: `doc.read` accepts `formatting: true`. Replacing a section or selection keeps pictures, fonts, sizes, colors, highlight, underline and alignment the new content does not set, lists what it could not keep in `formattingLost`, and accepts `keepFormatting: false`.
