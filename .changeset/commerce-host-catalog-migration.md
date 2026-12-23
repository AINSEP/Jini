---
"@jini-ai/commerce": patch
---

New entry `@jini-ai/commerce/host` with the catalog migration. `migrateCommerceCatalog` creates the catalog tables; the step keeps the id and ledger checksum databases already recorded, so they neither rerun nor refuse it.
