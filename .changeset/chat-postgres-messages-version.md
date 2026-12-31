---
"@jini-ai/chat": patch
---

On Postgres and PGlite, `messagesVersion` can read one counter instead of every message. Run
`CHAT_MESSAGES_VERSION_STATEMENTS` (exported from `store/postgres` and `store/pglite`) in one of your
migrations: it adds `ai_chats.messages_version` and a trigger that bumps it on every message write,
and is safe for existing chats and to repeat. Unmigrated databases keep working as before.
