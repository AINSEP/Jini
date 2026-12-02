---
"@jini-ai/db": minor
---

Retire unused migration and PGlite exports: the object-input `migrate` facade, public
`MIGRATION_ID`, `RestoreFlowProps`, `PGLITE_LOW_MEMORY_SETTINGS`, and `errorResponseFrame`.
Use `runMigrations`, `RecoveryProps`, and `pgliteLowMemoryStartParams` for the retained APIs.
Retire the parser-only `@jini-ai/db/postgres` entry; its connection types and
`pgTypesFor` parser policy now live at `@jini-ai/db/core`. The socket server uses
the configured path directly rather than a duplicate `path` getter.
Remove the internal `postgres/types` and `migrate/ddl` forwarding files, and consolidate
copy and Node Postgres setup without changing the live database operations.
