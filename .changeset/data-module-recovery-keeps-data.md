---
"@jini-ai/db": patch
---

`recoverIncompleteDataModuleMigrations` no longer restores a snapshot over the database. A whole-file
restore erased everything written after an interrupted table change. Each unfinished journal entry is
now settled from the migration ledger, and each returned entry has `action` (`kept` or `rolled-back`)
and `reason`; log them.

Hosts: `restoreSnapshots` is deprecated, optional and never called, so the store is no longer closed by
recovery. Remove any reopen that assumed it was. `restoreSqliteSnapshots` remains for a restore a person
asks for.

A failed journal write during a rollback is now reported beside the original DDL error and no longer
replaces it.
