---
"@jini-ai/db": minor
---

`openNodeSqliteClient` (`@jini-ai/db/kernel/sqlite`) is a `node:sqlite` client with better-sqlite3 behaviour: column metadata, raw and plucked rows, `Buffer` blobs, `SQLITE_*` error codes, `serialize`, `function` and open options. `openNodeSqlite` now honours `readonly` and `fileMustExist` instead of ignoring them.
