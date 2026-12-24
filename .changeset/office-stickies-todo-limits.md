---
'@jini-ai/office': patch
---

`createStickies` takes an optional `taskLimits: { text, links }` for turning a sticky into a to-do. `text` shortens the to-do notes. `links` caps the links on the note: a note already at the limit keeps the links it has and the to-do link is left off. There is no limit by default.
