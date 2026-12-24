---
"@jini-ai/core": patch
"@jini-ai/http-kit": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
---

A request span can carry its database work: how many calls and how long they took (`db.query_count`, `db.query_time_ms`). A host that measures them passes them when the request ends, or calls `markRequestDatabaseWork` with the tracking middleware. Slow requests and a trace's steps show "Database calls" and "Database time" when present, and the export sends the two numbers.
