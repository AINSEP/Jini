---
"@jini-ai/mcp": patch
---

A removed or replaced external MCP connection that fails to close now keeps the original error: `refreshFrozenFederationGrants` returns it in `closeFailures`, and the reload coordinator logs it.
