---
"@jini-ai/core": patch
"@jini-ai/registry": patch
---

Use SQLite tool catalogs with either Node's built-in driver or better-sqlite3. Existing catalogs reopen in place, and failed reseeds preserve the previous snapshot. Search ranks authored keywords and usage notes separately and boosts phrases and nearby terms without adding index text to search results.

Preserve required single-call fields in discovery signatures when batch tool schemas are stored as JSON.
