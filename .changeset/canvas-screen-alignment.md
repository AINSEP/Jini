---
"@jini-ai/canvas": minor
---

Add revision-fenced screen grid and guide metadata. Use `design.screen.setGrid`
and `design.screen.setGuides` to replace the lists or send empty arrays to clear
them. Alignment edits participate in checkpoint restore and preserve screen
thumbnail signatures. Existing snapshots can omit both fields.
