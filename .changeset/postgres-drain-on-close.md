---
"@jini-ai/db": patch
---

Let queries and transactions submitted before closing finish before destroying the Postgres connection pool.
