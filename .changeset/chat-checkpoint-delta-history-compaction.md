---
"@jini-ai/chat": minor
---

Run checkpoints no longer parse the saved `events_json` row: the receipt delta splices only the changed tail and always reports the stored events, and the full path lists saved tool entries in SQL (SQLite `json_each`, PostgreSQL 16+ `json_array_elements`), parsing only tool bodies the new events lack. History compaction is on by default: `createChatMaintenanceForKernel({ kernel }, { historyCompaction })` (default `true`) adds `compactFinishedRuns`, which `startChatExpirySweep` runs once per process and which never touches queued or running rows. `ChatSettingsDialog` takes an optional `historyCompaction` port for a "Compact chat history" switch, and `HISTORY_COMPACTION_INFO` explains the setting: turning it off makes the app's memory and database grow substantially on long, screenshot-heavy chats.
