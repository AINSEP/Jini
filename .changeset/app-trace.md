---
"@jini-ai/provider-plugins": minor
"@jini-ai/db": patch
---

- `openAppTrace({ appName, dataDir, development })` opens a host's own SQLite trace file: on in
  development, off otherwise unless `enabled`, `metadata` capture outside development, database
  queries over 50 ms recorded one by one. It never throws.
- Request spans carry `db.query_count` and `db.query_time_ms`.
- `openDefaultLocalTrace` accepts `recordDbQueries`.
- The SQLite kernel treats the disabled observability port as none, so it adds no timing work.
