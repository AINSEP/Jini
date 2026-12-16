---
"@jini-ai/chat": patch
---

Chat history memory: `events_json` writers now store a persisted projection of a turn's events. Runs of 65,536-character raw chunks (over-long provider lines, mostly screenshot base64 the tool result already holds) are dropped and leave a sized marker. Other raw lines are cut to 4 KiB, and tool inputs over 64 KiB have their long strings cut with a marker that keeps the original size. Measured on a 46-message screenshot chat, stored events_json fell from 148.9 MiB to 44.5 MiB.

`compactChatEvents` and `compactAttemptBases` (from `@jini-ai/chat/store/runtime`) rewrite rows that were stored before this change. They run in bounded batches and are idempotent.

`messagesJson` pages metadata through the `pageMessages` keyset and reads one message's events at a time, so a history load holds the largest row, not the whole chat. The chat list no longer copies every assistant row to count mid-run messages.
