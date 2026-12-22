---
"@jini-ai/mcp": patch
---

Removing or turning off an external MCP server now closes its connection on the next reload, which stops a local server program without restarting the app. Calls still waiting on that server fail right away, and adding or turning it back on connects again. `readFrozenFederationToolNames` returns `null` for a removed connection.
