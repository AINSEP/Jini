---
'@jini-ai/cms': patch
---

Renaming a taxonomy term now locks its row first, so concurrent writes on Postgres cannot lose one.
