---
"@jini-ai/db": patch
---

`openNodeSqliteClient` now refuses a statement run with too few values, as `better-sqlite3` does,
instead of writing SQL NULL. It throws `SqliteMissingParameterError` (a `RangeError`, code
`NODE_SQLITE_MISSING_PARAMETER`), which names the missing parameter and never a value. Pass `null`
where NULL is meant. Extra keys in
the named object are now ignored, as `better-sqlite3` does, instead of throwing.
