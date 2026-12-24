---
"@jini-ai/core": patch
"@jini-ai/server": patch
"@jini-ai/mcp": patch
---

`createErrorReporter` takes an optional `randomHex` source. It mints a separate reference for each
failure when the ID port fails; core no longer reads the runtime's random source itself.
