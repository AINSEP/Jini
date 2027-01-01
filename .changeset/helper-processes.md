---
"@jini-ai/platform": patch
"@jini-ai/daemon": patch
"@jini-ai/mcp": patch
"@jini-ai/server": patch
"@jini-ai/http-kit": patch
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

Record helper exits with start and stop information. Apps can pass an observability port to runProgram or use startProcessTrace with an existing launcher. MCP sessions can read a fresh traceparent for each request. Trace reads and span exports include result and reasonCode while retaining existing outcome fields. AI traces identify recovered and terminal failures.
