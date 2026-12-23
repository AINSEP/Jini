---
"@jini-ai/commerce": patch
---

`@jini-ai/commerce/host` carries the settlement worker a host module runs: one owner per database
(a PostgreSQL session lock, or an owner lock file), passes traced and failures reported with the
stage that was running. `commerceSettlementLockKey` returns the lock key, which is unchanged.
`@jini-ai/db` is now an optional peer, needed by this entry.
A process that finds the lock file held stands by and says so once, instead of reporting a failure.
