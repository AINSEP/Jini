---
'@jini-ai/provider-plugins': patch
---

The SQLite trace loader exports `openSqliteTraceReadConnection`, the read-only counterpart of `openSqliteTraceDatabase`, so a host on `node:sqlite` writes no driver of its own.
