---
"@jini-ai/db": patch
"@jini-ai/mcp": patch
---

Return hosted MCP rosters in ascending UTF-8 server-id order across SQLite, PostgreSQL,
PGlite and memory. Add synchronous SQLite ledger, column-presence, projected-text and
quick-check operations, and close partially configured connections when a pragma fails.
