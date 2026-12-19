---
"@jini-ai/chat": minor
---

Metadata message reads (`messages({ includeEvents: false })`) now return `ChatMessage.version`, a per-message change marker that moves on every stored write to that row, including a compaction rewrite of `events_json`. A client cache can refresh only the messages whose marker changed instead of the whole conversation.

This is backed by a new `ai_chat_messages.updated_at` column. For existing databases, hosts must run a migration before upgrading. Use `ALTER TABLE ai_chat_messages ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0` (SQLite) or substitute `BIGINT` on PostgreSQL. The updated `CHAT_HISTORY_DDL` creates fresh tables only. Rows not yet rewritten read as version `0`.
