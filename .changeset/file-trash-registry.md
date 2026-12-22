---
"@jini-ai/cms": minor
---

Trash can keep its registry in JSON files an app already has (`@jini-ai/cms/trash/adapters/file-registry`), read in place with no migration. Retention can be `"forever"`, so entries stay until someone deletes them permanently; the list tool then reports no removal date.
