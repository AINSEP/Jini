---
"@jini-ai/db": patch
---

A writable `openSqliteFileKernel` connection now runs at `synchronous = FULL`, so the last commits to a WAL database survive power loss.
