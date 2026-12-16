---
"@jini-ai/chat": patch
---

Chat history memory: `events_json` writers now store a persisted projection of a turn's events. Runs of 65,536-character raw chunks (over-long provider lines, mostly screenshot base64 the tool result already holds) are dropped with a sized marker, other raw lines are cut to 4 KiB, and tool inputs over 64 KiB have their long strings cut with a marker that keeps the original size. Measured on a 46-message screenshot chat, stored events_json fell from 148.9 MiB to 44.5 MiB. The new `compactChatEvents` export (`@jini-ai/chat/store/runtime`) rewrites rows that are already stored, in bounded batches. It is idempotent. `messagesJson` now reads event payloads in small batches after one metadata pass, so a history response no longer holds every message's events at once.
