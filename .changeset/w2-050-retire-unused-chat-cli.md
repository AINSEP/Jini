---
"@jini-ai/chat": minor
"@jini-ai/cli": minor
"@jini-ai/server": minor
---

Retire the unused local-project chat store, legacy server SQLite bootstrap, attempt-base cleanup policy, public transcript fixture, optional search surface, guest deadline helper, and redundant adapter/type exports. Keep the page APIs and raw SQLite history factory used by downstream tests. Remove registry metadata, override, introspection and redundant flag-value scanning, while preserving duplicate rejection and binary global flag parsing. Consolidate SQL error boundaries and shared parsing, recovery and CLI formatting helpers.

The retired entries and symbols are inventoried with base-commit restore commands in development/cut-log/w2-050.md. No stored data or host migration is changed. Untested locally; CI pending.
