---
"@jini-ai/vibecoding": patch
---

Keep a window of retired step IDs in command history to deduplicate recent trimmed or abandoned receipts. The window holds at most as many step IDs as the configured history limit. Host stores must persist the optional `retiredCheckpoints` field with the undo and redo stacks, or deduplication of retired steps is lost after a restart.
