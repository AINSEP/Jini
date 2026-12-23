---
'@jini-ai/agent-plugins': patch
---

The SQLite calendar store now has a synchronous form, `createSqliteCalendarCore`, with `get`, `tombstone`, `list`, `remove`, `restore` and `purge`. A host can delete, restore or purge an event inside its own database transaction, where a refusal is thrown before the commit. It publishes nothing, so the host publishes the change after its commit.
