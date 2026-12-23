---
"@jini-ai/db": patch
---

`recoverIncompleteDataModuleMigrations` no longer restores a snapshot over the database. A whole-file
restore erased everything written after an interrupted table change. Each unfinished journal entry is
now settled from the migration ledger, and each returned entry has `action` (`kept`, `rolled-back` or `deferred`)
and `reason`; log them. `deferred` means the database stayed locked: the open carries on and a later one
settles the entry. Recovery is safe to run while another process is mid-change.

Hosts: `restoreSnapshots` is deprecated, optional and never called, so the store is no longer closed by
recovery. Remove any reopen that assumed it was. `restoreSqliteSnapshots` remains for a restore a person
asks for.

A failed journal write during a rollback is now reported beside the original DDL error and no longer
replaces it.
