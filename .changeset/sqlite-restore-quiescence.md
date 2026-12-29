---
"@jini-ai/db": patch
---

Provide a host helper that drains database operations, closes live connections for SQLite snapshot restore, and reopens them before admitting new work.
