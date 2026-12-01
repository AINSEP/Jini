---
"@jini-ai/db": minor
"@jini-ai/core": minor
---

Retire the unused checked SQLite client/transaction facade, database tool contributor factory, and pre-open recovery callback. Stop exporting SQLite defaults and internal backup/checkpoint helpers from the public SQLite entry; their internal implementations remain.

Resolve the existing settings and secrets-vault subpaths directly to their repositories. The settings entry no longer forwards the five unused table types. Existing repository exports and host entry names remain available.
