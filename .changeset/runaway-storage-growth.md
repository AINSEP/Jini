---
"@jini-ai/core": minor
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": minor
---

Warnings about storage that keeps growing. Give `createObservabilityServer` a `warnings.storage`
probe and each storage it names is warned about when it adds 5 MB or more in each of 3 hours in a
row, or 100 MB within one. Both limits are warning settings, `storageHourlyMb` and `storageJumpMb`,
which a host that builds a whole `RunawaySettings` value now has to fill in.
`createSqliteStorageProbe` is a ready probe for SQLite databases.
