---
"@jini-ai/cms": patch
"@jini-ai/core": patch
---

Deleting an external MCP server can now take effect without a restart: pass the optional `notifyRosterChanged` to `externalMcpDeleteRoute`. The delete response's `restartRequired` is `false` when that succeeds, so its type is now `boolean`.
