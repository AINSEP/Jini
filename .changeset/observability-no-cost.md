---
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": patch
---

The browser measurement route and port no longer forward cost, and a page that still sends it has it
ignored. The SQLite trace keeps token counts only: `cost_usd` and `cost_source` stay in its tables, empty.
