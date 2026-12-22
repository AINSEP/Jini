---
"@jini-ai/mcp": patch
---

Fix `assertCommandSurface` in `@jini-ai/mcp/testing` failing against core 0.7.42 and later: input-recovery issues now carry `expectedType` and `receivedType`, and the fixture check compares only `kind` and `schema`.
