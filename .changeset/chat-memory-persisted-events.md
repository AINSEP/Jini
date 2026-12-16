---
"@jini-ai/chat": patch
---

Chat history memory: `events_json` writers now store a persisted projection of a turn's events.

- A run of 65,536-character raw chunks (an over-long provider line, split) is reassembled and parsed. It is dropped only when its frame's tool_result or tool_use is already stored in the message, or when it is a Codex `mcp_tool_call` frame whose tool_use/tool_result is then rebuilt from it (images go to `media`). A run that does not parse is kept untouched. The marker names the frame type, tool, item id, part count and bytes.
- Other raw lines are cut to 4 KiB. Tool inputs over 64 KiB have their long strings cut with a marker that keeps the original size; an input still over 64 KiB becomes a stand-in `{ __jini_truncated__: 1, toolId?, inputSha256, originalChars, originalBytes, keptChars, preview, reason }`.
- The durable re-execution guard fails closed on a cut input: any call of the same tool counts as possibly already run.
- Settlement events are projected before they are merged with the saved row, so long raw lines are not stored twice.
- Recovery diagnostics treat cut raw lines as neutral, and read an attempt's events from its base offset only when that offset matches the stored message.

Measured on a 46-message screenshot chat, stored events_json fell from 148.9 MiB to 44.5 MiB.

`compactChatEvents` and `compactAttemptBases` (from `@jini-ai/chat/store/runtime`) rewrite rows that were stored before this change. They run in bounded batches, read and rewrite each row in one transaction under a full-value compare-and-set, skip active runs, and are idempotent.

`messagesJson` pages metadata through the `pageMessages` keyset and reads one message's events at a time, so a history load holds the largest row, not the whole chat. The chat list no longer copies every assistant row to count mid-run messages.
