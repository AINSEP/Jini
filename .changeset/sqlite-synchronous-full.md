---
"@jini-ai/db": patch
"@jini-ai/daemon": minor
"@jini-ai/server": minor
"@jini-ai/integrations": patch
---

SQLite databases that Jini opens now run at `synchronous = FULL`, so the last commits survive a power cut or an OS crash
(better-sqlite3 runs WAL at NORMAL). It costs about 0.3 ms per commit on a laptop SSD. The local daemon stores the level
as an app setting, `GET`/`PUT /api/settings/sqlite-durability`, and `createSqliteDurabilityRegistrations` gives the agent
the same switch.
