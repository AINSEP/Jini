---
"@jini-ai/mcp": patch
---

Serve more than one MCP client from a `sessionMode` HTTP listener. A helper agent started by the main CLI now gets the run's tools instead of "Server already initialized". Only the main client receives the user's mid-run messages, and a run accepts up to 16 clients.
