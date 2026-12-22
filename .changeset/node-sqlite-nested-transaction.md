---
'@jini-ai/db': patch
---

A transaction started on an open Node SQLite handle while another is active now runs as a savepoint instead of failing.
