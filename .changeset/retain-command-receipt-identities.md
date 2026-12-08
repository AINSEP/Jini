---
"@jini-ai/vibecoding": patch
---

Keep discarded checkpoint and step IDs in persisted command history so a trimmed or abandoned receipt cannot be recorded again. History stores must round-trip the optional retiredCheckpoints field alongside the undo and redo stacks.
