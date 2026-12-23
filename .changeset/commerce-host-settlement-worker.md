---
"@jini-ai/commerce": patch
---

`@jini-ai/commerce/host` carries the settlement worker a host module runs: one owner per database
(a PostgreSQL session lock, or an owner lock file), passes traced and failures reported with the
stage that was running. `commerceSettlementLockKey` returns the lock key, which is unchanged.
The host binds the locks and table checks as `database` (`CommerceDatabasePort`), usually from `@jini-ai/db`.
A process that finds the lock file held stands by and says so once, instead of reporting a failure.
