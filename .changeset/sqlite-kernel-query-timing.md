---
'@jini-ai/db': minor
'@jini-ai/chat': minor
---

`sqliteKernel`, `openSqliteFileKernel`, `openMemorySqliteKernel` and the chat history store accept
optional `observability` and `tables`: each statement, `BEGIN` and `COMMIT` is timed and labelled with
its operation and table, never SQL text or values. A later call can turn timing on for a kernel that
already exists; a second, different port for the same connection throws. Without the option nothing is
wrapped.
