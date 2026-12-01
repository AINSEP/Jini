---
"@jini-ai/daemon": minor
"@jini-ai/server": minor
---

Retire unused daemon run diagnostics, retry scheduling, legacy rich session queries, the borrowed-kernel SQLite event log, tool analytics, terminal registration customization and the unused tool-executor token. Keep the process-exit resumability check and consolidate session adapters behind `@jini-ai/daemon/store/agent-sessions/kernel`.

The legacy server bootstrap no longer creates the retired `agent_sessions` table; existing databases are untouched. See `development/cut-log/w2-102.md` for removed symbols, restore commands, retained behavior and CI verification still pending.
